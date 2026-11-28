/**
 * Octopus Energy API client (design `specs/2026-11-28-energy-tab-design.md` §3).
 *
 * Read-only: account → meter points and agreements, half-hourly consumption,
 * published tariff rates, and the account balance (GraphQL). `fetch` is
 * injected so tests run against canned responses. Nothing here touches the
 * database; results are shaped for `src/engine/energy.js`.
 */

import { parseTariffCode, m3ToKWh } from '../engine/energy.js';

const BASE = 'https://api.octopus.energy/v1';

const MESSAGES = {
  auth: 'Octopus rejected the API key — check it in Settings',
  'not-found': 'Account number not found',
  network: "Couldn't reach Octopus",
  http: 'Octopus returned an error',
};

export class OctopusError extends Error {
  /**
   * @param {'auth'|'not-found'|'network'|'http'} code
   * @param {string} [detail]
   * @param {number} [status] the HTTP status, when the error came from a response
   */
  constructor(code, detail, status) {
    super(detail ? `${MESSAGES[code]} (${detail})` : MESSAGES[code]);
    this.name = 'OctopusError';
    this.code = code;
    if (status != null) this.status = status;
  }
}

/** The plain, user-facing message for an Octopus error. */
export function octopusErrorMessage(err) {
  return MESSAGES[err?.code] ?? MESSAGES.http;
}

const later = (a, b) => (Date.parse(a) >= Date.parse(b) ? a : b);
const earlier = (a, b) => {
  if (a == null) return b;
  if (b == null) return a;
  return Date.parse(a) <= Date.parse(b) ? a : b;
};

/**
 * @param {{ accountNumber: string, apiKey: string, fetch: typeof fetch }} opts
 */
export function createOctopusClient({ accountNumber, apiKey, fetch }) {
  const basic = `Basic ${btoa(`${apiKey}:`)}`;

  // Only the account lookup's 404 means "no such account"; a 404 from a
  // readings or tariff URL is reported as an Octopus error (with Retry).
  async function request(url, init, signal, { notFound = 'http' } = {}) {
    let res;
    try {
      res = await fetch(url, { ...init, signal });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new OctopusError('network');
    }
    if (res.status === 401 || res.status === 403) throw new OctopusError('auth', undefined, res.status);
    if (res.status === 404) throw new OctopusError(notFound, notFound === 'http' ? 'HTTP 404' : undefined, 404);
    if (!res.ok) throw new OctopusError('http', `HTTP ${res.status}`, res.status);
    return res.json();
  }

  const getJson = (url, signal, opts) => request(url, { headers: { Authorization: basic } }, signal, opts);

  async function getAllPages(url, signal) {
    const out = [];
    let next = url;
    while (next) {
      const body = await getJson(next, signal);
      out.push(...(body.results ?? []));
      next = body.next;
    }
    return out;
  }

  async function graphql(query, variables, token, signal) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = token;
    return request(`${BASE}/graphql/`, { method: 'POST', headers, body: JSON.stringify({ query, variables }) }, signal);
  }

  const toAgreements = (list) =>
    (list ?? []).map((a) => ({ tariffCode: a.tariff_code, from: a.valid_from, to: a.valid_to ?? null }));

  async function getAccount(signal) {
    const body = await getJson(`${BASE}/accounts/${encodeURIComponent(accountNumber)}/`, signal, { notFound: 'not-found' });
    const props = body.properties ?? [];
    const property =
      props.find((p) => !p.moved_out_at) ??
      [...props].sort((a, b) => Date.parse(b.moved_in_at) - Date.parse(a.moved_in_at))[0];
    if (!property) return { electricity: null, gas: null };

    const elec = (property.electricity_meter_points ?? []).find((m) => !m.is_export);
    const gas = (property.gas_meter_points ?? [])[0];
    return {
      electricity: elec
        ? { id: elec.mpan, serials: elec.meters.map((m) => m.serial_number), agreements: toAgreements(elec.agreements) }
        : null,
      gas: gas
        ? { id: gas.mprn, serials: gas.meters.map((m) => m.serial_number), agreements: toAgreements(gas.agreements) }
        : null,
    };
  }

  async function getReadings(fuel, meterPoint, fromIso, toIso, gasUnits, signal) {
    const byStart = new Map();
    for (const serial of meterPoint.serials) {
      const q = new URLSearchParams({ period_from: fromIso, period_to: toIso, page_size: '25000', order_by: 'period' });
      const url = `${BASE}/${fuel}-meter-points/${meterPoint.id}/meters/${serial}/consumption/?${q}`;
      for (const row of await getAllPages(url, signal)) {
        const t = Date.parse(row.interval_start);
        if (byStart.has(t)) continue;
        const kWh = fuel === 'gas' && gasUnits === 'm3' ? m3ToKWh(row.consumption) : row.consumption;
        byStart.set(t, { start: row.interval_start, kWh });
      }
    }
    return [...byStart.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r);
  }

  /** Rates for one agreement, each window clamped to [from, to). */
  async function getRates(fuel, tariffCode, kind, from, to, signal) {
    const { product } = parseTariffCode(tariffCode);
    const q = new URLSearchParams({ period_from: from, period_to: to, page_size: '1500' });
    const url = `${BASE}/products/${product}/${fuel}-tariffs/${tariffCode}/${kind}/?${q}`;
    const rows = await getAllPages(url, signal);
    return rows
      .filter((r) => r.payment_method == null || r.payment_method === 'DIRECT_DEBIT')
      .map((r) => ({ from: later(r.valid_from, from), to: earlier(r.valid_to ?? null, to), value: r.value_inc_vat }))
      .filter((r) => Date.parse(r.from) < Date.parse(r.to));
  }

  /**
   * Readings and rates for one fuel over [fromIso, toIso).
   * @returns {Promise<object>} FuelData
   */
  async function getFuelData(fuel, meterPoint, fromIso, toIso, { gasUnits }, signal) {
    const unitRates = [];
    const standingCharges = [];
    const rateJobs = [];
    for (const a of meterPoint.agreements) {
      if (parseTariffCode(a.tariffCode).registers === 2) continue; // Economy 7: unsupported
      const from = later(a.from, fromIso);
      const to = earlier(a.to, toIso);
      if (Date.parse(from) >= Date.parse(to)) continue;
      rateJobs.push(
        getRates(fuel, a.tariffCode, 'standard-unit-rates', from, to, signal).then((r) => unitRates.push(...r)),
        getRates(fuel, a.tariffCode, 'standing-charges', from, to, signal).then((r) => standingCharges.push(...r))
      );
    }
    const [readings] = await Promise.all([getReadings(fuel, meterPoint, fromIso, toIso, gasUnits, signal), ...rateJobs]);
    return { fuel, agreements: meterPoint.agreements, readings, unitRates, standingCharges };
  }

  /** The account balance exactly as GraphQL returns it (pence; see `normaliseBalance`). */
  async function getBalanceRaw(signal) {
    const tokenRes = await graphql(
      'mutation($k: String!) { obtainKrakenToken(input: { APIKey: $k }) { token } }',
      { k: apiKey },
      null,
      signal
    );
    const token = tokenRes?.data?.obtainKrakenToken?.token;
    if (!token) throw new OctopusError('auth');
    const res = await graphql('query($n: String!) { account(accountNumber: $n) { balance } }', { n: accountNumber }, token, signal);
    const balance = res?.data?.account?.balance;
    if (res.errors?.length || typeof balance !== 'number') throw new OctopusError('http', 'balance unavailable');
    return balance;
  }

  /** All current Octopus domestic products (public endpoint). */
  const getProducts = (signal) =>
    getAllPages(`${BASE}/products/?${new URLSearchParams({ brand: 'OCTOPUS_ENERGY', is_business: 'false', page_size: '200' })}`, signal);

  const getProductDetail = (code, signal) => getJson(`${BASE}/products/${encodeURIComponent(code)}/`, signal);

  /** Electricity rates for any tariff code over [fromIso, toIso). */
  const getTariffRates = (tariffCode, kind, fromIso, toIso, signal) =>
    getRates('electricity', tariffCode, kind, fromIso, toIso, signal);

  /** Readings only (no rates) for one fuel over [fromIso, toIso) — the Heating view's need. */
  function getConsumption(fuel, meterPoint, fromIso, toIso, { gasUnits }, signal) {
    return getReadings(fuel, meterPoint, fromIso, toIso, gasUnits, signal);
  }

  return { getAccount, getFuelData, getConsumption, getBalanceRaw, getProducts, getProductDetail, getTariffRates };
}
