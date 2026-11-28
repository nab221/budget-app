import { resetDb } from '../../db/test-utils.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup } from '@testing-library/react';
import { settings } from '../../db/settings.js';
import { londonDay } from '../../engine/energy.js';
import { useInsightsData } from './useInsightsData.js';
import { useEnergyData } from './useEnergyData.js';
import { clearEnergyCache } from './energyCache.js';
import { fakeOctopus } from './fakeOctopus.js';
import { fakeOpenMeteo, routeFetch } from './fakeOpenMeteo.js';

const NOW = new Date('2026-11-28T10:00:00Z');
const realFetch = globalThis.fetch;
const READY = { timeout: 15000 };

const tempOn = (day) => {
  const doy = (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${day.slice(0, 4)}-01-15T00:00:00Z`)) / 86400000;
  return Math.round((9 - 10 * Math.cos((2 * Math.PI * doy) / 365)) * 10) / 10;
};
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
  return { oct, met };
}

const consumptionCalls = (oct) => oct.mock.calls.filter(([u]) => String(u).includes('/consumption/')).length;

beforeEach(async () => {
  await resetDb();
  clearEnergyCache();
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe('useInsightsData', () => {
  it('is unconfigured without an account and key, and makes no requests', async () => {
    const { oct } = install();
    const { result } = renderHook(() => useInsightsData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('unconfigured'));
    expect(oct).not.toHaveBeenCalled();
  });

  it('builds the insights with temperatures from the last 12 months to yesterday', async () => {
    await configure();
    const { met } = install();
    const { result } = renderHook(() => useInsightsData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    const { insights, weather } = result.current;
    expect(weather).toBe('ok');
    expect(insights.gasSplit).toBe(true);
    expect(insights.monthSoFar.month).toBe('2026-11');
    expect(insights.alwaysOn.watts).toBeCloseTo(1000, 6); // the fake's flat 0.5 kWh a half-hour
    const q = new URL(met.mock.calls[0][0]).searchParams;
    expect([q.get('start_date'), q.get('end_date')]).toEqual(['2025-11-01', '2026-11-27']);
  });

  it('reuses the Usage view\'s readings: opening Insights after Usage fetches no more readings', async () => {
    await configure();
    const { oct } = install();
    const usage = renderHook(() => useEnergyData({ period: 'month', anchor: '2026-11', now: NOW }));
    await waitFor(() => expect(usage.result.current.status).toBe('ready'), READY);
    const before = consumptionCalls(oct);
    const { result } = renderHook(() => useInsightsData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(consumptionCalls(oct)).toBe(before);
  });

  it('runs without a location, leaving gas unsplit and fetching no weather', async () => {
    await configure({ location: false });
    const { met } = install();
    const { result } = renderHook(() => useInsightsData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(result.current.weather).toBe('no-location');
    expect(result.current.insights.gasSplit).toBe(false);
    expect(met).not.toHaveBeenCalled();
  });

  it('keeps going when the temperature fetch fails', async () => {
    await configure();
    install({ meteo: { dailyTemp: tempOn, dailyStatus: 500 } });
    const { result } = renderHook(() => useInsightsData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), READY);
    expect(result.current.weather).toBe('failed');
    expect(result.current.insights.gasSplit).toBe(false);
  });

  it('fails on an Octopus error', async () => {
    await configure();
    install({ octopus: { gasPerSlot, accountStatus: 401 } });
    const { result } = renderHook(() => useInsightsData({ now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('error'), READY);
  });
});
