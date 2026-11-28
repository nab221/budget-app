import { resetDb } from '../../db/test-utils.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup, act } from '@testing-library/react';
import { settings } from '../../db/settings.js';
import { OpenMeteoError } from '../../api/openMeteo.js';
import { londonDay } from '../../engine/energy.js';
import { useHeatingData } from './useHeatingData.js';
import { clearEnergyCache } from './energyCache.js';
import { fakeOctopus } from './fakeOctopus.js';
import { fakeOpenMeteo, routeFetch } from './fakeOpenMeteo.js';

const NOW = new Date('2026-11-28T10:00:00Z');
const realFetch = globalThis.fetch;
const READY = { timeout: 15000 };

/** −1 °C mid-January to 19 °C mid-July. */
const tempOn = (day) => {
  const doy = (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${day.slice(0, 4)}-01-15T00:00:00Z`)) / 86400000;
  return Math.round((9 - 10 * Math.cos((2 * Math.PI * doy) / 365)) * 10) / 10;
};
/** 8 kWh/day + 2.4 kWh per degree below 15.5 °C, spread over 48 half-hours. */
const gasPerSlot = (t) => (8 + 2.4 * Math.max(0, 15.5 - tempOn(londonDay(new Date(t).toISOString())))) / 48;

async function configure({ location = true } = {}) {
  await settings.setOctopusAccountNumber('A-1234ABCD');
  await settings.setOctopusApiKey('sk_test_key');
  await settings.setEnergyGasUnits('kWh');
  if (location) await settings.setSolarPlan({ latitude: 52.5, longitude: -1.9 });
}

function install({ octopus = { gasPerSlot }, meteo = { dailyTemp: tempOn } } = {}) {
  const oct = fakeOctopus(octopus);
  const met = fakeOpenMeteo(meteo);
  globalThis.fetch = routeFetch(oct, met);
  return { fetch: globalThis.fetch, oct, met };
}

beforeEach(async () => {
  await resetDb();
  clearEnergyCache();
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe('useHeatingData', () => {
  it('is unconfigured without an account and key, and makes no requests', async () => {
    const { fetch } = install();
    const { result } = renderHook(() => useHeatingData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('unconfigured'));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('needs a location, and saving one into the solar plan starts the analysis', async () => {
    await configure({ location: false });
    const { fetch } = install();
    const { result } = renderHook(() => useHeatingData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('needs-location'));
    expect(fetch).not.toHaveBeenCalled();
    await act(() => result.current.saveLocation({ latitude: 52.5, longitude: -1.9 }));
    expect(await settings.getSolarPlan()).toMatchObject({ latitude: 52.5, longitude: -1.9, maxKwp: null });
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
  });

  it('fits the signature, compares two years and fetches temperatures once from 10 years back', async () => {
    await configure();
    const { met, oct } = install();
    const { result } = renderHook(() => useHeatingData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    const { analysis } = result.current;
    expect(analysis.current.range).toEqual({ from: '2025-11-01', to: '2026-11-01' });
    expect(analysis.current.fit.balanceC).toBe(15.5);
    expect(analysis.current.fit.kWhPerDegreeDay).toBeCloseTo(2.4, 1);
    expect(analysis.current.fit.baseKWhPerDay).toBeCloseTo(8, 0);
    expect(analysis.previous).not.toBeNull();
    expect(Math.abs(analysis.changePct)).toBeLessThanOrEqual(1);
    expect(analysis.slopeChangePct).toBe(0);
    expect(met).toHaveBeenCalledTimes(1);
    const q = new URL(met.mock.calls[0][0]).searchParams;
    expect(q.get('start_date')).toBe('2014-11-01');
    expect(q.get('end_date')).toBe('2026-10-31');
    expect(q.get('latitude')).toBe('52.5');
    // Readings only: no tariff rates are fetched for the analysis.
    expect(oct.mock.calls.filter(([u]) => /standard-unit-rates|standing-charges/.test(u))).toHaveLength(0);
  });

  it('drops days the archive has no temperature for', async () => {
    await configure();
    install({ meteo: { dailyTemp: (d) => (d >= '2026-10-29' ? null : tempOn(d)) } });
    const { result } = renderHook(() => useHeatingData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(result.current.analysis.current.days).toBe(362);
  });

  it('fails with a temperature error when the 10-year history is mostly missing', async () => {
    await configure();
    install({ meteo: { dailyTemp: (d) => (d < '2021-01-01' ? null : tempOn(d)) } });
    const { result } = renderHook(() => useHeatingData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('error'), READY);
    expect(result.current.error.subject).toBe('temperature');
  });

  it('says so when the account has no gas meter', async () => {
    await configure();
    install({ octopus: { noGas: true } });
    const { result } = renderHook(() => useHeatingData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('no-gas'), READY);
  });

  it('is insufficient when gas does not follow the temperature', async () => {
    await configure();
    install({ octopus: {} });
    const { result } = renderHook(() => useHeatingData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('insufficient'), READY);
    expect(result.current.coverage).toMatchObject({ days: 365, reason: 'no-pattern' });
    expect(result.current.analysis).toBeNull();
  });

  it('fails with a temperature error and retries', async () => {
    await configure();
    install({ meteo: { dailyTemp: tempOn, dailyStatus: 500 } });
    const { result } = renderHook(() => useHeatingData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('error'), READY);
    expect(result.current.error).toBeInstanceOf(OpenMeteoError);
    expect(result.current.error.subject).toBe('temperature');
    install();
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
  });
});
