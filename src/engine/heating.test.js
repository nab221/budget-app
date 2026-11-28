import { describe, expect, it } from 'vitest';
import { addDays } from './energy.js';
import {
  HEATING_CONSTANTS, analyseHeating, annualDegreeDays, dailyGas, fitSignature, heatingRanges,
} from './heating.js';

/** Half-hourly readings for London `day` (winter, so London = UTC), each `kWh`. */
function winterDay(day, kWh, slots = 48) {
  return Array.from({ length: slots }, (_, i) => ({
    start: new Date(Date.parse(`${day}T00:00:00Z`) + i * 1800000).toISOString(),
    kWh,
  }));
}

/** A smooth annual temperature cycle: coldest (−1 °C) mid-January, warmest (19 °C) mid-July. */
const tempOn = (day, offset = 0) => {
  const doy = (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${day.slice(0, 4)}-01-15T00:00:00Z`)) / 86400000;
  return 9 - 10 * Math.cos((2 * Math.PI * doy) / 365) + offset;
};

const signature = (base, slope, tb) => (tempC) => base + slope * Math.max(0, tb - tempC);

function days(from, to) {
  const out = [];
  for (let d = from; d < to; d = addDays(d, 1)) out.push(d);
  return out;
}

describe('dailyGas', () => {
  it('sums complete London days and drops days with a missing half-hour', () => {
    const readings = [...winterDay('2026-01-10', 0.5), ...winterDay('2026-01-11', 0.5, 47)];
    expect(dailyGas(readings, '2026-01-01', '2026-02-01')).toEqual([{ day: '2026-01-10', kWh: 24 }]);
  });

  it('counts the 46 half-hours of the spring clock-change day as complete', () => {
    // 2026-03-29 London: 00:00Z..23:00Z → 46 half-hours (01:00–02:00 doesn't exist).
    const readings = Array.from({ length: 46 }, (_, i) => ({
      start: new Date(Date.parse('2026-03-29T00:00:00Z') + i * 1800000).toISOString(),
      kWh: 1,
    }));
    expect(dailyGas(readings, '2026-03-01', '2026-04-01')).toEqual([{ day: '2026-03-29', kWh: 46 }]);
  });

  it('ignores duplicate half-hours and days outside the range', () => {
    const readings = [...winterDay('2026-01-10', 1), ...winterDay('2026-01-10', 1), ...winterDay('2026-02-01', 1)];
    expect(dailyGas(readings, '2026-01-01', '2026-02-01')).toEqual([{ day: '2026-01-10', kWh: 48 }]);
  });
});

describe('fitSignature', () => {
  it('recovers base, slope and balance point from noise-free data', () => {
    const f = signature(8, 2.4, 15.5);
    const points = days('2025-01-01', '2026-01-01').map((d) => ({ tempC: tempOn(d), kWh: f(tempOn(d)) }));
    const fit = fitSignature(points);
    expect(fit.balanceC).toBe(15.5);
    expect(fit.baseKWhPerDay).toBeCloseTo(8, 6);
    expect(fit.kWhPerDegreeDay).toBeCloseTo(2.4, 6);
    expect(fit.r2).toBeCloseTo(1, 6);
    expect(fit.n).toBe(365);
  });

  it('returns null when gas does not rise with cold', () => {
    const points = days('2025-01-01', '2026-01-01').map((d) => ({ tempC: tempOn(d), kWh: 5 }));
    expect(fitSignature(points)).toBeNull();
  });

  it('never returns a negative baseline', () => {
    // Steeper than any non-negative-base fit can explain only by a negative intercept at Tb=10.
    const points = days('2025-01-01', '2026-01-01').map((d) => ({ tempC: tempOn(d), kWh: 3 * Math.max(0, 18 - tempOn(d)) }));
    const fit = fitSignature(points);
    expect(fit.baseKWhPerDay).toBeGreaterThanOrEqual(0);
    expect(fit.balanceC).toBe(18);
  });
});

describe('annualDegreeDays', () => {
  it('is the mean daily degree-days times 365', () => {
    expect(annualDegreeDays([{ tempC: 10 }, { tempC: 20 }], 15.5)).toBeCloseTo((5.5 / 2) * 365, 9);
    expect(annualDegreeDays([], 15.5)).toBeNull();
  });
});

describe('heatingRanges', () => {
  it('is the last 12 complete months, the 12 before and the 10 years before those', () => {
    expect(heatingRanges('2026-11-28')).toEqual({
      current: { from: '2025-11-01', to: '2026-11-01' },
      previous: { from: '2024-11-01', to: '2025-11-01' },
      history: { from: '2014-11-01', to: '2024-11-01' },
    });
  });
});

describe('analyseHeating', () => {
  const ranges = heatingRanges('2026-11-28');
  const allDays = days(ranges.history.from, ranges.current.to);
  // History and the previous year at the normal cycle; the current year 1 °C milder.
  const temps = allDays.map((day) => ({ day, tempC: tempOn(day, day >= ranges.current.from ? 1 : 0) }));
  const tempOf = new Map(temps.map((t) => [t.day, t.tempC]));
  const gasFor = (range, f) => days(range.from, range.to).map((day) => ({ day, kWh: f(tempOf.get(day)) }));

  it('fits the current year and sizes a heat pump from it', () => {
    const gasDays = gasFor(ranges.current, signature(8, 2.4, 15.5));
    const r = analyseHeating({ gasDays, temps, ranges });
    expect(r.current.fit.balanceC).toBe(15.5);
    expect(r.previous).toBeNull();
    expect(r.changePct).toBeNull();
    const { boilerEfficiency: eff, designTempC, designIndoorC, heatPumpScop } = HEATING_CONSTANTS;
    expect(r.heatLossWPerK).toBeCloseTo((2.4 * eff * 1000) / 24, 6);
    expect(designIndoorC).toBe(21);
    expect(r.heatPump.peakKw).toBeCloseTo((2.4 * eff * (21 - designTempC)) / 24, 6);
    const typicalHdd = annualDegreeDays(temps.filter((t) => t.day < ranges.previous.from), 15.5);
    expect(r.current.typicalKWh).toBeCloseTo(8 * 365 + 2.4 * typicalHdd, 6);
    expect(r.heatPump.heatKWh).toBeCloseTo(r.current.typicalKWh * eff, 6);
    expect(r.heatPump.electricityKWh).toBeCloseTo(r.heatPump.heatKWh / heatPumpScop, 6);
    expect(r.current.baseShare).toBeCloseTo((8 * 365) / r.current.gasKWh, 6);
    expect(r.colderPct).toBeLessThan(0); // the current year was milder
    expect(r.months).toHaveLength(12);
    expect(r.line[0].kWh).toBeGreaterThan(r.line.at(-1).kWh);
  });

  it('compares years in the same typical weather, so a mild winter is not an improvement', () => {
    const f = signature(8, 2.4, 15.5);
    const gasDays = [...gasFor(ranges.previous, f), ...gasFor(ranges.current, f)];
    const r = analyseHeating({ gasDays, temps, ranges });
    // Same house both years: actual gas fell (milder), weather-adjusted it didn't.
    expect(r.current.gasKWh).toBeLessThan(r.previous.gasKWh);
    expect(r.changePct).toBe(0);
  });

  it('reports a real improvement after weather adjustment', () => {
    const gasDays = [...gasFor(ranges.previous, signature(8, 2.4, 15.5)), ...gasFor(ranges.current, signature(8, 1.8, 15.5))];
    const r = analyseHeating({ gasDays, temps, ranges });
    expect(r.changePct).toBeLessThan(-15);
    expect(r.slopeChangePct).toBe(-25);
  });

  it('needs 180 valid days including 30 cold ones', () => {
    const f = signature(8, 2.4, 15.5);
    const summer = gasFor(ranges.current, f).filter((g) => tempOf.get(g.day) >= HEATING_CONSTANTS.coldC);
    const r = analyseHeating({ gasDays: summer, temps, ranges });
    expect(r.current.fit).toBeNull();
    expect(r.current.coldDays).toBe(0);
    expect(r.current.reason).toBe('coverage');
    expect(r.heatPump).toBeNull();
  });

  it('rejects a winter-only year instead of extrapolating its baseline', () => {
    // The previous year's meter only reported below 9 °C (comms down all summer).
    const f = signature(8, 2.4, 15.5);
    const winterPrev = gasFor(ranges.previous, f).filter((g) => tempOf.get(g.day) < 9);
    const r = analyseHeating({ gasDays: [...winterPrev, ...gasFor(ranges.current, f)], temps, ranges });
    expect(r.previous).toBeNull();
    expect(r.changePct).toBeNull();
    expect(r.slopeChangePct).toBeNull();
  });

  it('says when gas does not follow the temperature', () => {
    const gasDays = gasFor(ranges.current, () => 12);
    const r = analyseHeating({ gasDays, temps, ranges });
    expect(r.current.fit).toBeNull();
    expect(r.current.reason).toBe('no-pattern');
  });

  it('keeps a baseline change out of the house-or-boiler signal', () => {
    const gasDays = [...gasFor(ranges.previous, signature(8, 2.4, 15.5)), ...gasFor(ranges.current, signature(10, 2.4, 15.5))];
    const r = analyseHeating({ gasDays, temps, ranges });
    expect(r.changePct).toBeGreaterThan(3); // more gas overall…
    expect(r.slopeChangePct).toBe(0); // …but the same gas per degree
  });
});
