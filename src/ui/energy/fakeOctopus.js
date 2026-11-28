/**
 * Test-only fake of the Octopus API for the Energy hook and screen tests.
 * Generates half-hourly readings for whatever range is asked for: electricity
 * 0.5 kWh a slot (0.4 before 2026), gas 0.1 m³ a slot, on Flexible Octopus
 * with flat rates. `delays` maps a URL substring to a response delay (ms);
 * `gapDays` lists UTC dates (`yyyy-MM-dd`) with no readings for either fuel;
 * `readingsUntil` (ISO instant) is when the meter data stops arriving, and
 * `gasReadingsUntil` overrides it for gas; `noUnitRates` publishes no unit rates.
 *
 * Solar sizing: `elecTariffCode` overrides the account's electricity agreement;
 * `readingsFrom` (ISO instant) is when the electricity readings start. The
 * public `/products/` list serves PRODUCTS; Go and Flux publish half-hourly
 * London-clock rates (SOLAR_RATES), Outgoing a flat rate, and Intelligent Go no
 * unit rates or standing charges — only its product detail (IOG_DETAIL), which
 * `noIogDetail` turns into a 404. `statuses` maps a URL substring to an HTTP
 * error status served instead of the normal response.
 *
 * Heating: `gasPerSlot(tMs)` overrides the gas m³ per half-hour; `noGas` serves
 * an account without a gas meter.
 */
import { vi } from 'vitest';
import { londonSlotOfDay } from '../../engine/solar.js';

export const RATES = { elecUnit: 24.5, elecStanding: 53.35, gasUnit: 6.2, gasStanding: 29.24 };

export const ACCOUNT = {
  properties: [{
    moved_in_at: '2020-01-01T00:00:00Z',
    moved_out_at: null,
    electricity_meter_points: [{
      mpan: 'M1', is_export: false, meters: [{ serial_number: 'E1' }],
      agreements: [{ tariff_code: 'E-1R-VAR-22-11-01-C', valid_from: '2020-01-01T00:00:00Z', valid_to: null }],
    }],
    gas_meter_points: [{
      mprn: 'G1', meters: [{ serial_number: 'GS1' }],
      agreements: [{ tariff_code: 'G-1R-VAR-22-11-01-C', valid_from: '2020-01-01T00:00:00Z', valid_to: null }],
    }],
  }],
};

export const PRODUCTS = [
  { code: 'VAR-22-11-01', display_name: 'Flexible Octopus', direction: 'IMPORT', is_business: false, available_from: '2022-11-01T00:00:00Z' },
  { code: 'VAR-FIX-24-01-01', display_name: 'Fixed', direction: 'IMPORT', is_business: false, available_from: '2024-01-01T00:00:00Z' },
  { code: 'GO-VAR-22-10-14', display_name: 'Octopus Go', direction: 'IMPORT', is_business: false, available_from: '2022-10-14T00:00:00Z' },
  { code: 'IOG-SMB-VAR-26-11-04', display_name: 'Intelligent Octopus Go', direction: 'IMPORT', is_business: false, available_from: '2026-11-05T00:00:00Z' },
  { code: 'FLUX-IMPORT-23-02-14', display_name: 'Octopus Flux Import', direction: 'IMPORT', is_business: false, available_from: '2023-02-14T00:00:00Z' },
  { code: 'FLUX-EXPORT-23-02-14', display_name: 'Octopus Flux Export', direction: 'EXPORT', is_business: false, available_from: '2023-02-14T00:00:00Z' },
  { code: 'OUTGOING-VAR-24-10-26', display_name: 'Outgoing Octopus', direction: 'EXPORT', is_business: false, available_from: '2024-10-26T00:00:00Z' },
];

const inSlots = (slot, from, to) => slot >= from && slot < to;

/** Time-of-use unit rates by London clock half-hour, and standing charges (p). */
export const SOLAR_RATES = {
  'GO-VAR-22-10-14': { unit: (s) => (inSlots(s, 1, 11) ? 8.5 : 27), standing: 50 },
  'FLUX-IMPORT-23-02-14': { unit: (s) => (inSlots(s, 4, 10) ? 17 : inSlots(s, 32, 38) ? 38 : 28), standing: 53.35 },
  'FLUX-EXPORT-23-02-14': { unit: (s) => (inSlots(s, 4, 10) ? 7 : inSlots(s, 32, 38) ? 30 : 15), standing: 0 },
  'OUTGOING-VAR-24-10-26': { unit: () => 12, standing: 0 },
};

export const IOG_DETAIL = {
  code: 'IOG-SMB-VAR-26-11-04',
  four_rate_ev_electricity_tariffs: {
    _C: { direct_debit_monthly: { day_unit_rate_inc_vat: 27.5, night_unit_rate_inc_vat: 7, standing_charge_inc_vat: 53.35 } },
  },
};

function halfHourlyRates(from, to, unit) {
  const out = [];
  for (let t = Date.parse(from); t < Date.parse(to); t += 1800000) {
    const iso = new Date(t).toISOString();
    out.push({ value_inc_vat: unit(londonSlotOfDay(iso)), valid_from: iso, valid_to: new Date(t + 1800000).toISOString(), payment_method: null });
  }
  return out;
}

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const page = (results) => json({ count: results.length, next: null, previous: null, results });

function readings(from, to, perSlot, gapDays = [], until = null, since = null) {
  const out = [];
  const end = until ? Math.min(Date.parse(to), Date.parse(until)) : Date.parse(to);
  const start = since ? Math.max(Date.parse(from), Date.parse(since)) : Date.parse(from);
  for (let t = start; t < end; t += 1800000) {
    if (gapDays.includes(new Date(t).toISOString().slice(0, 10))) continue;
    out.push({ consumption: perSlot(t), interval_start: new Date(t).toISOString() });
  }
  return out;
}

function accountWith(elecTariffCode) {
  if (!elecTariffCode) return ACCOUNT;
  const [property] = ACCOUNT.properties;
  const [elec] = property.electricity_meter_points;
  return {
    properties: [{
      ...property,
      electricity_meter_points: [{ ...elec, agreements: [{ ...elec.agreements[0], tariff_code: elecTariffCode }] }],
    }],
  };
}

export function fakeOctopus({
  accountStatus = 200, balance = 4800, balanceStatus = 200, delays = {}, gapDays = [], readingsUntil = null,
  gasReadingsUntil = null, noUnitRates = false, elecTariffCode = null, readingsFrom = null, noIogDetail = false,
  statuses = {}, gasPerSlot = () => 0.1, noGas = false,
} = {}) {
  return vi.fn(async (url, init) => {
    const delay = Object.entries(delays).find(([k]) => url.includes(k))?.[1];
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const status = Object.entries(statuses).find(([k]) => url.includes(k))?.[1];
    if (status) return json({}, status);
    if (url.includes('/graphql/')) {
      if (balanceStatus !== 200) return json({}, balanceStatus);
      if (init.body.includes('obtainKrakenToken')) return json({ data: { obtainKrakenToken: { token: 'tok' } } });
      return json({ data: { account: { balance } } });
    }
    if (url.includes('/accounts/')) {
      if (accountStatus !== 200) return json({}, accountStatus);
      const account = accountWith(elecTariffCode);
      return json(noGas ? { properties: [{ ...account.properties[0], gas_meter_points: [] }] } : account);
    }
    const { pathname, searchParams: q } = new URL(url);
    if (pathname === '/v1/products/') return page(PRODUCTS);
    const detail = /^\/v1\/products\/([^/]+)\/$/.exec(pathname);
    if (detail) {
      if (detail[1] === IOG_DETAIL.code && !noIogDetail) return json(IOG_DETAIL);
      return json({ detail: 'Not found.' }, 404);
    }
    const from = q.get('period_from');
    const to = q.get('period_to');
    if (url.includes('/electricity-meter-points/')) {
      return page(readings(from, to, (t) => (t < Date.parse('2026-01-01T00:00:00Z') ? 0.4 : 0.5), gapDays, readingsUntil, readingsFrom));
    }
    if (url.includes('/gas-meter-points/')) return page(readings(from, to, gasPerSlot, gapDays, gasReadingsUntil ?? readingsUntil));
    if (noUnitRates && url.includes('standard-unit-rates')) return page([]);
    const product = /\/products\/([^/]+)\/electricity-tariffs\//.exec(pathname)?.[1];
    if (product === IOG_DETAIL.code) return page([]);
    const solar = SOLAR_RATES[product];
    if (solar) {
      if (url.includes('standing-charges')) {
        return page([{ value_inc_vat: solar.standing, valid_from: '2020-01-01T00:00:00Z', valid_to: null, payment_method: null }]);
      }
      return page(halfHourlyRates(from, to, solar.unit));
    }
    const gas = url.includes('/gas-tariffs/');
    const value = url.includes('standing-charges')
      ? (gas ? RATES.gasStanding : RATES.elecStanding)
      : (gas ? RATES.gasUnit : RATES.elecUnit);
    return page([{ value_inc_vat: value, valid_from: '2020-01-01T00:00:00Z', valid_to: null, payment_method: 'DIRECT_DEBIT' }]);
  });
}
