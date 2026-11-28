/**
 * Insights view (insights design §5): rendered from a fixture with the data
 * hooks mocked, so these tests are about the screen, not the engine.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';

const insightsHook = vi.fn();
vi.mock('./useInsightsData.js', () => ({ useInsightsData: (...a) => insightsHook(...a) }));
vi.mock('./useEnergyData.js', () => ({
  useEnergyData: () => ({ status: 'ready', error: null, view: null, dd: null, updatedAt: null, refresh: () => {} }),
  clearEnergyCache: () => {},
}));

const { default: Energy } = await import('../Energy.jsx');
const { default: InsightsView } = await import('./InsightsView.jsx');

function fixture(over = {}) {
  return {
    range: { from: '2025-11-01', to: '2026-11-01' },
    monthSoFar: { month: '2026-11', days: 27, monthDays: 30, missingFuels: [], soFarPence: 18000, projectedPence: 20000, lastYearPence: 22500, changePct: -11, gasVsWeatherPct: 8 },
    split: {
      totalPence: 200000,
      categories: [
        { id: 'heating', label: 'Heating', kWh: 9000, pence: 60000, share: 0.3 },
        { id: 'always-on', label: 'Always-on electricity', kWh: 1576, pence: 40000, share: 0.2 },
        { id: 'standing', label: 'Standing charges', kWh: null, pence: 30000, share: 0.15 },
      ],
    },
    alwaysOn: { watts: 180, baseSlotKWh: 0.09, kWhPerYear: 1576.8, pencePerYear: 39420 },
    car: {
      kWh: 1850, pence: 14000, carPencePerKWh: 7.4, housePencePerKWh: 24.12,
      months: [{ month: '2025-11', kWh: 150, pence: 1100 }],
    },
    unusual: [
      { day: '2026-11-03', fuel: 'electricity', basis: 'weekday', weekday: 1, kWh: 24.4, usualKWh: 14.4, extraKWh: 10, extraPence: 250 },
      { day: '2026-10-20', fuel: 'gas', basis: 'weather', tempC: -1.2, kWh: 60, usualKWh: 35, extraKWh: 25, extraPence: 150 },
    ],
    unusualWindow: { from: '2026-08-30', to: '2026-11-28' },
    hasElectricity: true,
    hasGas: true,
    gasSplit: true,
    gasFitReason: null,
    caveats: { approximate: false, unpriced: false, unsupported: false },
    coverage: { days: 365, withReadings: 365 },
    ...over,
  };
}

const state = (over = {}) => ({ status: 'ready', error: null, insights: fixture(), weather: 'ok', updatedAt: null, refresh: vi.fn(), ...over });

beforeEach(() => insightsHook.mockReset());
afterEach(cleanup);

const text = (name) => screen.getByRole('region', { name }).textContent;

describe('InsightsView', () => {
  it('shows this month, the money split, always-on, the car and unusual days', () => {
    insightsHook.mockReturnValue(state());
    render(<InsightsView />);
    expect(text('This month')).toContain('November so far (27 days): £180, on track for £200. Last November: £225 — 11% less this year.');
    expect(text('This month')).toContain('Gas is 8% above what this month’s weather would predict.');
    const split = text('Where the money went');
    expect(split).toContain('Nov 2025 – Oct 2026');
    expect(split).toContain('Heating£600 30%');
    expect(split).toContain('1,576 kWh');
    expect(text('Always on')).toContain('usually stays above about 180 W, even at night');
    expect(text('Always on')).toContain('1,577 kWh — £394 — a year');
    expect(text('Always on')).toContain('Every 10 W less saves about £22 a year.');
    expect(text('Car charging')).toContain('1,850 kWh over the last 12 months, costing £140 — an average of 7.4p/kWh, against 24.1p/kWh');
    const days = text('Unusual days');
    expect(days).toContain('Tue 3 Nov · Electricity: 24 kWh, 10 kWh over a usual Tuesday (£2.50)');
    expect(days).toContain('Tue 20 Oct · Gas: 60 kWh, 25 kWh more than −1.2 °C outside explains (£1.50)');
  });

  it('shows the car by month on request', () => {
    insightsHook.mockReturnValue(state());
    render(<InsightsView />);
    fireEvent.click(screen.getByRole('button', { name: 'Show by month' }));
    const row = within(screen.getByRole('table')).getAllByRole('row')[1];
    expect(row.textContent).toContain('Nov 2025');
    expect(row.textContent).toContain('£11.00');
  });

  it('says when it is too early in the month, there is no car, and nothing unusual', () => {
    insightsHook.mockReturnValue(state({
      insights: fixture({
        monthSoFar: { month: '2026-11', days: 1, missingFuels: [] },
        car: { kWh: 0, pence: 0, carPencePerKWh: null, housePencePerKWh: 24, months: [] },
        unusual: [],
      }),
    }));
    render(<InsightsView />);
    expect(text('This month')).toContain('Too early in November to say');
    expect(text('Car charging')).toContain('No car charging spotted');
    expect(text('Unusual days')).toContain('Nothing unusual in the last 90 days.');
  });

  it('explains what is missing without a location', () => {
    insightsHook.mockReturnValue(state({
      weather: 'no-location',
      insights: fixture({
        gasSplit: false,
        split: { totalPence: 100000, categories: [{ id: 'gas', label: 'Gas (heating, hot water and cooking)', kWh: 12000, pence: 100000, share: 1 }] },
      }),
    }));
    render(<InsightsView />);
    expect(text('Where the money went')).toContain('Add your location in the Heating view to split gas into heating and hot water.');
    expect(text('Unusual days')).toContain('Add your location in the Heating view to spot unusual gas days.');
    expect(screen.queryByText('Weather data: Open-Meteo')).toBeNull();
  });

  it('explains a left-out fuel, gaps, tariff caveats and why gas is not split', () => {
    insightsHook.mockReturnValue(state({
      insights: fixture({
        monthSoFar: { ...fixture().monthSoFar, missingFuels: ['gas'], gasVsWeatherPct: null },
        gasSplit: false,
        gasFitReason: 'no-pattern',
        caveats: { approximate: true, unpriced: true, unsupported: false },
        coverage: { days: 365, withReadings: 340 },
      }),
    }));
    render(<InsightsView />);
    expect(text('This month')).toContain('Gas is left out: no complete day of readings this month yet.');
    const split = text('Where the money went');
    expect(split).toContain('Counts the 340 of 365 days with readings.');
    expect(split).toContain("Your gas use doesn't follow the temperature, so we can't split gas into heating and hot water.");
    expect(split).toContain('Intelligent Octopus Go');
    expect(split).toContain('Some usage has no published price yet');
    expect(text('Car charging')).toContain('billed cheaper than shown');
    expect(text('Unusual days')).not.toContain('Gas is compared');
  });

  it('says nothing about gas without a gas meter, and waits for any complete day', () => {
    insightsHook.mockReturnValue(state({
      weather: 'no-location',
      insights: fixture({ hasGas: false, gasSplit: false, monthSoFar: { month: '2026-11', days: 0, missingFuels: ['electricity'] } }),
    }));
    render(<InsightsView />);
    expect(text('Unusual days')).not.toContain('Add your location');
    expect(text('This month')).toContain('No complete day of readings in November yet.');
  });

  it('shows an Octopus error with Retry', () => {
    const refresh = vi.fn();
    insightsHook.mockReturnValue(state({ status: 'error', insights: null, error: Object.assign(new Error('x'), { code: 'network' }), refresh }));
    render(<InsightsView />);
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refresh).toHaveBeenCalled();
  });

  it('is reached from the Energy tab switch', () => {
    insightsHook.mockReturnValue(state());
    render(<Energy now={new Date('2026-11-28T10:00:00Z')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Insights' }));
    expect(screen.getByRole('region', { name: 'Where the money went' })).toBeTruthy();
  });
});
