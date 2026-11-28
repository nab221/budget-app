/**
 * Heating analysis (design `specs/2026-11-28-heating-analysis-design.md` §4):
 * the home's energy signature from daily gas use against daily mean outdoor
 * temperature — baseline, gas per degree-day, the outdoor temperature the
 * heating comes on below, a weather-adjusted year-on-year comparison and a
 * heat-pump size. Pure; nothing is persisted.
 */
import { addMonths, londonDay, slotsInLondonDay } from './energy.js';

export const HEATING_CONSTANTS = {
  boilerEfficiency: 0.85, // typical in-use condensing boiler; the UI states it
  designTempC: -3, // England-wide approximation of MCS external design temperatures
  designIndoorC: 21, // MCS living-room design temperature: size like an installer would
  heatPumpScop: 3,
  balanceMinC: 10,
  balanceMaxC: 20,
  balanceStepC: 0.5,
  minDays: 180, // valid days in a year to analyse it
  minColdDays: 30, // of which below `coldC`
  coldC: 10,
  // …and at least this many at or above `warmC`, and at or above the fitted
  // balance point, so the baseline is measured rather than extrapolated.
  minWarmDays: 30,
  warmC: 15,
};

/** Daily gas kWh for London days in [from, to) that have every half-hour; gaps are dropped. */
export function dailyGas(readings, from, to) {
  const days = new Map(); // day → { starts: Set, kWh }
  for (const r of readings) {
    const day = londonDay(r.start);
    if (day < from || day >= to) continue;
    const d = days.get(day) ?? { starts: new Set(), kWh: 0 };
    const t = Date.parse(r.start);
    if (d.starts.has(t)) continue;
    d.starts.add(t);
    d.kWh += r.kWh;
    days.set(day, d);
  }
  return [...days.entries()]
    .filter(([day, d]) => d.starts.size >= slotsInLondonDay(day))
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([day, d]) => ({ day, kWh: d.kWh }));
}

const hdd = (balanceC, tempC) => Math.max(0, balanceC - tempC);

/**
 * Change-point fit `kWh = base + slope × max(0, Tb − T)` over a grid of Tb,
 * keeping the lowest residual sum of squares among fits with slope > 0 and
 * base ≥ 0. `points`: `{ kWh, tempC }[]`. `minAbove` skips any Tb with fewer
 * points at or above it. Null when nothing fits.
 */
export function fitSignature(points, { minAbove = 0 } = {}) {
  const { balanceMinC, balanceMaxC, balanceStepC } = HEATING_CONSTANTS;
  const n = points.length;
  if (n < 3) return null;
  let sy = 0;
  let syy = 0;
  for (const p of points) {
    sy += p.kWh;
    syy += p.kWh * p.kWh;
  }
  const sst = syy - (sy * sy) / n;
  let best = null;
  const steps = Math.round((balanceMaxC - balanceMinC) / balanceStepC);
  for (let i = 0; i <= steps; i++) {
    const tb = balanceMinC + i * balanceStepC;
    if (minAbove > 0 && points.filter((p) => p.tempC >= tb).length < minAbove) continue;
    let sx = 0;
    let sxx = 0;
    let sxy = 0;
    for (const p of points) {
      const x = hdd(tb, p.tempC);
      sx += x;
      sxx += x * x;
      sxy += x * p.kWh;
    }
    const den = n * sxx - sx * sx;
    if (den <= 1e-9) continue;
    const slope = (n * sxy - sx * sy) / den;
    const base = (sy - slope * sx) / n;
    // Tolerances absorb float noise: flat data isn't heating, a −1e-15 base is 0.
    if (!(slope > 1e-6) || base < -1e-9) continue;
    let sse = 0;
    for (const p of points) {
      const e = p.kWh - (base + slope * hdd(tb, p.tempC));
      sse += e * e;
    }
    if (!best || sse < best.sse - 1e-9) best = { tb, slope, base, sse };
  }
  if (!best) return null;
  return {
    baseKWhPerDay: Math.max(0, best.base),
    kWhPerDegreeDay: best.slope,
    balanceC: best.tb,
    r2: sst > 0 ? Math.max(0, 1 - best.sse / sst) : 1,
    n,
  };
}

/** Degree-days per year at `balanceC`: mean daily `max(0, Tb − T)` × 365, or null with no days. */
export function annualDegreeDays(temps, balanceC) {
  if (temps.length === 0) return null;
  let sum = 0;
  for (const t of temps) sum += hdd(balanceC, t.tempC);
  return (sum / temps.length) * 365;
}

const inRange = (day, r) => day >= r.from && day < r.to;

/** The 12 complete months before `today`'s month, the 12 before that, and the 10 years before both. */
export function heatingRanges(today, historyYears = 10) {
  const current = { from: addMonths(today, -12), to: addMonths(today, 0) };
  const previous = { from: addMonths(today, -24), to: current.from };
  const history = { from: addMonths(today, -24 - 12 * historyYears), to: previous.from };
  return { current, previous, history };
}

/**
 * A year's signature with the data gates (design §4): `points` are
 * `{ day, tempC, kWh }`. `fit` null with `reason` 'coverage' (too few days of
 * some kind) or 'no-pattern' (gas doesn't rise with cold). Shared with the
 * Insights view.
 */
export function fitYear(points) {
  const { minDays, minColdDays, coldC, minWarmDays, warmC } = HEATING_CONSTANTS;
  const coldDays = points.filter((p) => p.tempC < coldC).length;
  const warmDays = points.filter((p) => p.tempC >= warmC).length;
  const base = { days: points.length, coldDays, warmDays, points };
  if (points.length < minDays || coldDays < minColdDays || warmDays < minWarmDays) {
    return { ...base, fit: null, reason: 'coverage' };
  }
  const fit = fitSignature(points, { minAbove: minWarmDays });
  return fit ? { ...base, fit, reason: null } : { ...base, fit: null, reason: 'no-pattern' };
}

/** Gas days in `range` joined to their temperature: `{ day, tempC, kWh }[]`. */
export function gasPoints(gasDays, tempByDay, range) {
  const points = [];
  for (const g of gasDays) {
    if (!inRange(g.day, range)) continue;
    const tempC = tempByDay.get(g.day);
    if (tempC == null) continue;
    points.push({ day: g.day, tempC, kWh: g.kWh });
  }
  return points;
}

/** The fitted gas for a day at `tempC`. */
export const predictGas = (fit, tempC) => fit.baseKWhPerDay + fit.kWhPerDegreeDay * hdd(fit.balanceC, tempC);

function analyseYear(range, gasDays, tempByDay, typicalHdd) {
  const year = { range, ...fitYear(gasPoints(gasDays, tempByDay, range)) };
  if (!year.fit) return year;
  const { fit, points } = year;
  const gasKWh = points.reduce((s, p) => s + p.kWh, 0);
  const hddYear = typicalHdd(fit.balanceC);
  return {
    ...year,
    gasKWh,
    baseShare: gasKWh > 0 ? Math.min(1, (fit.baseKWhPerDay * points.length) / gasKWh) : 0,
    typicalHdd: hddYear,
    typicalKWh: fit.baseKWhPerDay * 365 + fit.kWhPerDegreeDay * hddYear,
  };
}

const pctChange = (now, before) => Math.round((now / before - 1) * 100) || 0; // never −0

/**
 * The whole analysis (design §4). `gasDays` from `dailyGas`; `temps`:
 * `{ day, tempC }[]` (London days, nulls already dropped) covering
 * `ranges.history` (required: it is the typical weather) through
 * `ranges.current`. Returns `{ current, previous, … }` where `current.fit` null
 * means no analysis: `current.reason` is 'coverage' (too few days of some kind)
 * or 'no-pattern' (gas doesn't follow the temperature).
 */
export function analyseHeating({ gasDays, temps, ranges }) {
  const { boilerEfficiency: eff, designTempC, designIndoorC, heatPumpScop } = HEATING_CONSTANTS;
  const tempByDay = new Map(temps.map((t) => [t.day, t.tempC]));
  const historyTemps = temps.filter((t) => inRange(t.day, ranges.history));
  const typicalHdd = (balanceC) => annualDegreeDays(historyTemps, balanceC);

  const current = analyseYear(ranges.current, gasDays, tempByDay, typicalHdd);
  const prevYear = analyseYear(ranges.previous, gasDays, tempByDay, typicalHdd);
  const previous = prevYear.fit ? prevYear : null;
  const result = {
    current, previous, changePct: null, slopeChangePct: null, colderPct: null,
    heatLossWPerK: null, heatPump: null, line: [], months: [],
  };
  if (!current.fit) return result;

  const { baseKWhPerDay: base, kWhPerDegreeDay: slope, balanceC } = current.fit;
  const actualHdd = annualDegreeDays(temps.filter((t) => inRange(t.day, ranges.current)), balanceC);
  const heatKWh = (base * 365 + slope * current.typicalHdd) * eff;

  const temperatures = current.points.map((p) => p.tempC);
  const lo = Math.floor(Math.min(...temperatures));
  const hi = Math.ceil(Math.max(...temperatures));
  const line = [lo, Math.min(Math.max(balanceC, lo), hi), hi]
    .filter((t, i, a) => a.indexOf(t) === i)
    .map((tempC) => ({ tempC, kWh: base + slope * hdd(balanceC, tempC) }));

  const months = new Map();
  for (const p of current.points) {
    const key = p.day.slice(0, 7);
    const m = months.get(key) ?? { month: key, tempSum: 0, kWh: 0, days: 0 };
    m.tempSum += p.tempC;
    m.kWh += p.kWh;
    m.days += 1;
    months.set(key, m);
  }

  return {
    ...result,
    changePct: previous ? pctChange(current.typicalKWh, previous.typicalKWh) : null,
    // The house-or-boiler signal: gas per degree-day, separate from hot water and cooking.
    slopeChangePct: previous ? pctChange(slope, previous.fit.kWhPerDegreeDay) : null,
    colderPct: current.typicalHdd > 0 ? pctChange(actualHdd, current.typicalHdd) : null,
    heatLossWPerK: (slope * eff * 1000) / 24,
    heatPump: {
      // Heat loss × (21 − (−3)) °C, no credit for internal gains, as installers size it.
      peakKw: (slope * eff * (designIndoorC - designTempC)) / 24,
      heatKWh,
      electricityKWh: heatKWh / heatPumpScop,
    },
    line,
    months: [...months.values()]
      .sort((a, b) => (a.month < b.month ? -1 : 1))
      .map(({ month, tempSum, kWh, days }) => ({ month, meanTempC: tempSum / days, kWh, days })),
  };
}
