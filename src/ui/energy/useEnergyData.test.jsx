import { resetDb } from '../../db/test-utils.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup, act } from '@testing-library/react';
import { settings } from '../../db/settings.js';
import { recurringBillsRepo, categoriesRepo } from '../../db/repositories.js';
import { useEnergyData, clearEnergyCache } from './useEnergyData.js';
import { fakeOctopus } from './fakeOctopus.js';

const NOW = new Date('2026-11-28T10:00:00Z');
const realFetch = globalThis.fetch;

async function configure({ bill = true } = {}) {
  await settings.setOctopusAccountNumber('A-1234ABCD');
  await settings.setOctopusApiKey('sk_test_key');
  if (bill) {
    const categoryId = await categoriesRepo.add({ name: 'Utilities', kind: 'spending' });
    const id = await recurringBillsRepo.add({ label: 'Octopus', amountPence: 120, categoryId, frequency: 'monthly', nextDueDate: '2026-12-01' });
    await settings.setEnergyDirectDebitBillId(id);
  }
}

const consumptionCalls = (fetch, fromDay) =>
  fetch.mock.calls.filter(([u]) => u.includes('/consumption/') && u.includes(`period_from=${fromDay}`)).length;

beforeEach(async () => {
  await resetDb();
  clearEnergyCache();
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe('useEnergyData', () => {
  it('is unconfigured without an account and key, and makes no requests', async () => {
    globalThis.fetch = fakeOctopus();
    const { result } = renderHook(() => useEnergyData({ period: 'month', anchor: '2026-10', now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('unconfigured'));
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('costs the viewed month and compares it with the same month last year', async () => {
    await configure();
    globalThis.fetch = fakeOctopus();
    const { result } = renderHook(() => useEnergyData({ period: 'month', anchor: '2026-10', now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), { timeout: 5000 });
    const { view } = result.current;
    expect(view.range).toEqual({ from: '2026-10-01', to: '2026-11-01' });
    // 1490 half-hours in London October (25 Oct has 50) at 0.5 kWh.
    expect(view.fuels.electricity.summary.kWh).toBeCloseTo(745, 6);
    // Energy 30 × 588p + 25 Oct 612.5p = 18252.5 → 18253p; standing 31 × 53.35 = 1653.85 → 1654p.
    expect(view.fuels.electricity.summary.totalPence).toBe(19907);
    // Oct 2025 at 0.4 kWh: 30 × 470.4p + 26 Oct 490p = 14602p, + 1654p standing.
    expect(view.fuels.electricity.previous.totalPence).toBe(16256);
    expect(view.fuels.electricity.change).toBeCloseTo(22.46, 1);
    expect(view.chart).toHaveLength(31);
    expect(view.chart[0]).toMatchObject({ key: '2026-10-01', electricityPence: 641 });
    expect(view.inProgress).toBe(false);
    expect(view.total.totalPence).toBe(view.fuels.electricity.summary.totalPence + view.fuels.gas.summary.totalPence);
  });

  it('builds the Direct Debit panel from the linked bill, balance and last 12 months', async () => {
    await configure();
    globalThis.fetch = fakeOctopus({ balance: 4800 });
    const { result } = renderHook(() => useEnergyData({ period: 'month', anchor: '2026-11', now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), { timeout: 5000 });
    const { dd, view } = result.current;
    expect(dd.youPayPence).toBe(12000);
    expect(dd.balancePence).toBe(4800);
    expect(dd.balanceError).toBe(false);
    expect(dd.monthsAvailable).toBe(12);
    expect(dd.last12CostPence).toBeGreaterThan(0);
    expect(dd.suggestedMonthlyPence % 100).toBe(0);
    expect(dd.suggestedMonthlyPence).toBe(
      Math.max(0, Math.ceil((dd.projectedAnnualPence - 4800) / 12 / 100) * 100)
    );
    // The month in progress stops before today, like the comparison does.
    expect(view.inProgress).toBe(true);
    expect(view.fuels.electricity.summary.dayCount).toBe(27);
  });

  it('settles when no `now` is passed (production) instead of re-running forever', async () => {
    await configure();
    globalThis.fetch = fakeOctopus();
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useEnergyData({ period: 'month', anchor: '2026-10' });
    });
    await waitFor(() => expect(result.current.status).toBe('ready'), { timeout: 5000 });
    const settled = renders;
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(renders).toBe(settled);
    expect(result.current.status).toBe('ready');
  });

  it('fills missing days in the last-12-months cost with the month\'s daily average', async () => {
    await configure();
    const load = async (gapDays) => {
      clearEnergyCache();
      globalThis.fetch = fakeOctopus({ gapDays });
      const { result, unmount } = renderHook(() => useEnergyData({ period: 'month', anchor: '2026-10', now: NOW }));
      await waitFor(() => expect(result.current.status).toBe('ready'), { timeout: 5000 });
      const cost = result.current.dd.last12CostPence;
      unmount();
      return cost;
    };
    const complete = await load([]);
    // Usage is flat, so three filled January days cost the same as real ones.
    expect(await load(['2026-01-14', '2026-01-15', '2026-01-16'])).toBe(complete);
  });

  it('cuts the month in progress at the last complete day of readings, on both sides', async () => {
    await configure();
    // On the 28th, data has only arrived up to midday on the 26th.
    globalThis.fetch = fakeOctopus({ readingsUntil: '2026-11-26T12:00:00Z' });
    const { result } = renderHook(() => useEnergyData({ period: 'month', anchor: '2026-11', now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), { timeout: 5000 });
    const elec = result.current.view.fuels.electricity;
    expect(elec.summary.dayCount).toBe(25);
    expect(elec.previous.dayCount).toBe(25);
    expect(elec.summary.daysWithReadings).toBe(25);
    // Same 25 days a year apart: only the 0.4 → 0.5 kWh step shows (energy +25%).
    expect(elec.change).toBeGreaterThan(15);
  });

  it('does not refetch a period it has already loaded', async () => {
    await configure();
    const fetch = fakeOctopus();
    globalThis.fetch = fetch;
    const { result, rerender } = renderHook((p) => useEnergyData(p), {
      initialProps: { period: 'month', anchor: '2026-10', now: NOW },
    });
    await waitFor(() => expect(result.current.status).toBe('ready'), { timeout: 5000 });
    rerender({ period: 'month', anchor: '2026-09', now: NOW });
    await waitFor(() => expect(result.current.view?.range.from).toBe('2026-09-01'), { timeout: 5000 });
    const before = consumptionCalls(fetch, '2026-09-30');
    rerender({ period: 'month', anchor: '2026-10', now: NOW });
    await waitFor(() => expect(result.current.view?.range.from).toBe('2026-10-01'));
    expect(consumptionCalls(fetch, '2026-09-30')).toBe(before);
  });

  it('a slow earlier period never overwrites the newer one', async () => {
    await configure();
    // October's readings are slow; September's are fast.
    const fetch = fakeOctopus({ delays: { 'period_from=2026-09-30T23': 300 } });
    globalThis.fetch = fetch;
    const { result, rerender } = renderHook((p) => useEnergyData(p), {
      initialProps: { period: 'month', anchor: '2026-10', now: NOW },
    });
    // Switch only once October's slow request is actually in flight.
    await waitFor(() => expect(consumptionCalls(fetch, '2026-09-30')).toBeGreaterThan(0));
    rerender({ period: 'month', anchor: '2026-09', now: NOW });
    await waitFor(() => expect(result.current.view?.range.from).toBe('2026-09-01'), { timeout: 5000 });
    await act(() => new Promise((r) => setTimeout(r, 500)));
    expect(result.current.view.range.from).toBe('2026-09-01');
  });

  it('stays ready with a balance error when the balance call fails', async () => {
    await configure();
    globalThis.fetch = fakeOctopus({ balanceStatus: 500 });
    const { result } = renderHook(() => useEnergyData({ period: 'month', anchor: '2026-10', now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), { timeout: 5000 });
    expect(result.current.dd.balanceError).toBe(true);
    expect(result.current.dd.balancePence).toBeNull();
  });

  it('reports a rejected key as an auth error', async () => {
    await configure();
    globalThis.fetch = fakeOctopus({ accountStatus: 401 });
    const { result } = renderHook(() => useEnergyData({ period: 'month', anchor: '2026-10', now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error.code).toBe('auth');
  });

  it('shows no You pay figure when no bill is linked', async () => {
    await configure({ bill: false });
    globalThis.fetch = fakeOctopus();
    const { result } = renderHook(() => useEnergyData({ period: 'month', anchor: '2026-10', now: NOW }));
    await waitFor(() => expect(result.current.status).toBe('ready'), { timeout: 5000 });
    expect(result.current.dd.youPayPence).toBeNull();
  });
});
