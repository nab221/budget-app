/**
 * Test-only fake of the Octopus API for the Energy hook and screen tests.
 * Generates half-hourly readings for whatever range is asked for: electricity
 * 0.5 kWh a slot (0.4 before 2026), gas 0.1 m³ a slot, on Flexible Octopus
 * with flat rates. `delays` maps a URL substring to a response delay (ms);
 * `gapDays` lists UTC dates (`yyyy-MM-dd`) with no readings for either fuel;
 * `readingsUntil` (ISO instant) is when the meter data stops arriving, and
 * `gasReadingsUntil` overrides it for gas; `noUnitRates` publishes no unit rates.
 */
import { vi } from 'vitest';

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

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const page = (results) => json({ count: results.length, next: null, previous: null, results });

function readings(from, to, perSlot, gapDays = [], until = null) {
  const out = [];
  const end = until ? Math.min(Date.parse(to), Date.parse(until)) : Date.parse(to);
  for (let t = Date.parse(from); t < end; t += 1800000) {
    if (gapDays.includes(new Date(t).toISOString().slice(0, 10))) continue;
    out.push({ consumption: perSlot(t), interval_start: new Date(t).toISOString() });
  }
  return out;
}

export function fakeOctopus({ accountStatus = 200, balance = 4800, balanceStatus = 200, delays = {}, gapDays = [], readingsUntil = null, gasReadingsUntil = null, noUnitRates = false } = {}) {
  return vi.fn(async (url, init) => {
    const delay = Object.entries(delays).find(([k]) => url.includes(k))?.[1];
    if (delay) await new Promise((r) => setTimeout(r, delay));
    if (url.includes('/graphql/')) {
      if (balanceStatus !== 200) return json({}, balanceStatus);
      if (init.body.includes('obtainKrakenToken')) return json({ data: { obtainKrakenToken: { token: 'tok' } } });
      return json({ data: { account: { balance } } });
    }
    if (url.includes('/accounts/')) return json(accountStatus === 200 ? ACCOUNT : {}, accountStatus);
    const q = new URL(url).searchParams;
    const from = q.get('period_from');
    const to = q.get('period_to');
    if (url.includes('/electricity-meter-points/')) {
      return page(readings(from, to, (t) => (t < Date.parse('2026-01-01T00:00:00Z') ? 0.4 : 0.5), gapDays, readingsUntil));
    }
    if (url.includes('/gas-meter-points/')) return page(readings(from, to, () => 0.1, gapDays, gasReadingsUntil ?? readingsUntil));
    if (noUnitRates && url.includes('standard-unit-rates')) return page([]);
    const gas = url.includes('/gas-tariffs/');
    const value = url.includes('standing-charges')
      ? (gas ? RATES.gasStanding : RATES.elecStanding)
      : (gas ? RATES.gasUnit : RATES.elecUnit);
    return page([{ value_inc_vat: value, valid_from: '2020-01-01T00:00:00Z', valid_to: null, payment_method: 'DIRECT_DEBIT' }]);
  });
}
