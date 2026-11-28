/**
 * Solar view (solar design §8): rendered from a fixture SolarModel with the
 * data hooks mocked, so these tests are about the screen, not the engine.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';

const solar = vi.fn();
vi.mock('./useSolarData.js', () => ({ useSolarData: (...a) => solar(...a) }));
vi.mock('./useEnergyData.js', () => ({
  useEnergyData: () => ({ status: 'ready', error: null, view: null, dd: null, updatedAt: null, refresh: () => {} }),
  clearEnergyCache: () => {},
}));

const { default: Energy } = await import('../Energy.jsx');
const { default: SolarView } = await import('./SolarView.jsx');

const NOW = new Date('2026-11-28T10:00:00Z');

const months = [
  { month: '2025-11', importKWh: 410.4, exportKWh: 20.2, solarKWh: 90.6, selfUseKWh: 70.1, costPence: 9012 },
  { month: '2025-12', importKWh: 450, exportKWh: 5, solarKWh: 50, selfUseKWh: 45, costPence: 10000 },
];

const result = (over = {}) => ({
  costPence: 120000,
  importKWh: 3000,
  exportKWh: 1500,
  clippedKWh: 10,
  solarKWh: 3720,
  solarToHouseKWh: 1200,
  solarToBatteryKWh: 900,
  solarToCarKWh: 100,
  importPence: 90000,
  exportPence: 18000,
  standingPence: 18000,
  yieldKWhPerKwp: 930,
  selfSufficiency: 0.45,
  months,
  ...over,
});

const cell = (over = {}) => ({
  eligible: true,
  isReference: false,
  costPence: 1150000,
  replacementPence: 450000,
  annualSavingPence: 60000,
  paybackYears: 12,
  npvPence: 100000,
  result: result(),
  ...over,
});

const INELIGIBLE = {
  eligible: false, isReference: false, costPence: null, replacementPence: null,
  annualSavingPence: null, paybackYears: null, npvPence: null, result: null,
};

const rows = (fill) => [0, 2, 4].map((kwp) => [0, 5, 10, 15].map((b) => fill(kwp, b)));

function model(over = {}) {
  return {
    freeSwitch: { tariffId: 'iog', costPence: 150000, todayCostPence: 190000, savingVsTodayPence: 40000 },
    panelSizes: [0, 2, 4],
    batterySizes: [0, 5, 10, 15],
    grid: {
      flexible: rows((k, b) => (k === 0 && b === 0
        ? cell({ costPence: 0, replacementPence: 0, annualSavingPence: -40000, paybackYears: null, npvPence: -600000 })
        : cell())),
      go: 'unavailable',
      iog: rows((k, b) => {
        if (k === 0 && b === 0) return cell({ isReference: true, costPence: 0, replacementPence: 0, annualSavingPence: 0, paybackYears: null, npvPence: 0 });
        if (k === 4 && b === 10) return cell({ annualSavingPence: 70000, paybackYears: 11, npvPence: 190000 });
        if (k === 2 && b === 0) return cell({ annualSavingPence: 30000, paybackYears: null, npvPence: -80000 });
        return cell();
      }),
      flux: rows((k, b) => (k === 0 || b === 0 ? INELIGIBLE : cell({ result: result({ selfSufficiency: -0.2 }) }))),
    },
    quotes: [{
      label: 'Acme Solar', kwp: 4.3, batteryKwh: 9.5, pricePence: 1200000,
      cells: {
        flexible: cell(),
        go: 'unavailable',
        iog: cell({ costPence: 1200000, annualSavingPence: 65000, paybackYears: 13, npvPence: 50000 }),
        flux: cell(),
      },
    }],
    best: { tariffId: 'iog', kwp: 4, batteryKwh: 10, source: 'grid' },
    carKWhPerYear: 2900.4,
    carShare: 0.41,
    yieldKWhPerKwp: 930.2,
    ...over,
  };
}

const PLAN = {
  latitude: 51.5, longitude: -0.12, facing: 'S', pitchDeg: 35, maxKwp: 4.5,
  carHomeDays: [0, 2, 4, 5, 6], savingsRatePct: 4, quotes: [
    { label: 'Acme Solar', kwp: 4.3, batteryKwh: 9.5, pricePence: 1200000 },
  ],
};

let savePlan;
let refresh;
function hook(over = {}) {
  solar.mockReturnValue({
    status: 'ready',
    error: null,
    model: model(),
    monthsWithReadings: 12,
    range: { from: '2025-11-01', to: '2026-11-01' },
    weather: { typical: true, sunnierPct: 17, actualYieldKWhPerKwp: 1090 },
    plan: PLAN,
    savePlan,
    refresh,
    ...over,
  });
}

const text = (s) => s.replace(/\s+/g, ' ').trim();
const BEST_LABEL = '4 kW, 10 kWh battery on Intelligent Go: pays back in 11 years, +£1,900 vs savings over 25 years, adds £700 a year';

beforeEach(() => {
  savePlan = vi.fn().mockResolvedValue(undefined);
  refresh = vi.fn();
  solar.mockReset();
  hook();
});
afterEach(cleanup);

describe('Energy tab — Usage | Solar switch', () => {
  it('shows the Solar view and hides the period navigation', () => {
    render(<Energy onNavigate={() => {}} now={NOW} />);
    expect(screen.getByRole('button', { name: 'Previous period' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Usage' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Solar' }));
    expect(screen.queryByRole('button', { name: 'Previous period' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Month' })).toBeNull();
    expect(screen.getByText(/^Free first:/)).toBeTruthy();
    expect(solar).toHaveBeenCalledWith({ now: NOW });
    fireEvent.click(screen.getByRole('button', { name: 'Usage' }));
    expect(screen.getByRole('button', { name: 'Previous period' })).toBeTruthy();
    expect(screen.queryByText(/^Free first:/)).toBeNull();
  });

  it('shows the Updated time and a refresh button on Solar that refreshes the Solar data', () => {
    hook({ updatedAt: new Date(2026, 10, 28, 9, 41) });
    render(<Energy onNavigate={() => {}} now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: 'Solar' }));
    const button = screen.getByRole('button', { name: 'Refresh' });
    expect(button.closest('header')).toBeTruthy();
    expect(text(button.parentElement.textContent)).toBe('Updated 09:41↻');
    fireEvent.click(button);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe('Solar view', () => {
  it('leads with the free switch, the best option and the basis of the numbers', () => {
    render(<SolarView now={NOW} />);
    expect(text(screen.getByText(/^Free first:/).textContent)).toBe(
      'Free first: switching to Intelligent Go saves £400/yr with nothing to buy. Savings below are on top of that.',
    );
    expect(text(screen.getByText(/^Best:/).textContent)).toBe(
      'Best: 4 kW + 10 kWh on Intelligent Go — adds £700/yr, pays back in 11 yrs, +£1,900 vs savings over 25 yrs',
    );
    expect(text(screen.getByText(/^Based on/).textContent)).toBe(
      'Based on Nov 2025 – Oct 2026 · car charging 2,900 kWh/yr (41%) · modelled yield 930 kWh per kW in a typical year (this year was 17% sunnier than the 10-year average)',
    );
    expect(screen.getByText('Weather data: Open-Meteo')).toBeTruthy();
  });

  it.each([
    [{ typical: true, sunnierPct: -6, actualYieldKWhPerKwp: 870 }, 'modelled yield 930 kWh per kW in a typical year (this year was 6% duller than the 10-year average)'],
    [{ typical: true, sunnierPct: 1, actualYieldKWhPerKwp: 940 }, 'modelled yield 930 kWh per kW in a typical year (this year was about average)'],
    [{ typical: true, sunnierPct: null, actualYieldKWhPerKwp: 930 }, 'modelled yield 930 kWh per kW in a typical year'],
    [{ typical: false, sunnierPct: null, actualYieldKWhPerKwp: 930 }, "modelled yield 930 kWh per kW from this year's weather (couldn't fetch the 10-year average)"],
  ])('describes the weather basis: %o', (weather, ending) => {
    hook({ weather });
    render(<SolarView now={NOW} />);
    expect(text(screen.getByText(/^Based on/).textContent).endsWith(ending)).toBe(true);
  });

  it('says so when there is no free saving, and omits the best line when there is no best', () => {
    hook({ model: model({ freeSwitch: { tariffId: 'flexible', costPence: 1, todayCostPence: 1, savingVsTodayPence: 0 }, best: null }) });
    render(<SolarView now={NOW} />);
    expect(screen.getByText("You're already on the cheapest tariff without buying anything.")).toBeTruthy();
    expect(screen.queryByText(/^Free first:/)).toBeNull();
    expect(screen.queryByText(/^Best:/)).toBeNull();
  });

  it('does not claim the cheapest tariff when the current tariff could not be priced', () => {
    hook({ model: model({ freeSwitch: { tariffId: 'iog', costPence: 150000, todayCostPence: null, savingVsTodayPence: null } }) });
    render(<SolarView now={NOW} />);
    expect(screen.queryByText(/already on the cheapest tariff/)).toBeNull();
    expect(screen.queryByText(/^Free first:/)).toBeNull();
    expect(text(screen.getByText(/^Savings below are measured against/).textContent)).toBe(
      "Savings below are measured against Intelligent Go with nothing bought (we couldn't price your current tariff).",
    );
  });

  it('says when nothing beats keeping the money in savings', () => {
    hook({ model: model({ best: { tariffId: 'iog', kwp: 2, batteryKwh: 0, source: 'grid' } }) });
    render(<SolarView now={NOW} />);
    expect(screen.queryByText(/^Best:/)).toBeNull();
    expect(text(screen.getByText(/^None of these/).textContent)).toBe(
      "None of these beat keeping the money in savings. Closest: 2 kW + 0 kWh on Intelligent Go — adds £300/yr, doesn't pay back within 25 yrs, −£800 vs savings over 25 yrs",
    );
  });

  it('says a scenario costs more a year rather than adding a negative saving', () => {
    const m = model({ best: { tariffId: 'iog', kwp: 2, batteryKwh: 0, source: 'grid' } });
    m.grid.iog[1][0] = cell({ annualSavingPence: -5000, paybackYears: null, npvPence: -900000 });
    hook({ model: m });
    render(<SolarView now={NOW} />);
    expect(text(screen.getByText(/^None of these/).textContent)).toBe(
      "None of these beat keeping the money in savings. Closest: 2 kW + 0 kWh on Intelligent Go — costs £50/yr more, doesn't pay back within 25 yrs, −£9,000 vs savings over 25 yrs",
    );
  });

  it('opens on the best tariff and stars the best cell', () => {
    render(<SolarView now={NOW} />);
    const tab = screen.getByRole('button', { name: /^Intelligent Go/ });
    expect(tab.getAttribute('aria-pressed')).toBe('true');
    expect(tab.textContent).toMatch(/★/);
    const best = screen.getByRole('button', { name: BEST_LABEL });
    expect(best.textContent).toMatch(/★/);
    expect(text(best.textContent)).toMatch(/11 yrs\s*\+£1,900 vs savings/);
    const grid = screen.getByRole('table', { name: /Intelligent Go/ });
    expect(within(grid).getAllByText(/★/)).toHaveLength(1);
    expect(within(grid).getByRole('columnheader', { name: '10 kWh' })).toBeTruthy();
    expect(within(grid).getByRole('rowheader', { name: '4 kW' })).toBeTruthy();
  });

  it('formats a cell that never pays back and the reference cell', () => {
    render(<SolarView now={NOW} />);
    const never = screen.getByRole('button', {
      name: '2 kW, no battery on Intelligent Go: doesn\'t pay back within 25 years, −£800 vs savings over 25 years, adds £300 a year',
    });
    expect(text(never.textContent)).toBe('Over 25 yrs −£800 vs savings');
    expect(screen.getByText('free switch (reference)')).toBeTruthy();
  });

  it('lists a quote by its label, and stars it when it is the best', () => {
    hook({ model: model({ best: { tariffId: 'iog', kwp: 4.3, batteryKwh: 9.5, source: 'quote', label: 'Acme Solar', index: 0 } }) });
    render(<SolarView now={NOW} />);
    const quotes = screen.getByRole('table', { name: /Your quotes/ });
    expect(within(quotes).getByRole('rowheader', { name: /Acme Solar/ })).toBeTruthy();
    const q = within(quotes).getByRole('button', { name: /^Acme Solar \(4\.3 kW, 9\.5 kWh battery\) on Intelligent Go/ });
    expect(q.textContent).toMatch(/★/);
    expect(within(screen.getByRole('table', { name: /Payback/ })).queryByText(/★/)).toBeNull();
    expect(text(screen.getByText(/^Best:/).textContent)).toBe(
      'Best: Acme Solar (4.3 kW + 9.5 kWh) on Intelligent Go — adds £650/yr, pays back in 13 yrs, +£500 vs savings over 25 yrs',
    );
  });

  it('stars the second of two identical unlabelled quotes when it is the best, and names it in the headline', () => {
    const q = (iog) => ({
      label: '', kwp: 4.3, batteryKwh: 9.5, pricePence: 1200000,
      cells: { flexible: cell(), go: 'unavailable', iog, flux: cell() },
    });
    hook({
      model: model({
        quotes: [
          q(cell({ annualSavingPence: 60000, paybackYears: 14, npvPence: 20000 })),
          q(cell({ annualSavingPence: 65000, paybackYears: 13, npvPence: 50000 })),
        ],
        best: { tariffId: 'iog', kwp: 4.3, batteryKwh: 9.5, source: 'quote', label: '', index: 1 },
      }),
    });
    render(<SolarView now={NOW} />);
    const quotes = screen.getByRole('table', { name: /Your quotes/ });
    expect(within(quotes).getByRole('button', { name: /^Quote 1 / }).textContent).not.toMatch(/★/);
    expect(within(quotes).getByRole('button', { name: /^Quote 2 / }).textContent).toMatch(/★/);
    expect(text(screen.getByText(/^Best:/).textContent)).toBe(
      'Best: Quote 2 (4.3 kW + 9.5 kWh) on Intelligent Go — adds £650/yr, pays back in 13 yrs, +£500 vs savings over 25 yrs',
    );
  });

  it('opens a detail panel with the annual figures and a monthly table', () => {
    render(<SolarView now={NOW} />);
    expect(screen.queryByRole('region', { name: /on Intelligent Go/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: BEST_LABEL }));
    const detail = screen.getByRole('region', { name: '4 kW + 10 kWh battery on Intelligent Go' });
    expect(detail.textContent).toMatch(/£11,500/);
    expect(detail.textContent).toMatch(/typical price/);
    expect(detail.textContent).toMatch(/Self-sufficiency45%/);
    expect(detail.textContent).toMatch(/Exported1,500 kWh/);
    const table = within(detail).getByRole('table', { name: /Month by month/ });
    expect(within(table).getByRole('rowheader', { name: 'Nov 2025' })).toBeTruthy();
    expect(within(table).getByText('410')).toBeTruthy();
    expect(within(table).getByText('£90.12')).toBeTruthy();
    expect(text(detail.textContent)).toMatch(
      /Energy prices held at today's rates\. Savings rate 4% a year, as entered\. Typical prices are UK guide prices from late 2026 — replace them with quotes\./,
    );
  });

  it('shows a quote\'s source in its detail panel', () => {
    render(<SolarView now={NOW} />);
    const quotes = screen.getByRole('table', { name: /Your quotes/ });
    fireEvent.click(within(quotes).getByRole('button', { name: /^Acme Solar/ }));
    const detail = screen.getByRole('region', { name: /Acme Solar/ });
    expect(detail.textContent).toMatch(/your quote: Acme Solar/);
    expect(detail.textContent).toMatch(/£12,000/);
  });

  it('labels Flux exports as solar + battery and floors self-sufficiency at 0%', () => {
    render(<SolarView now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: /^Flux/ }));
    fireEvent.click(screen.getByRole('button', { name: /^4 kW, 10 kWh battery on Flux/ }));
    const detail = screen.getByRole('region', { name: '4 kW + 10 kWh battery on Flux' });
    expect(detail.textContent).toMatch(/Exported \(solar \+ battery\)1,500 kWh/);
    expect(detail.textContent).toMatch(/Self-sufficiency0%/);
  });

  it('marks Flux cells without panels and a battery as not eligible', () => {
    render(<SolarView now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: /^Flux/ }));
    const grid = screen.getByRole('table', { name: /Flux/ });
    const row = within(grid).getByRole('rowheader', { name: 'No panels' }).closest('tr');
    const first = within(row).getAllByRole('cell')[0];
    expect(first.textContent).toBe('—');
    expect(first.querySelector('[title="Flux needs panels and a battery"]')).toBeTruthy();
  });

  it('disables a tariff whose prices are unavailable', () => {
    render(<SolarView now={NOW} />);
    const go = screen.getByRole('button', { name: /^Go/ });
    expect(go.disabled).toBe(true);
    expect(go.textContent).toMatch(/Prices unavailable/);
  });

  it('says how many months of readings it has when there are too few', () => {
    hook({ status: 'insufficient', model: null, monthsWithReadings: 7 });
    render(<SolarView now={NOW} />);
    expect(screen.getByText('Needs 12 months of electricity readings (have 7)')).toBeTruthy();
  });

  it('shows the loading copy', () => {
    hook({ status: 'loading', model: null });
    render(<SolarView now={NOW} />);
    expect(screen.getByRole('status').textContent).toBe('Loading readings, weather and prices…');
  });

  it('explains a sunlight-data failure and retries', async () => {
    const { OpenMeteoError } = await import('../../api/openMeteo.js');
    hook({ status: 'error', model: null, error: new OpenMeteoError('network') });
    render(<SolarView now={NOW} />);
    expect(screen.getByRole('alert').textContent).toBe("Couldn't fetch sunlight data");
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refresh).toHaveBeenCalled();
  });

  it('shows a prices error in its own words', () => {
    const error = Object.assign(new Error("Couldn't fetch Octopus tariff prices"), { code: 'prices' });
    hook({ status: 'error', model: null, error });
    render(<SolarView now={NOW} />);
    expect(screen.getByRole('alert').textContent).toBe("Couldn't fetch Octopus tariff prices");
  });
});

describe('Solar plan form', () => {
  it('opens with a prompt until the roof is entered, and saves on Save', () => {
    hook({ status: 'needs-plan', model: null, plan: null });
    render(<SolarView now={NOW} />);
    expect(screen.getByText('Enter your roof to see what solar would save.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '51.5' } });
    fireEvent.change(screen.getByLabelText('Longitude'), { target: { value: '-0.12' } });
    fireEvent.change(screen.getByLabelText(/Most panels/), { target: { value: '4.5' } });
    fireEvent.change(screen.getByLabelText('Roof faces'), { target: { value: 'SW' } });
    fireEvent.click(screen.getByLabelText('Tue'));
    expect(savePlan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(savePlan).toHaveBeenCalledTimes(1);
    expect(savePlan.mock.calls[0][0]).toEqual({
      latitude: 51.5, longitude: -0.12, facing: 'SW', pitchDeg: 35, maxKwp: 4.5,
      carHomeDays: [0, 1, 2, 4, 5, 6], savingsRatePct: 4, quotes: [],
    });
  });

  it('collapses to a one-line summary once the roof is entered', () => {
    render(<SolarView now={NOW} />);
    const toggle = screen.getByRole('button', { name: /Your roof & costs/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('4.5 kW max · south · 35° · car home 5 days')).toBeTruthy();
    expect(screen.queryByLabelText('Latitude')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByLabelText('Latitude').value).toBe('51.5');
  });

  it('saves a quote entered in pounds as pence', () => {
    render(<SolarView now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: /Your roof & costs/ }));
    expect(screen.getByText(/Acme Solar/, { selector: 'li *, li' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Quote name'), { target: { value: 'Sunny Ltd' } });
    fireEvent.change(screen.getByLabelText('Panels (kW)'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Battery (kWh)'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Price'), { target: { value: '8,500.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add quote' }));
    expect(savePlan).toHaveBeenCalledTimes(1);
    expect(savePlan.mock.calls[0][0].quotes).toEqual([
      PLAN.quotes[0],
      { label: 'Sunny Ltd', kwp: 5, batteryKwh: 10, pricePence: 850050 },
    ]);
  });

  it('rejects a quote size that is not a number instead of saving it as 0', () => {
    render(<SolarView now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: /Your roof & costs/ }));
    fireEvent.change(screen.getByLabelText('Price'), { target: { value: '8,500' } });
    fireEvent.change(screen.getByLabelText('Battery (kWh)'), { target: { value: '10' } });
    for (const typo of ['4.3kW', '4,3', '-1']) {
      fireEvent.change(screen.getByLabelText('Panels (kW)'), { target: { value: typo } });
      fireEvent.click(screen.getByRole('button', { name: 'Add quote' }));
      expect(screen.getByRole('alert').textContent).toBe('Enter panel size in kW, e.g. 4.3');
    }
    fireEvent.change(screen.getByLabelText('Panels (kW)'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Battery (kWh)'), { target: { value: '9.5kWh' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add quote' }));
    expect(screen.getByRole('alert').textContent).toBe('Enter battery size in kWh, e.g. 9.5');
    expect(savePlan).not.toHaveBeenCalled();
  });

  it('treats a blank quote size as none', () => {
    render(<SolarView now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: /Your roof & costs/ }));
    fireEvent.change(screen.getByLabelText('Panels (kW)'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Price'), { target: { value: '6,000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add quote' }));
    expect(savePlan.mock.calls[0][0].quotes[1]).toEqual({ label: '', kwp: 4, batteryKwh: 0, pricePence: 600000 });
  });

  it('removes a quote', () => {
    render(<SolarView now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: /Your roof & costs/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Acme Solar' }));
    expect(savePlan.mock.calls[0][0].quotes).toEqual([]);
  });
});
