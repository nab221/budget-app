import { describe, expect, it } from 'vitest';
import { addDays, costDays, slotsInLondonDay } from './energy.js';
import { londonSlotOfDay } from './solar.js';
import {
  INSIGHT_CONSTANTS, alwaysOn, analyseInsights, carCharging, monthSoFar, pricedSlots,
} from './energy-insights.js';

const TODAY = '2026-11-28';
const FROM = '2025-11-01'; // last 12 complete months start

/** −1 °C mid-January to 19 °C mid-July. */
const tempOn = (day) => {
  const doy = (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${day.slice(0, 4)}-01-15T00:00:00Z`)) / 86400000;
  return 9 - 10 * Math.cos((2 * Math.PI * doy) / 365);
};
const gasDay = (day) => 8 + 2.4 * Math.max(0, 15.5 - tempOn(day));
const londonDayOf = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(iso));
const isSaturday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay() === 6;

/** Half-hourly FuelData for London days [from, to): `kWh(day, slotOfDay, iso)`. */
function fuelData(fuel, from, to, kWh, { unitRates, standing = 40, extra = {} } = {}) {
  const readings = [];
  for (let t = Date.parse(`${addDays(from, -1)}T22:00:00Z`); t < Date.parse(`${to}T02:00:00Z`); t += 1800000) {
    const start = new Date(t).toISOString();
    const day = londonDayOf(start);
    if (day < from || day >= to) continue;
    readings.push({ start, kWh: kWh(day, londonSlotOfDay(start), start) + (extra[day]?.[londonSlotOfDay(start)] ?? 0) });
  }
  return {
    fuel,
    agreements: [{ tariffCode: fuel === 'gas' ? 'G-1R-VAR-22-11-01-C' : 'E-1R-VAR-22-11-01-C', from: '2020-01-01T00:00:00Z', to: null }],
    readings,
    unitRates: unitRates ?? [{ from: '2020-01-01T00:00:00Z', to: null, value: fuel === 'gas' ? 6 : 25 }],
    standingCharges: [{ from: '2020-01-01T00:00:00Z', to: null, value: standing }],
  };
}

/** House: 0.1 kWh/slot always (200 W) + 0.3 from 07:00 to 23:00; car: Saturdays 01:00–03:00 at 3.5 kWh. */
const elecKWh = (day, slot) => 0.1 + (slot >= 14 && slot < 46 ? 0.3 : 0) + (isSaturday(day) && slot >= 2 && slot < 6 ? 3.5 : 0);
const gasKWh = (day) => gasDay(day) / slotsInLondonDay(day);

/** The instant of London wall-clock h:m on `day` (GMT, or BST an hour earlier). */
function londonAt(day, h, m) {
  const gmt = `${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`;
  return londonSlotOfDay(gmt) === h * 2 + (m >= 30 ? 1 : 0) && londonDayOf(gmt) === day
    ? gmt
    : new Date(Date.parse(gmt) - 3600000).toISOString();
}

/** Cheap 00:30–05:30 London (7p), 25p otherwise, as daily windows. */
function touRates(from, to) {
  const out = [];
  for (let day = addDays(from, -1); day <= to; day = addDays(day, 1)) {
    out.push(
      { from: londonAt(day, 0, 30), to: londonAt(day, 5, 30), value: 7 },
      { from: londonAt(day, 5, 30), to: londonAt(addDays(day, 1), 0, 30), value: 25 },
    );
  }
  return out;
}

const temps = [];
for (let d = '2024-11-01'; d < TODAY; d = addDays(d, 1)) temps.push({ day: d, tempC: tempOn(d) });

describe('pricedSlots', () => {
  it('keeps real readings in the range with their rate, once each', () => {
    const data = fuelData('electricity', '2026-01-10', '2026-01-12', () => 0.5);
    data.readings.push({ ...data.readings[0] });
    const slots = pricedSlots(data, '2026-01-11', '2026-01-12');
    expect(slots).toHaveLength(48);
    expect(slots[0]).toMatchObject({ day: '2026-01-11', month: '2026-01', slotOfDay: 0, kWh: 0.5, rate: 25 });
  });
});

describe('alwaysOn', () => {
  it('is the median daily minimum, as watts, and its yearly cost at the average rate', () => {
    const slots = pricedSlots(fuelData('electricity', '2026-01-01', '2026-02-01', elecKWh), '2026-01-01', '2026-02-01');
    const a = alwaysOn(slots);
    expect(a.watts).toBeCloseTo(200, 6);
    expect(a.kWhPerYear).toBeCloseTo(1752, 6);
    expect(a.pencePerYear).toBe(1752 * 25);
  });

  it('is null without a complete day', () => {
    const slots = pricedSlots(fuelData('electricity', '2026-01-01', '2026-01-02', () => 0.2), '2026-01-01', '2026-01-02').slice(1);
    expect(alwaysOn(slots)).toBeNull();
  });
});

describe('analyseInsights', () => {
  const elecRates = touRates(FROM, TODAY);
  const electricity = fuelData('electricity', FROM, TODAY, elecKWh, { unitRates: elecRates, standing: 50, extra: { '2026-11-03': Object.fromEntries([30, 31, 32, 33, 34, 35, 36, 37, 38, 39].map((k) => [k, 1])) } });
  const gas = fuelData('gas', FROM, TODAY, gasKWh, { standing: 30, extra: { '2026-10-20': { 20: 25 } } });
  const r = analyseInsights({ electricity, gas, temps, today: TODAY });

  it('splits the car out and shows it charged at the cheap rate', () => {
    expect(r.car.carPencePerKWh).toBeCloseTo(7, 6);
    expect(r.car.housePencePerKWh).toBeGreaterThan(20);
    expect(r.car.months).toHaveLength(12);
    const saturdays = Array.from({ length: 365 }, (_, i) => addDays(FROM, i)).filter(isSaturday).length;
    expect(r.car.kWh).toBeCloseTo(saturdays * 4 * 3.5, 6);
  });

  it('splits the bill into categories that add up to the whole bill', () => {
    const ids = r.split.categories.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['always-on', 'car', 'electricity', 'heating', 'hot-water', 'standing']));
    const whole = [electricity, gas].reduce(
      (a, d) => a + costDays(d, FROM, '2026-11-01').reduce((s, x) => s + x.totalPence, 0), 0,
    );
    expect(Math.abs(r.split.totalPence - whole)).toBeLessThanOrEqual(6); // per-category rounding
    expect(r.split.categories.reduce((s, c) => s + c.share, 0)).toBeCloseTo(1, 9);
    const hot = r.split.categories.find((c) => c.id === 'hot-water');
    expect(Math.abs(hot.kWh - 8 * 365)).toBeLessThan(30); // the gas outlier nudges the fit's base
    const on = r.split.categories.find((c) => c.id === 'always-on');
    expect(on.kWh).toBeCloseTo(0.1 * 48 * 365, 0);
    expect(r.gasSplit).toBe(true);
  });

  it('flags an electricity day over its usual weekday and a gas day over its weather, not the car', () => {
    expect(r.unusual.map((u) => [u.day, u.fuel])).toEqual([['2026-11-03', 'electricity'], ['2026-10-20', 'gas']]);
    const [elec, g] = r.unusual;
    expect(elec.extraKWh).toBeCloseTo(10, 6);
    expect(elec.extraPence).toBeGreaterThan(0);
    expect(g.extraKWh).toBeCloseTo(25, 0); // less the fit's small shift from this outlier
    expect(g.extraPence).toBe(Math.round(g.extraKWh * 6));
  });

  it('projects this month and compares it with last year', () => {
    const m = r.monthSoFar;
    expect(m.month).toBe('2026-11');
    expect(m.days).toBe(27);
    expect(m.monthDays).toBe(30);
    expect(m.projectedPence).toBe(Math.round((m.soFarPence / 27) * 30));
    expect(m.lastYearPence).toBeGreaterThan(0);
    expect(m.gasVsWeatherPct).toBe(0);
  });

  it('keeps gas whole and skips gas anomalies without temperatures', () => {
    const noTemps = analyseInsights({ electricity, gas, temps: null, today: TODAY });
    expect(noTemps.gasSplit).toBe(false);
    expect(noTemps.split.categories.map((c) => c.id)).toContain('gas');
    expect(noTemps.unusual.every((u) => u.fuel === 'electricity')).toBe(true);
    expect(noTemps.monthSoFar.gasVsWeatherPct).toBeNull();
  });

  it('works with electricity only', () => {
    const e = analyseInsights({ electricity, gas: null, temps, today: TODAY });
    expect(e.split.categories.map((c) => c.id)).not.toContain('heating');
    expect(e.monthSoFar.days).toBe(27);
  });
});

describe('carCharging', () => {
  it('reports no car when nothing crosses the threshold', () => {
    const c = carCharging([{ month: '2026-01', car: 0, house: 1, carPence: 0, housePence: 25 }]);
    expect(c.kWh).toBe(0);
    expect(c.carPencePerKWh).toBeNull();
  });
});

describe('monthSoFar', () => {
  it('waits for a few complete days into the month', () => {
    const data = fuelData('electricity', '2025-11-01', '2026-11-03', () => 0.2);
    const m = monthSoFar({ fuels: { electricity: data, gas: null }, today: '2026-11-03', gasFit: null, tempByDay: new Map() });
    expect(m.days).toBe(2);
    expect(m.projectedPence).toBeUndefined();
    expect(INSIGHT_CONSTANTS.minMonthDays).toBe(3);
  });

  it('leaves last year out when that month is mostly missing', () => {
    const data = fuelData('electricity', '2025-11-20', '2026-11-28', () => 0.2);
    const m = monthSoFar({ fuels: { electricity: data, gas: null }, today: '2026-11-28', gasFit: null, tempByDay: new Map() });
    expect(m.lastYearPence).toBeNull();
    expect(m.changePct).toBeNull();
  });
});

describe('review fixes', () => {
  const flat = (from, to) => fuelData('electricity', from, to, () => 0.2);
  const dropDays = (data, days) => ({ ...data, readings: data.readings.filter((r) => !days.includes(londonDayOf(r.start))) });

  it('leaves out a fuel with nothing complete this month instead of hiding the month', () => {
    const electricity = flat('2025-11-01', '2026-11-20');
    const gas = fuelData('gas', '2025-11-01', '2026-11-01', () => 0.3);
    const m = monthSoFar({ fuels: { electricity, gas }, today: '2026-11-20', gasFit: null, tempByDay: new Map() });
    expect(m.days).toBe(19);
    expect(m.missingFuels).toEqual(['gas']);
    expect(m.projectedPence).toBeGreaterThan(0);
  });

  it('fills missing days in last year\'s month and this month', () => {
    const full = flat('2025-11-01', '2026-11-28');
    const gappy = dropDays(full, ['2025-11-03', '2025-11-04', '2025-11-05', '2025-11-06', '2026-11-10']);
    const a = monthSoFar({ fuels: { electricity: full, gas: null }, today: TODAY, gasFit: null, tempByDay: new Map() });
    const b = monthSoFar({ fuels: { electricity: gappy, gas: null }, today: TODAY, gasFit: null, tempByDay: new Map() });
    expect(b.lastYearPence).toBe(a.lastYearPence);
    expect(b.projectedPence).toBe(a.projectedPence);
    expect(b.changePct).toBe(0);
  });

  it('counts the partial first and last half-hours of a charge as car', () => {
    // A 7 kW charge from 01:15 to 02:45: 1.75 kWh, 3.5, 3.5, 1.75 on top of 0.1.
    const carExtra = { 2: 1.75, 3: 3.5, 4: 3.5, 5: 1.75 };
    const data = fuelData('electricity', '2026-01-01', '2026-02-01', (day, slot) => 0.1 + (day === '2026-01-17' ? carExtra[slot] ?? 0 : 0));
    const r = analyseInsights({ electricity: data, gas: null, temps: null, today: '2026-02-01' });
    const jan = r.car.months.find((m) => m.month === '2026-01');
    expect(jan.kWh).toBeCloseTo(10.5, 6);
  });

  it('reports unpriced use and averages p/kWh over priced half-hours only', () => {
    const data = fuelData('electricity', FROM, TODAY, elecKWh, { unitRates: [{ from: '2026-06-01T00:00:00Z', to: null, value: 20 }] });
    const r = analyseInsights({ electricity: data, gas: null, temps: null, today: TODAY });
    expect(r.caveats.unpriced).toBe(true);
    expect(r.car.carPencePerKWh).toBeCloseTo(20, 6);
    expect(r.car.housePencePerKWh).toBeCloseTo(20, 6);
  });

  it('says how much of the year had readings and why gas is not split', () => {
    const electricity = dropDays(fuelData('electricity', FROM, TODAY, elecKWh), ['2026-02-02', '2026-02-03']);
    const gas = fuelData('gas', FROM, TODAY, () => 0.3);
    const r = analyseInsights({ electricity, gas, temps, today: TODAY });
    expect(r.coverage).toEqual({ days: 365, withReadings: 363 });
    expect(r.gasFitReason).toBe('no-pattern');
    expect(analyseInsights({ electricity, gas, temps: null, today: TODAY }).gasFitReason).toBe('no-temps');
  });
});
