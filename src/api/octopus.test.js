import { describe, it, expect, vi } from 'vitest';
import { createOctopusClient, OctopusError, octopusErrorMessage } from './octopus.js';

const BASE = 'https://api.octopus.energy/v1';

const ACCOUNT = {
  number: 'A-1234ABCD',
  properties: [
    {
      id: 1,
      moved_in_at: '2018-01-01T00:00:00Z',
      moved_out_at: '2022-01-01T00:00:00Z',
      electricity_meter_points: [{ mpan: 'OLD', is_export: false, meters: [{ serial_number: 'OLD' }], agreements: [] }],
      gas_meter_points: [],
    },
    {
      id: 2,
      moved_in_at: '2022-01-01T00:00:00Z',
      moved_out_at: null,
      electricity_meter_points: [
        { mpan: 'EXPORT', is_export: true, meters: [{ serial_number: 'X' }], agreements: [] },
        {
          mpan: '1900000000001',
          is_export: false,
          meters: [{ serial_number: 'E1' }, { serial_number: 'E2' }],
          agreements: [
            { tariff_code: 'E-1R-INTELLI-VAR-22-10-14-C', valid_from: '2025-01-01T00:00:00Z', valid_to: '2026-03-01T00:00:00Z' },
            { tariff_code: 'E-1R-VAR-22-11-01-C', valid_from: '2026-03-01T00:00:00Z', valid_to: null },
          ],
        },
      ],
      gas_meter_points: [
        {
          mprn: '7000001',
          meters: [{ serial_number: 'G1' }],
          agreements: [{ tariff_code: 'G-1R-VAR-22-11-01-C', valid_from: '2025-01-01T00:00:00Z', valid_to: null }],
        },
      ],
    },
  ],
};

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const page = (results, next = null) => json({ count: results.length, next, previous: null, results });

/** A fake fetch: first route whose test matches the URL answers. */
function router(routes) {
  return vi.fn(async (url, init) => {
    for (const [test, answer] of routes) {
      if (typeof test === 'string' ? url.startsWith(test) : test(url, init)) return answer(url, init);
    }
    throw new Error(`unrouted ${url}`);
  });
}

const client = (fetch) => createOctopusClient({ accountNumber: 'A-1234ABCD', apiKey: 'sk_test_key', fetch });

describe('getAccount', () => {
  it('picks the current property, skips export, returns serials and agreements', async () => {
    const fetch = router([[`${BASE}/accounts/A-1234ABCD/`, () => json(ACCOUNT)]]);
    const acct = await client(fetch).getAccount();
    expect(acct.electricity).toEqual({
      id: '1900000000001',
      serials: ['E1', 'E2'],
      agreements: [
        { tariffCode: 'E-1R-INTELLI-VAR-22-10-14-C', from: '2025-01-01T00:00:00Z', to: '2026-03-01T00:00:00Z' },
        { tariffCode: 'E-1R-VAR-22-11-01-C', from: '2026-03-01T00:00:00Z', to: null },
      ],
    });
    expect(acct.gas.id).toBe('7000001');
  });

  it('sends HTTP Basic auth with the key as username', async () => {
    const fetch = router([[`${BASE}/accounts/`, () => json(ACCOUNT)]]);
    await client(fetch).getAccount();
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe(`Basic ${btoa('sk_test_key:')}`);
  });

  it('returns null for a fuel with no meter point', async () => {
    const noGas = { properties: [{ ...ACCOUNT.properties[1], gas_meter_points: [] }] };
    const fetch = router([[`${BASE}/accounts/`, () => json(noGas)]]);
    expect((await client(fetch).getAccount()).gas).toBeNull();
  });

  it('maps 401 to an auth error and 404 to not-found', async () => {
    await expect(client(router([[BASE, () => json({}, 401)]])).getAccount()).rejects.toMatchObject({ code: 'auth' });
    await expect(client(router([[BASE, () => json({}, 404)]])).getAccount()).rejects.toMatchObject({ code: 'not-found' });
  });

  it('keeps the HTTP status on errors from a response, without changing code or message', async () => {
    const statusOf = async (status) => client(router([[BASE, () => json({}, status)]])).getAccount().catch((e) => e);
    expect(await statusOf(401)).toMatchObject({ code: 'auth', status: 401, message: 'Octopus rejected the API key — check it in Settings' });
    expect(await statusOf(404)).toMatchObject({ code: 'not-found', status: 404, message: 'Account number not found' });
    expect(await statusOf(503)).toMatchObject({ code: 'http', status: 503, message: 'Octopus returned an error (HTTP 503)' });
  });

  it('maps a network failure to a network error', async () => {
    const fetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const err = await client(fetch).getAccount().catch((e) => e);
    expect(err).toBeInstanceOf(OctopusError);
    expect(err.code).toBe('network');
  });

  it('lets an abort through untouched', async () => {
    const abort = new DOMException('aborted', 'AbortError');
    const fetch = vi.fn(async () => { throw abort; });
    await expect(client(fetch).getAccount()).rejects.toBe(abort);
  });
});

describe('getFuelData', () => {
  const elecPoint = {
    id: '1900000000001',
    serials: ['E1', 'E2'],
    agreements: [
      { tariffCode: 'E-1R-INTELLI-VAR-22-10-14-C', from: '2025-01-01T00:00:00Z', to: '2026-03-01T00:00:00Z' },
      { tariffCode: 'E-1R-VAR-22-11-01-C', from: '2026-03-01T00:00:00Z', to: null },
    ],
  };
  const consumption = (serial) => `${BASE}/electricity-meter-points/1900000000001/meters/${serial}/consumption/`;
  const flexRates = `${BASE}/products/VAR-22-11-01/electricity-tariffs/E-1R-VAR-22-11-01-C/standard-unit-rates/`;
  const flexStanding = `${BASE}/products/VAR-22-11-01/electricity-tariffs/E-1R-VAR-22-11-01-C/standing-charges/`;
  const iogRates = `${BASE}/products/INTELLI-VAR-22-10-14/electricity-tariffs/E-1R-INTELLI-VAR-22-10-14-C/standard-unit-rates/`;
  const iogStanding = `${BASE}/products/INTELLI-VAR-22-10-14/electricity-tariffs/E-1R-INTELLI-VAR-22-10-14-C/standing-charges/`;

  function routes(overrides = []) {
    return router([
      ...overrides,
      [consumption('E1'), (url) => (url.includes('page=2')
        ? page([{ consumption: 0.3, interval_start: '2026-03-02T00:30:00Z', interval_end: '2026-03-02T01:00:00Z' }])
        : page([{ consumption: 0.2, interval_start: '2026-03-02T00:00:00Z', interval_end: '2026-03-02T00:30:00Z' }], `${consumption('E1')}?page=2`))],
      [consumption('E2'), () => page([{ consumption: 0.2, interval_start: '2026-03-02T00:00:00Z', interval_end: '2026-03-02T00:30:00Z' }])],
      [flexRates, (url) => (url.includes('page=2')
        ? page([{ value_inc_vat: 24, valid_from: '2026-03-01T00:00:00Z', valid_to: '2026-07-01T00:00:00Z', payment_method: null }])
        : page([
          { value_inc_vat: 26, valid_from: '2026-07-01T00:00:00Z', valid_to: null, payment_method: 'DIRECT_DEBIT' },
          { value_inc_vat: 28, valid_from: '2026-07-01T00:00:00Z', valid_to: null, payment_method: 'NON_DIRECT_DEBIT' },
        ], `${flexRates}?page=2`))],
      [flexStanding, () => page([{ value_inc_vat: 53, valid_from: '2020-01-01T00:00:00Z', valid_to: null, payment_method: 'DIRECT_DEBIT' }])],
      [iogRates, () => page([{ value_inc_vat: 7, valid_from: '2024-01-01T00:00:00Z', valid_to: null, payment_method: null }])],
      [iogStanding, () => page([{ value_inc_vat: 50, valid_from: '2024-01-01T00:00:00Z', valid_to: null, payment_method: null }])],
    ]);
  }

  const get = (fetch, opts = { gasUnits: 'm3' }) =>
    client(fetch).getFuelData('electricity', elecPoint, '2026-02-01T00:00:00Z', '2026-08-01T00:00:00Z', opts);

  it('follows `next` on consumption and merges serials without duplicates', async () => {
    const data = await get(routes());
    expect(data.readings).toEqual([
      { start: '2026-03-02T00:00:00Z', kWh: 0.2 },
      { start: '2026-03-02T00:30:00Z', kWh: 0.3 },
    ]);
  });

  it('asks for the window, the max page size and ascending order', async () => {
    const fetch = routes();
    await get(fetch);
    const url = new URL(fetch.mock.calls.find(([u]) => u.startsWith(consumption('E1')))[0]);
    expect(url.searchParams.get('period_from')).toBe('2026-02-01T00:00:00Z');
    expect(url.searchParams.get('period_to')).toBe('2026-08-01T00:00:00Z');
    expect(url.searchParams.get('page_size')).toBe('25000');
    expect(url.searchParams.get('order_by')).toBe('period');
  });

  it('follows `next` on unit rates and drops non-Direct-Debit rows', async () => {
    const data = await get(routes());
    const values = data.unitRates.map((r) => r.value).sort();
    expect(values).toEqual([24, 26, 7]);
  });

  it('clamps each tariff\'s rate windows to its agreement', async () => {
    const data = await get(routes());
    expect(data.unitRates.find((r) => r.value === 7)).toEqual({
      from: '2026-02-01T00:00:00Z', to: '2026-03-01T00:00:00Z', value: 7,
    });
    expect(data.standingCharges.find((r) => r.value === 53)).toEqual({
      from: '2026-03-01T00:00:00Z', to: '2026-08-01T00:00:00Z', value: 53,
    });
  });

  it('returns the meter point\'s agreements', async () => {
    const data = await get(routes());
    expect(data.fuel).toBe('electricity');
    expect(data.agreements).toBe(elecPoint.agreements);
  });

  it('reports a 404 from readings as an Octopus error, not an unknown account', async () => {
    const fetch = router([[`${BASE}/electricity-meter-points/`, () => json({}, 404)], [`${BASE}/products/`, () => page([])]]);
    await expect(get(fetch)).rejects.toMatchObject({ code: 'http' });
  });

  it('makes no rate requests for an Economy 7 agreement', async () => {
    const e7 = { ...elecPoint, agreements: [{ tariffCode: 'E-2R-VAR-22-11-01-C', from: '2026-03-01T00:00:00Z', to: null }] };
    const fetch = routes();
    await client(fetch).getFuelData('electricity', e7, '2026-03-01T00:00:00Z', '2026-04-01T00:00:00Z', { gasUnits: 'm3' });
    expect(fetch.mock.calls.some(([u]) => u.includes('/products/'))).toBe(false);
  });

  it('converts gas m³ to kWh, or leaves kWh alone', async () => {
    const gasPoint = { id: '7000001', serials: ['G1'], agreements: [{ tariffCode: 'G-1R-VAR-22-11-01-C', from: '2025-01-01T00:00:00Z', to: null }] };
    const fetch = router([
      [`${BASE}/gas-meter-points/7000001/meters/G1/consumption/`, () => page([{ consumption: 1, interval_start: '2026-03-02T00:00:00Z' }])],
      [`${BASE}/products/`, () => page([])],
    ]);
    const m3 = await client(fetch).getFuelData('gas', gasPoint, '2026-03-01T00:00:00Z', '2026-04-01T00:00:00Z', { gasUnits: 'm3' });
    expect(m3.readings[0].kWh).toBeCloseTo(11.2206, 4);
    const kwh = await client(fetch).getFuelData('gas', gasPoint, '2026-03-01T00:00:00Z', '2026-04-01T00:00:00Z', { gasUnits: 'kWh' });
    expect(kwh.readings[0].kWh).toBe(1);
  });
});

describe('getBalanceRaw', () => {
  it('gets a Kraken token, then reads the account balance with it', async () => {
    const fetch = router([
      [(url, init) => url === `${BASE}/graphql/` && init.body.includes('obtainKrakenToken'), () => json({ data: { obtainKrakenToken: { token: 'jwt-1' } } })],
      [(url, init) => url === `${BASE}/graphql/` && init.body.includes('balance'), () => json({ data: { account: { balance: 4800 } } })],
    ]);
    expect(await client(fetch).getBalanceRaw()).toBe(4800);
    const [, second] = fetch.mock.calls;
    expect(second[1].headers.Authorization).toBe('jwt-1');
    expect(JSON.parse(second[1].body).variables).toEqual({ n: 'A-1234ABCD' });
    expect(JSON.parse(fetch.mock.calls[0][1].body).variables).toEqual({ k: 'sk_test_key' });
  });

  it('maps a failed token step to an auth error', async () => {
    const fetch = router([[`${BASE}/graphql/`, () => json({ errors: [{ message: 'Invalid API key' }], data: { obtainKrakenToken: null } })]]);
    await expect(client(fetch).getBalanceRaw()).rejects.toMatchObject({ code: 'auth' });
  });
});

describe('octopusErrorMessage', () => {
  it('gives plain messages per error code', () => {
    expect(octopusErrorMessage(new OctopusError('auth'))).toBe('Octopus rejected the API key — check it in Settings');
    expect(octopusErrorMessage(new OctopusError('not-found'))).toBe('Account number not found');
    expect(octopusErrorMessage(new OctopusError('network'))).toBe("Couldn't reach Octopus");
    expect(octopusErrorMessage(new OctopusError('http'))).toBe('Octopus returned an error');
  });
});

describe('public product and tariff calls', () => {
  it('getProducts follows next across pages', async () => {
    const p2 = `${BASE}/products/?page=2`;
    const fetch = router([
      [p2, () => page([{ code: 'B' }])],
      [`${BASE}/products/?`, () => page([{ code: 'A' }], p2)],
    ]);
    const products = await client(fetch).getProducts();
    expect(products.map((p) => p.code)).toEqual(['A', 'B']);
    const first = new URL(fetch.mock.calls[0][0]);
    expect(first.searchParams.get('brand')).toBe('OCTOPUS_ENERGY');
    expect(first.searchParams.get('is_business')).toBe('false');
    expect(first.searchParams.get('page_size')).toBe('200');
  });

  it('getProductDetail fetches one product', async () => {
    const fetch = router([[`${BASE}/products/AGILE-1/`, () => json({ code: 'AGILE-1' })]]);
    expect(await client(fetch).getProductDetail('AGILE-1')).toEqual({ code: 'AGILE-1' });
  });

  it('getTariffRates filters non-DD payment methods and clamps windows', async () => {
    const fetch = router([
      [
        `${BASE}/products/VAR-22-11-01/electricity-tariffs/E-1R-VAR-22-11-01-C/standard-unit-rates/`,
        () =>
          page([
            { value_inc_vat: 25, valid_from: '2025-12-01T00:00:00Z', valid_to: '2026-06-01T00:00:00Z', payment_method: 'DIRECT_DEBIT' },
            { value_inc_vat: 99, valid_from: '2025-12-01T00:00:00Z', valid_to: null, payment_method: 'NON_DIRECT_DEBIT' },
            { value_inc_vat: 30, valid_from: '2026-06-01T00:00:00Z', valid_to: null, payment_method: null },
          ]),
      ],
    ]);
    const rates = await client(fetch).getTariffRates(
      'E-1R-VAR-22-11-01-C', 'standard-unit-rates', '2026-01-01T00:00:00Z', '2026-09-01T00:00:00Z'
    );
    expect(rates).toEqual([
      { from: '2026-01-01T00:00:00Z', to: '2026-06-01T00:00:00Z', value: 25 },
      { from: '2026-06-01T00:00:00Z', to: '2026-09-01T00:00:00Z', value: 30 },
    ]);
  });
});
