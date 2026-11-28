import { resetDb } from '../../db/test-utils.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup, act } from '@testing-library/react';
import { settings } from '../../db/settings.js';
import { useSolarData } from './useSolarData.js';
import { useEnergyData, clearEnergyCache } from './useEnergyData.js';
import { fakeOctopus } from './fakeOctopus.js';
import { fakeOpenMeteo, routeFetch } from './fakeOpenMeteo.js';

const NOW = new Date('2026-11-28T10:00:00Z');
const realFetch = globalThis.fetch;
const READY = { timeout: 10000 };

const PLAN = {
  latitude: 51.5, longitude: -0.12, facing: 'S', pitchDeg: 35, maxKwp: 4,
  carHomeDays: [5, 6], savingsRatePct: 4, quotes: [],
};

async function configure(plan = PLAN) {
  await settings.setOctopusAccountNumber('A-1234ABCD');
  await settings.setOctopusApiKey('sk_test_key');
  if (plan) await settings.setSolarPlan(plan);
}

function install({ octopus = {}, meteo = {} } = {}) {
  const oct = fakeOctopus(octopus);
  const met = fakeOpenMeteo(meteo);
  const fetch = routeFetch(oct, met);
  globalThis.fetch = fetch;
  return { fetch, oct, met };
}

/** Open-Meteo requests for the replay year (not the 10-year history). */
const replayCalls = (met) => met.mock.calls.filter(([u]) => new URL(u).searchParams.get('start_date') !== '2015-11-01');

const calls = (fn, ...parts) => fn.mock.calls.filter(([u]) => parts.every((p) => String(u).includes(p))).length;

beforeEach(async () => {
  await resetDb();
  clearEnergyCache();
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe('useSolarData', () => {
  it('is unconfigured without an account and key, and makes no requests', async () => {
    const { fetch } = install();
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('unconfigured'));
    expect(fetch).not.toHaveBeenCalled();
    expect(result.current.model).toBeNull();
  });

  it('needs a plan while there is none, or latitude, longitude or max kWp is missing', async () => {
    await configure(null);
    const { fetch } = install();
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('needs-plan'));
    expect(result.current.plan).toBeNull();

    await act(() => result.current.savePlan({ ...PLAN, latitude: null }));
    await waitFor(() => expect(result.current.plan?.longitude).toBe(-0.12));
    expect(result.current.status).toBe('needs-plan');
    await act(() => result.current.savePlan({ ...PLAN, maxKwp: null }));
    await waitFor(() => expect(result.current.plan?.latitude).toBe(51.5));
    expect(result.current.status).toBe('needs-plan');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('builds the model for the last 12 complete months on all four tariffs', async () => {
    await configure();
    const { met } = install();
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    const { model, range, monthsWithReadings } = result.current;
    expect(range).toEqual({ from: '2025-11-01', to: '2026-11-01' });
    expect(monthsWithReadings).toBe(12);
    expect(Array.isArray(model.grid.flux)).toBe(true);
    expect(Array.isArray(model.grid.flexible)).toBe(true);
    expect(Array.isArray(model.grid.go)).toBe(true);
    // IOG priced from its product detail (no standard-unit-rates published).
    expect(Array.isArray(model.grid.iog)).toBe(true);
    expect(model.panelSizes).toEqual([0, 2, 2.5, 3, 3.5, 4]);
    // The account is on Flexible: Today is priced and compared.
    expect(model.freeSwitch.todayCostPence).toBeGreaterThan(0);
    expect(model.yieldKWhPerKwp).toBeGreaterThan(0);

    expect(replayCalls(met)).toHaveLength(1);
    const q = new URL(replayCalls(met)[0][0]).searchParams;
    expect(q.get('start_date')).toBe('2025-10-31');
    expect(q.get('end_date')).toBe('2026-11-01');
    expect(q.get('tilt')).toBe('35');
    expect(q.get('azimuth')).toBe('0');
    expect(q.get('latitude')).toBe('51.5');
  });

  it('prices Today from the current agreement when it is none of the four', async () => {
    await configure();
    const { oct } = install({ octopus: { elecTariffCode: 'E-1R-VAR-FIX-24-01-01-C' } });
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(result.current.model.freeSwitch.todayCostPence).toBeGreaterThan(0);
    expect(calls(oct, '/E-1R-VAR-FIX-24-01-01-C/standard-unit-rates/')).toBeGreaterThan(0);
  });

  it('reuses the readings the Energy usage hook already loaded', async () => {
    await configure();
    const { oct } = install();
    const usage = renderHook(() => useEnergyData({ period: 'month', anchor: '2026-10', now: NOW }));
    await waitFor(() => expect(usage.result.current.status).toBe('ready'), READY);
    const ddFrom = 'period_from=2025-10-31T23';
    expect(calls(oct, '/electricity-meter-points/', ddFrom)).toBe(1);

    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(calls(oct, '/electricity-meter-points/', ddFrom)).toBe(1);
    expect(calls(oct, '/accounts/')).toBe(1);
  });

  it('is insufficient with fewer than 12 months of readings, and fetches no weather', async () => {
    await configure();
    const { met } = install({ octopus: { readingsFrom: '2026-06-01T00:00:00Z' } });
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('insufficient'), READY);
    expect(result.current.monthsWithReadings).toBe(5);
    expect(result.current.model).toBeNull();
    expect(met).not.toHaveBeenCalled();
  });

  it('moves the sunlight to a typical year using the 10 years before the replay window', async () => {
    await configure();
    const { met } = install({ meteo: { historyScale: 0.8 } });
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    // Replay window Nov 2025 – Oct 2026 → history 1 Nov 2015 – 31 Oct 2025.
    const history = met.mock.calls.map(([u]) => new URL(u).searchParams)
      .find((q) => q.get('start_date') === '2015-11-01');
    expect(history.get('end_date')).toBe('2025-10-31');
    expect(history.get('tilt')).toBe('35');
    // History is 0.8× this year every day → this year was 25% sunnier, and the
    // modelled yield is ~0.8× this year's (February a touch more: the history's
    // leap years give it 29 days).
    const { weather, model } = result.current;
    expect(weather.typical).toBe(true);
    expect(weather.sunnierPct).toBe(25);
    const ratio = model.yieldKWhPerKwp / weather.actualYieldKWhPerKwp;
    expect(ratio).toBeGreaterThan(0.8);
    expect(ratio).toBeLessThan(0.805);
  });

  it("falls back to this year's weather when the 10-year history can't be fetched", async () => {
    await configure();
    install({ meteo: { historyStatus: 500 } });
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(result.current.weather.typical).toBe(false);
    expect(result.current.weather.sunnierPct).toBeNull();
    expect(result.current.model.yieldKWhPerKwp).toBeCloseTo(result.current.weather.actualYieldKWhPerKwp, 6);
  });

  it('reports an Open-Meteo HTTP error', async () => {
    await configure();
    install({ meteo: { status: 500 } });
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('error'), READY);
    expect(result.current.error.code).toBe('http');
    expect(result.current.model).toBeNull();
  });

  it('marks Intelligent Go unavailable when it has neither rates nor product detail', async () => {
    await configure();
    install({ octopus: { noIogDetail: true } });
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(result.current.model.grid.iog).toBe('unavailable');
    expect(Array.isArray(result.current.model.grid.go)).toBe(true);
  });

  it('fails the load (with Retry) on a transient tariff error instead of caching it as unpriced', async () => {
    await configure();
    install({ octopus: { statuses: { 'GO-VAR-22-10-14/electricity-tariffs': 503 } } });
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('error'), READY);
    expect(result.current.error.code).toBe('http');
    expect(result.current.model).toBeNull();

    install(); // the outage clears; Retry refetches
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(Array.isArray(result.current.model.grid.go)).toBe(true);
  });

  it('marks a tariff unavailable when its rates are not found (404)', async () => {
    await configure();
    install({ octopus: { statuses: { 'GO-VAR-22-10-14/electricity-tariffs': 404 } } });
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(result.current.model.grid.go).toBe('unavailable');
    expect(Array.isArray(result.current.model.grid.flexible)).toBe(true);
  });

  it('is a prices error when no tariff can be priced', async () => {
    await configure();
    install({ octopus: { noUnitRates: true, noIogDetail: true } });
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('error'), READY);
    expect(result.current.error.code).toBe('prices');
    expect(result.current.error.message).toBe("Couldn't fetch Octopus tariff prices");
  });

  it('re-runs the model without refetching when the savings rate changes', async () => {
    await configure();
    const { fetch, met } = install();
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    const before = result.current.model;
    const requests = fetch.mock.calls.length;

    await act(() => result.current.savePlan({ ...PLAN, savingsRatePct: 8 }));
    await waitFor(() => expect(result.current.plan.savingsRatePct).toBe(8));
    expect(result.current.status).toBe('ready');
    expect(result.current.model).not.toBe(before);
    const cell = (m) => m.grid.go[1][1];
    expect(cell(result.current.model).annualSavingPence).toBe(cell(before).annualSavingPence);
    expect(cell(result.current.model).npvPence).not.toBe(cell(before).npvPence);
    expect(met).toHaveBeenCalledTimes(2); // replay year + 10-year history, once each
    expect(fetch.mock.calls.length).toBe(requests);
  });

  it('refetches the weather when the roof facing changes', async () => {
    await configure();
    const { met } = install();
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    await act(() => result.current.savePlan({ ...PLAN, facing: 'SE' }));
    await waitFor(() => expect(replayCalls(met)).toHaveLength(2), READY);
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(new URL(replayCalls(met)[1][0]).searchParams.get('azimuth')).toBe('-45');
  });

  it('settles when no `now` is passed (production) instead of re-running forever', async () => {
    await configure();
    install();
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useSolarData();
    });
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    const settled = renders;
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(renders).toBe(settled);
  });

  it('refresh clears the cache and refetches', async () => {
    await configure();
    const { met } = install();
    const { result } = renderHook(() => useSolarData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    const first = result.current.updatedAt;
    expect(first).toBeInstanceOf(Date);
    await act(() => new Promise((r) => setTimeout(r, 5)));
    act(() => result.current.refresh());
    await waitFor(() => expect(replayCalls(met)).toHaveLength(2), READY);
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(result.current.updatedAt.getTime()).toBeGreaterThan(first.getTime());
  });
});
