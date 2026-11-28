import { describe, it, expect } from 'vitest';
import { addDays } from './energy.js';
import { buildTariff, iogPriceProfile } from './solar-tariffs.js';
import {
  TYPICAL_PRICES_PENCE, BATTERY_SIZES, panelSizes, typicalCostPence, replacementPence, financials, runSolarModel,
} from './solar-finance.js';

describe('panelSizes', () => {
  it('spaces five sizes from 2 to maxKwp, rounded half up to 0.5', () => {
    expect(panelSizes(6)).toEqual([0, 2, 3, 4, 5, 6]);
    expect(panelSizes(4.5)).toEqual([0, 2, 2.5, 3.5, 4, 4.5]); // 2, 2.625, 3.25, 3.875, 4.5 -> 2.5, 3.5, 4, 4.5
    expect(panelSizes(10)).toEqual([0, 2, 4, 6, 8, 10]);
  });
  it('never rounds above the roof', () => {
    expect(panelSizes(4.3)).toEqual([0, 2, 2.5, 3, 3.5, 4]); // 2, 2.575, 3.15, 3.725, 4.3 -> 2, 2.5, 3, 3.5, 4.5 capped at 4
    expect(panelSizes(4.8)).toEqual([0, 2, 2.5, 3.5, 4, 4.5]); // 2, 2.7, 3.4, 4.1, 4.8 -> 2, 2.5, 3.5, 4, 5 capped at 4.5
    expect(panelSizes(2.4)).toEqual([0, 2]); // 2, 2.1, 2.2, 2.3, 2.4 -> 2, 2, 2, 2.5, 2.5 capped at 2
    expect(panelSizes(5.9)).toEqual([0, 2, 3, 4, 5, 5.5]); // 2, 2.975, 3.95, 4.925, 5.9 -> 2, 3, 4, 5, 6 capped at 5.5
  });
  it('never exceeds a small roof', () => {
    expect(panelSizes(1.5)).toEqual([0, 1.5]);
    expect(panelSizes(1.9)).toEqual([0, 1.5]); // floored to 0.5
    expect(panelSizes(0.4)).toEqual([0]);
    expect(panelSizes(2)).toEqual([0, 2]);
  });
});

describe('prices', () => {
  it('exposes the constants', () => {
    expect(BATTERY_SIZES).toEqual([0, 5, 10, 15]);
    expect(TYPICAL_PRICES_PENCE).toBeTruthy();
  });
  it('typicalCostPence', () => {
    expect(typicalCostPence(4, 0)).toBe(700000); // 100000 + 4*150000 = 700000
    expect(typicalCostPence(4, 10)).toBe(1150000); // 700000 + 100000 + 10*35000
    expect(typicalCostPence(0, 10)).toBe(450000);
    expect(typicalCostPence(0, 0)).toBe(0);
  });
  it('replacementPence', () => {
    expect(replacementPence(4, 10)).toBe(450000); // 10*35000 + 100000
    expect(replacementPence(4, 0)).toBe(100000);
    expect(replacementPence(0, 0)).toBe(0);
  });
});

describe('financials', () => {
  const flat = { degradation: 0, savingsRatePct: 0 };
  it('payback and NPV without degradation or discounting', () => {
    // running = -700000 + 70000y - (y>=12 ? 100000 : 0): y=10 -> 0; y=12 -> 40000 stays >= 0.
    // NPV = -700000 + 25*70000 - 100000 = 950000
    expect(financials({ costPence: 700000, replacementPence: 100000, annualSavingPence: 70000, ...flat })).toEqual({
      paybackYears: 10, npvPence: 950000,
    });
  });
  it('payback waits out a replacement dip', () => {
    // y=9: 720000-700000 = +20000 but y=12: 960000-700000-400000 = -140000,
    // y=13: -60000, y=14: 1120000-1100000 = +20000 and stays up -> 14
    expect(financials({ costPence: 700000, replacementPence: 400000, annualSavingPence: 80000, ...flat }).paybackYears).toBe(14);
  });
  it('null when never ahead, or when there is no saving', () => {
    expect(financials({ costPence: 700000, replacementPence: 100000, annualSavingPence: 10000, ...flat }).paybackYears).toBeNull();
    expect(financials({ costPence: 700000, replacementPence: 0, annualSavingPence: 0, ...flat }).paybackYears).toBeNull();
    expect(financials({ costPence: 700000, replacementPence: 0, annualSavingPence: -5, ...flat }).paybackYears).toBeNull();
  });
  it('NPV discounts savings and replacement at the savings rate', () => {
    const r = 0.04;
    let expected = -700000 - 100000 / (1 + r) ** 12;
    for (let y = 1; y <= 25; y++) expected += 70000 / (1 + r) ** y;
    const f = financials({ costPence: 700000, replacementPence: 100000, annualSavingPence: 70000, savingsRatePct: 4, degradation: 0 });
    expect(f.npvPence).toBe(Math.round(expected));
  });
  it('degrades savings by (1 - d)^(y-1) by default', () => {
    // saving 100000, cost 100000: y1 +0, running after y1 = 0 -> payback 1 even with degradation
    expect(financials({ costPence: 100000, replacementPence: 0, annualSavingPence: 100000, savingsRatePct: 0 }).paybackYears).toBe(1);
    let expected = -100000;
    for (let y = 1; y <= 25; y++) expected += 100000 * 0.995 ** (y - 1);
    expect(financials({ costPence: 100000, replacementPence: 0, annualSavingPence: 100000, savingsRatePct: 0 }).npvPence).toBe(Math.round(expected));
  });
});

// ---- synthetic year -------------------------------------------------------
function buildYear() {
  const slots = [];
  const solar = [];
  let day = '2027-01-04'; // a Monday
  for (let d = 0; d < 365; d++) {
    const weekday = d % 7; // Mon = 0
    for (let k = 0; k < 48; k++) {
      slots.push({
        start: `${day}T${String(Math.floor(k / 2)).padStart(2, '0')}:${k % 2 ? '30' : '00'}:00Z`,
        day, month: day.slice(0, 7), slotOfDay: k, weekday, weekKey: addDays(day, -weekday),
        house: 0.3, car: weekday === 6 && k === 36 ? 7 : 0,
      });
      solar.push(k >= 12 && k < 36 ? 0.2 * Math.sin(((k - 12 + 0.5) / 24) * Math.PI) : 0);
    }
    day = addDays(day, 1);
  }
  return { slots, solar: Float64Array.from(solar) };
}

const flat48 = (v) => Array(48).fill(v);
const goImport = Array.from({ length: 48 }, (_, i) => (i >= 1 && i < 10 ? 9.4 : 34.53));
const fluxImport = Array.from({ length: 48 }, (_, i) => (i >= 4 && i < 10 ? 18 : i >= 32 && i < 38 ? 40 : 27));
const fluxExport = Array.from({ length: 48 }, (_, i) => (i >= 4 && i < 10 ? 8 : i >= 32 && i < 38 ? 35 : 15));
const mkTariffs = () => ({
  flexible: buildTariff({ id: 'flexible', label: 'Flexible', importPrices: flat48(25), exportPrices: flat48(15), standingPence: 50 }),
  go: buildTariff({ id: 'go', label: 'Go', importPrices: goImport, exportPrices: flat48(12), standingPence: 50 }),
  iog: buildTariff({ id: 'iog', label: 'IOG', importPrices: iogPriceProfile({ dayRate: 27, nightRate: 7 }), exportPrices: flat48(12), standingPence: 50 }),
  flux: buildTariff({ id: 'flux', label: 'Flux', importPrices: fluxImport, exportPrices: fluxExport, standingPence: 50 }),
});

describe('runSolarModel', () => {
  const { slots, solar } = buildYear();
  const base = { slots, solar, currentTariffId: 'flexible', maxKwp: 4, carHomeDays: [5, 6], savingsRatePct: 4 };
  const model = runSolarModel({ ...base, tariffs: mkTariffs(), quotes: [{ kwp: 4.3, batteryKwh: 9.5, pricePence: 1000000, label: 'Acme' }] });

  it('picks a no-hardware reference cheaper than flexible', () => {
    expect(['go', 'iog']).toContain(model.freeSwitch.tariffId);
    expect(model.freeSwitch.todayCostPence).toBeGreaterThan(model.freeSwitch.costPence);
    expect(model.freeSwitch.savingVsTodayPence).toBe(model.freeSwitch.todayCostPence - model.freeSwitch.costPence);
    expect(model.freeSwitch.savingVsTodayPence).toBeGreaterThan(0);
  });
  it('splits the car out', () => {
    expect(model.carKWhPerYear).toBeCloseTo(7 * 52, 6); // 52 Sundays in 2027-01-04..2028-01-03
    expect(model.carShare).toBeCloseTo((7 * 52) / (0.3 * 48 * 365 + 7 * 52), 9);
    expect(model.yieldKWhPerKwp).toBeCloseTo(solar.reduce((a, b) => a + b, 0), 6);
  });
  it('lays out the grid', () => {
    expect(model.panelSizes).toEqual([0, 2, 2.5, 3, 3.5, 4]);
    expect(model.batterySizes).toEqual([0, 5, 10, 15]);
    for (const id of ['flexible', 'go', 'iog', 'flux']) {
      expect(model.grid[id]).toHaveLength(model.panelSizes.length);
      expect(model.grid[id][0]).toHaveLength(4);
    }
  });
  it('savings are always free-switch cost minus the cell cost', () => {
    for (const id of ['flexible', 'go', 'iog']) {
      for (const row of model.grid[id]) {
        for (const c of row) expect(c.annualSavingPence).toBe(model.freeSwitch.costPence - c.result.costPence);
      }
    }
    for (const row of model.grid.flux) for (const c of row) if (c.eligible) expect(c.annualSavingPence).toBe(model.freeSwitch.costPence - c.result.costPence);
  });
  it('marks the reference and the 0/0 cells', () => {
    const ref = model.freeSwitch.tariffId;
    expect(model.grid[ref][0][0].isReference).toBe(true);
    expect(model.grid[ref][0][0].annualSavingPence).toBe(0);
    expect(model.grid[ref][0][0].costPence).toBe(0);
    expect(model.grid[ref][0][0].paybackYears).toBeNull();
    const refs = ['flexible', 'go', 'iog'].filter((id) => model.grid[id][0][0].isReference);
    expect(refs).toEqual([ref]);
  });
  it('Flux needs panels and a battery', () => {
    expect(model.grid.flux[0].every((c) => !c.eligible && c.result === null && c.costPence === null)).toBe(true);
    expect(model.grid.flux.every((row) => !row[0].eligible && row[0].result === null)).toBe(true);
    expect(model.grid.flux[2][2].eligible).toBe(true);
    expect(model.grid.flux[2][2].costPence).toBe(typicalCostPence(2.5, 10));
  });
  it('best is the highest-NPV eligible non-0/0 cell', () => {
    let max = -Infinity;
    for (const id of ['flexible', 'go', 'iog', 'flux']) {
      model.grid[id].forEach((row, pi) => row.forEach((c, bi) => {
        if (!c.eligible || (model.panelSizes[pi] === 0 && model.batterySizes[bi] === 0)) return;
        max = Math.max(max, c.npvPence);
      }));
    }
    for (const q of model.quotes) for (const c of Object.values(q.cells)) if (c !== 'unavailable' && c.eligible) max = Math.max(max, c.npvPence);
    expect(model.best).not.toBeNull();
    const b = model.best;
    const cell = b.source === 'grid'
      ? model.grid[b.tariffId][model.panelSizes.indexOf(b.kwp)][model.batterySizes.indexOf(b.batteryKwh)]
      : model.quotes[b.index].cells[b.tariffId];
    expect(cell.npvPence).toBe(max);
    expect(b.kwp === 0 && b.batteryKwh === 0).toBe(false);
  });
  it('simulates quotes at their exact size on every tariff', () => {
    expect(model.quotes).toHaveLength(1);
    const q = model.quotes[0];
    expect(q).toMatchObject({ label: 'Acme', kwp: 4.3, batteryKwh: 9.5, pricePence: 1000000 });
    expect(Object.keys(q.cells).sort()).toEqual(['flexible', 'flux', 'go', 'iog']);
    const c = q.cells.go;
    expect(c.costPence).toBe(1000000);
    expect(c.replacementPence).toBe(replacementPence(4.3, 9.5));
    expect(c.isReference).toBe(false);
    expect(c.annualSavingPence).toBe(model.freeSwitch.costPence - c.result.costPence);
    expect(q.cells.flux.eligible).toBe(true);
  });
  it('best names a quote by index, so same-spec unlabelled quotes stay distinct', () => {
    const quotes = [
      { kwp: 4.3, batteryKwh: 9.5, pricePence: 1000000, label: '' },
      { kwp: 4.3, batteryKwh: 9.5, pricePence: 1, label: '' },
    ];
    const m = runSolarModel({ ...base, tariffs: mkTariffs(), quotes });
    expect(m.best).toMatchObject({ source: 'quote', index: 1, kwp: 4.3, batteryKwh: 9.5 });
    expect(m.quotes[m.best.index].cells[m.best.tariffId].npvPence).toBeGreaterThan(m.quotes[0].cells[m.best.tariffId].npvPence);
  });
  it('reuses a grid simulation when a quote matches a grid size', () => {
    const m = runSolarModel({ ...base, tariffs: mkTariffs(), quotes: [{ kwp: 4, batteryKwh: 10, pricePence: 1200000, label: 'Same' }] });
    expect(m.quotes[0].cells.go.result).toBe(m.grid.go[5][2].result);
  });
  it('handles a missing tariff', () => {
    const t = mkTariffs();
    t.iog = null;
    const m = runSolarModel({ ...base, tariffs: t, quotes: [{ kwp: 4.3, batteryKwh: 9.5, pricePence: 1000000, label: 'Acme' }] });
    expect(m.grid.iog).toBe('unavailable');
    expect(m.quotes[0].cells.iog).toBe('unavailable');
    expect(['flexible', 'go']).toContain(m.freeSwitch.tariffId);
    // flexible 14.4*25=360p/day beats go (~429p/day for this flat 0.3 kWh load)
    expect(m.freeSwitch.tariffId).toBe('flexible');
  });
  it('null today cost when the current tariff is unavailable', () => {
    const t = mkTariffs();
    t.flexible = null;
    const m = runSolarModel({ ...base, tariffs: t, quotes: [] });
    expect(m.freeSwitch.todayCostPence).toBeNull();
    expect(m.freeSwitch.savingVsTodayPence).toBeNull();
    expect(m.grid.flexible).toBe('unavailable');
  });
  it('prices Today on a current tariff that is not one of the four', () => {
    const fixed = buildTariff({ id: 'fixed', label: 'Fixed', importPrices: flat48(30), exportPrices: flat48(5), standingPence: 50 });
    const m = runSolarModel({ ...base, currentTariffId: 'fixed', currentTariff: fixed, tariffs: mkTariffs(), quotes: [] });
    // 0/0 on fixed: house 0.3*48*365*30 + car 364*30 + standing 50*365 (hand-check via the same engine)
    const expected = Math.round((0.3 * 48 * 365 + 7 * 52) * 30 + 50 * 365);
    expect(m.freeSwitch.todayCostPence).toBe(expected);
    expect(m.freeSwitch.savingVsTodayPence).toBe(expected - m.freeSwitch.costPence);
    expect(m.grid.fixed).toBeUndefined();
  });
  it('breaks reference ties in favour of the current tariff', () => {
    const t = mkTariffs();
    t.go = buildTariff({ id: 'go', label: 'Go', importPrices: flat48(25), exportPrices: flat48(15), standingPence: 50 });
    t.iog = null;
    const m = runSolarModel({ ...base, currentTariffId: 'go', tariffs: t, quotes: [] });
    expect(m.freeSwitch.tariffId).toBe('go');
    const m2 = runSolarModel({ ...base, currentTariffId: 'flexible', tariffs: t, quotes: [] });
    expect(m2.freeSwitch.tariffId).toBe('flexible');
  });
  it('degrades gracefully with no usable reference tariff', () => {
    const m = runSolarModel({ ...base, tariffs: { flux: mkTariffs().flux }, quotes: [{ kwp: 4, batteryKwh: 5, pricePence: 1, label: 'x' }] });
    expect(m.freeSwitch).toBeNull();
    expect(m.best).toBeNull();
    expect(m.grid.go).toBe('unavailable');
    expect(m.grid.flux).toBe('unavailable');
    expect(m.quotes[0].cells.flux).toBe('unavailable');
  });
});
