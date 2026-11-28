/**
 * Heating view (heating design §5): rendered from a fixture analysis with the
 * data hooks mocked, so these tests are about the screen, not the engine.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { OpenMeteoError } from '../../api/openMeteo.js';

const heating = vi.fn();
vi.mock('./useHeatingData.js', () => ({ useHeatingData: (...a) => heating(...a) }));
vi.mock('./useEnergyData.js', () => ({
  useEnergyData: () => ({ status: 'ready', error: null, view: null, dd: null, updatedAt: null, refresh: () => {} }),
  clearEnergyCache: () => {},
}));

const { default: Energy } = await import('../Energy.jsx');
const { default: HeatingView } = await import('./HeatingView.jsx');

const fit = { baseKWhPerDay: 8.04, kWhPerDegreeDay: 2.41, balanceC: 15.5, r2: 0.93, n: 360 };
const year = (from, to, over = {}) => ({
  range: { from, to }, days: 360, coldDays: 150, points: [{ day: `${from}`, tempC: 3, kWh: 39 }],
  fit, gasKWh: 12000, baseShare: 0.24, typicalHdd: 2100, typicalKWh: 11200, ...over,
});

function analysis(over = {}) {
  return {
    current: year('2025-11-01', '2026-11-01'),
    previous: year('2024-11-01', '2025-11-01', { typicalKWh: 11900, fit: { ...fit, kWhPerDegreeDay: 2.62, baseKWhPerDay: 7.5 } }),
    changePct: -6,
    slopeChangePct: -8,
    colderPct: -8,
    heatLossWPerK: 85.4,
    heatPump: { peakKw: 6.24, heatKWh: 9520, electricityKWh: 3173 },
    line: [{ tempC: -2, kWh: 50 }, { tempC: 15.5, kWh: 8 }, { tempC: 20, kWh: 8 }],
    months: [{ month: '2025-11', meanTempC: 7.2, kWh: 950, days: 30 }],
    ...over,
  };
}

const state = (over = {}) => ({
  status: 'ready', error: null, analysis: analysis(), coverage: { days: 360, coldDays: 150 },
  updatedAt: null, plan: { latitude: 52.5, longitude: -1.9 }, saveLocation: vi.fn(), refresh: vi.fn(), ...over,
});

beforeEach(() => heating.mockReset());
afterEach(cleanup);

describe('HeatingView', () => {
  it('shows the signature, the weather-adjusted comparison and the heat-pump size', () => {
    heating.mockReturnValue(state());
    render(<HeatingView />);
    const sig = screen.getByRole('region', { name: 'Your heating' }).textContent;
    expect(sig).toContain('comes on below about 15.5 °C');
    expect(sig).toContain('2.4 kWh of gas for each degree colder');
    expect(sig).toContain('about 8 kWh a day (24% of your gas); heating the other 76%');
    expect(sig).toContain('about 85 W per °C');
    expect(sig).toContain('assuming an 85%-efficient boiler');
    expect(sig).toContain('explains 93%');
    const yoy = screen.getByRole('region', { name: 'Year on year' }).textContent;
    expect(yoy).toContain('would use 11,200 kWh of gas — 6% less than the year before (11,900 kWh, Nov 2024 – Oct 2025).');
    expect(yoy).toContain('Gas for each degree colder: 2.4 kWh a day, against 2.6 the year before — 8% less: the house is losing less heat');
    expect(yoy).toContain('Hot water and cooking: 8 kWh a day, against 7.5 the year before.');
    expect(yoy).toContain('8% milder than the 10-year average');
    const hp = screen.getByRole('region', { name: 'Heat pump' }).textContent;
    expect(hp).toContain('About 6.2 kW');
    expect(hp).toContain("to keep the house at 21 °C when it's −3 °C outside");
    expect(hp).toContain('9,520 kWh of heat, including hot water and cooking');
    expect(hp).toContain('3,173 kWh of electricity');
    expect(screen.getByText(/can't be measured from a gas meter/)).toBeTruthy();
  });

  it('asks for another year when there is no previous one, and handles a year with no change', () => {
    heating.mockReturnValue(state({ analysis: analysis({ previous: null, changePct: null, slopeChangePct: null }) }));
    render(<HeatingView />);
    expect(screen.getByText('Needs another year of complete readings to compare years.')).toBeTruthy();
    cleanup();
    heating.mockReturnValue(state({ analysis: analysis({ changePct: 3, slopeChangePct: -2, colderPct: 1 }) }));
    render(<HeatingView />);
    const yoy = screen.getByRole('region', { name: 'Year on year' }).textContent;
    expect(yoy).toContain('about the same as the year before (11,900 kWh');
    expect(yoy).toContain('— about the same: no sign of the house or boiler changing.');
    expect(yoy).toContain('about as cold as the 10-year average');
  });

  it('shows the monthly table instead of the chart', () => {
    heating.mockReturnValue(state());
    render(<HeatingView />);
    fireEvent.click(screen.getByRole('button', { name: 'View as table' }));
    const row = within(screen.getByRole('table')).getAllByRole('row')[1];
    expect(row.textContent).toContain('Nov 2025');
    expect(row.textContent).toContain('7.2 °C');
    expect(row.textContent).toContain('950 kWh');
  });

  it('asks for a location and validates it before saving', () => {
    const saveLocation = vi.fn(() => Promise.resolve());
    heating.mockReturnValue(state({ status: 'needs-location', analysis: null, saveLocation }));
    render(<HeatingView />);
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '152' } });
    fireEvent.change(screen.getByLabelText('Longitude'), { target: { value: '-1.9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toContain('Enter a latitude');
    expect(saveLocation).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '52.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(saveLocation).toHaveBeenCalledWith({ latitude: 52.5, longitude: -1.9 });
  });

  it('explains a temperature failure and retries', () => {
    const refresh = vi.fn();
    heating.mockReturnValue(state({ status: 'error', analysis: null, error: new OpenMeteoError('http', 'HTTP 500', 'temperature'), refresh }));
    render(<HeatingView />);
    expect(screen.getByRole('alert').textContent).toBe("Couldn't fetch temperature data");
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refresh).toHaveBeenCalled();
  });

  it('explains missing gas and too little data', () => {
    heating.mockReturnValue(state({ status: 'no-gas', analysis: null }));
    render(<HeatingView />);
    expect(screen.getByText('Your Octopus account has no gas meter.')).toBeTruthy();
    cleanup();
    heating.mockReturnValue(state({ status: 'insufficient', analysis: null, coverage: { days: 120, coldDays: 10, warmDays: 40, reason: 'coverage' } }));
    render(<HeatingView />);
    expect(screen.getByText(/Needs at least 180 days .* 30 at 15 °C or above \(have 120: 10 cold, 40 warm\)/)).toBeTruthy();
    cleanup();
    heating.mockReturnValue(state({ status: 'insufficient', analysis: null, coverage: { days: 365, coldDays: 120, warmDays: 90, reason: 'no-pattern' } }));
    render(<HeatingView />);
    expect(screen.getByText(/doesn't rise when it gets colder/)).toBeTruthy();
  });

  it('is reached from the Energy tab switch', () => {
    heating.mockReturnValue(state());
    render(<Energy now={new Date('2026-11-28T10:00:00Z')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Heating' }));
    expect(screen.getByRole('region', { name: 'Your heating' })).toBeTruthy();
  });
});
