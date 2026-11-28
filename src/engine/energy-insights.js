/**
 * Energy insights (design `specs/2026-11-28-energy-insights-design.md`): where
 * the last 12 months' money went, always-on electricity, car charging, unusual
 * days and this month so far — from the same half-hourly readings and prices
 * the Usage view fetches, plus daily temperature for the gas parts. Pure;
 * nothing is persisted. Money is pence (floats inside, rounded once on output).
 */
import {
  addDays, addMonths, costDays, last12MonthsRange, lastCompleteDay, londonDay, rateLookup, slotsInLondonDay,
} from './energy.js';
import { londonSlotOfDay, splitCar } from './solar.js';
import { dailyGas, fitYear, gasPoints, predictGas } from './heating.js';

export const INSIGHT_CONSTANTS = {
  unusualWindowDays: 90,
  neighbourWeeks: 6, // an electricity day's "usual": the same weekday ±6 weeks
  minNeighbours: 4,
  elecMinExtraKWh: 3, // flag an electricity day this far above its usual…
  elecMinExtraFrac: 0.5, // …and at least 50% above it
  gasMinExtraKWh: 5, // flag a gas day this far above the weather's prediction…
  gasSigmas: 2.5, // …and this many residual standard deviations
  maxUnusual: 5,
  minMonthDays: 3, // days into the month before "this month so far" shows
  minLastYearDays: 25, // complete days needed in last year's month to compare
};

const round = (x) => Math.round(x);
const pct = (now, before) => Math.round((now / before - 1) * 100) || 0; // never −0

function median(values) {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Monday = 0 … Sunday = 6. */
const weekdayOf = (day) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;

/**
 * Real readings (no gap filling) in London days [from, to), each with its unit
 * rate (p/kWh, or null when unpriced): `{ start, day, month, slotOfDay, kWh, rate }`.
 */
export function pricedSlots(data, from, to) {
  const rate = rateLookup(data.unitRates);
  const seen = new Set();
  const out = [];
  for (const r of data.readings) {
    const day = londonDay(r.start);
    if (day < from || day >= to) continue;
    const t = Date.parse(r.start);
    if (seen.has(t)) continue;
    seen.add(t);
    out.push({ start: r.start, day, month: day.slice(0, 7), slotOfDay: londonSlotOfDay(r.start), kWh: r.kWh, rate: rate(t) });
  }
  return out.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/** Slots grouped by day, complete days only (every half-hour present). */
function completeDays(slots) {
  const byDay = new Map();
  for (const s of slots) {
    if (!byDay.has(s.day)) byDay.set(s.day, []);
    byDay.get(s.day).push(s);
  }
  for (const [day, list] of byDay) if (list.length < slotsInLondonDay(day)) byDay.delete(day);
  return byDay;
}

/**
 * Always-on electricity: the median over complete days of each day's lowest
 * half-hour, as watts, and what that costs a year at the period's average
 * half-hourly rate (what a constant load pays). Null without complete days.
 */
export function alwaysOn(slots) {
  const days = completeDays(slots);
  const mins = [...days.values()].map((list) => Math.min(...list.map((s) => s.kWh)));
  const baseSlotKWh = median(mins);
  if (baseSlotKWh == null) return null;
  const rated = slots.filter((s) => s.rate != null);
  const meanRate = rated.length ? rated.reduce((a, s) => a + s.rate, 0) / rated.length : 0;
  const watts = baseSlotKWh * 2 * 1000;
  const kWhPerYear = (watts * 24 * 365) / 1000;
  return { watts, baseSlotKWh, kWhPerYear, pencePerYear: round(kWhPerYear * meanRate) };
}

/** Car vs house per slot (solar engine's split), with pence. */
function splitPriced(slots) {
  return splitCar(slots).slots.map((s) => ({ ...s, carPence: s.car * (s.rate ?? 0), housePence: s.house * (s.rate ?? 0) }));
}

/**
 * Car charging per month and in total, and the average p/kWh paid for the car
 * against the rest of the house. `split` from `splitPriced`.
 */
export function carCharging(split) {
  const months = new Map();
  let carKWh = 0;
  let carPence = 0;
  let houseKWh = 0;
  let housePence = 0;
  for (const s of split) {
    carKWh += s.car;
    carPence += s.carPence;
    houseKWh += s.house;
    housePence += s.housePence;
    const m = months.get(s.month) ?? { month: s.month, kWh: 0, pence: 0 };
    m.kWh += s.car;
    m.pence += s.carPence;
    months.set(s.month, m);
  }
  return {
    kWh: carKWh,
    pence: round(carPence),
    carPencePerKWh: carKWh > 0 ? carPence / carKWh : null,
    housePencePerKWh: houseKWh > 0 ? housePence / houseKWh : null,
    months: [...months.values()].sort((a, b) => (a.month < b.month ? -1 : 1)).map((m) => ({ ...m, pence: round(m.pence) })),
  };
}

const sum = (rows, key) => rows.reduce((a, r) => a + r[key], 0);

/**
 * The last 12 months' bill split into categories (largest first, zero ones
 * dropped). Electricity: always-on (min(base, house) each half-hour), car, and
 * the rest. Gas: with a fit, hot water and cooking (min(day, base) each day)
 * and heating; without, one "Gas". Standing charges for both fuels.
 */
export function moneySplit({ elecDays, split, baseSlotKWh, gasCost, gasFit }) {
  const cats = [];
  if (elecDays) {
    let onKWh = 0;
    let onPence = 0;
    for (const s of split) {
      const k = Math.min(baseSlotKWh ?? 0, s.house);
      onKWh += k;
      onPence += k * (s.rate ?? 0);
    }
    const carKWh = sum(split, 'car');
    const carPence = sum(split, 'carPence');
    const elecKWh = sum(elecDays, 'kWh');
    const elecPence = sum(elecDays, 'energyPence');
    cats.push(
      { id: 'always-on', label: 'Always-on electricity', kWh: onKWh, pence: onPence },
      { id: 'car', label: 'Car charging', kWh: carKWh, pence: carPence },
      { id: 'electricity', label: 'Other electricity', kWh: Math.max(0, elecKWh - onKWh - carKWh), pence: Math.max(0, elecPence - onPence - carPence) },
    );
  }
  if (gasCost) {
    const gasKWh = sum(gasCost, 'kWh');
    const gasPence = sum(gasCost, 'energyPence');
    if (gasFit) {
      let hwKWh = 0;
      let hwPence = 0;
      for (const d of gasCost) {
        if (d.kWh <= 0) continue;
        const k = Math.min(d.kWh, gasFit.baseKWhPerDay);
        hwKWh += k;
        hwPence += d.energyPence * (k / d.kWh);
      }
      cats.push(
        { id: 'heating', label: 'Heating', kWh: gasKWh - hwKWh, pence: gasPence - hwPence },
        { id: 'hot-water', label: 'Hot water and cooking', kWh: hwKWh, pence: hwPence },
      );
    } else {
      cats.push({ id: 'gas', label: 'Gas (heating, hot water and cooking)', kWh: gasKWh, pence: gasPence });
    }
  }
  const standing = sum(elecDays ?? [], 'standingPence') + sum(gasCost ?? [], 'standingPence');
  if (elecDays || gasCost) cats.push({ id: 'standing', label: 'Standing charges', kWh: null, pence: standing });
  const rows = cats.map((c) => ({ ...c, pence: round(c.pence) })).filter((c) => c.pence > 0);
  const totalPence = sum(rows, 'pence');
  return {
    totalPence,
    categories: rows.sort((a, b) => b.pence - a.pence).map((c) => ({ ...c, share: totalPence > 0 ? c.pence / totalPence : 0 })),
  };
}

/**
 * Electricity days in `window` whose house use (car taken out) is well above
 * the same weekday's median over the ±6 weeks around it.
 */
export function unusualElectricity(split, window) {
  const { neighbourWeeks, minNeighbours, elecMinExtraKWh, elecMinExtraFrac } = INSIGHT_CONSTANTS;
  const days = completeDays(split);
  const house = new Map([...days].map(([day, list]) => [day, {
    kWh: sum(list, 'house'),
    pence: sum(list, 'housePence'),
  }]));
  const out = [];
  for (const [day, d] of house) {
    if (day < window.from || day >= window.to) continue;
    const near = [];
    for (let k = 1; k <= neighbourWeeks; k++) {
      for (const n of [addDays(day, -7 * k), addDays(day, 7 * k)]) if (house.has(n)) near.push(house.get(n).kWh);
    }
    if (near.length < minNeighbours) continue;
    const usual = median(near);
    const extra = d.kWh - usual;
    if (extra < elecMinExtraKWh || extra < elecMinExtraFrac * usual) continue;
    const rate = d.kWh > 0 ? d.pence / d.kWh : 0;
    out.push({ day, fuel: 'electricity', basis: 'weekday', weekday: weekdayOf(day), kWh: d.kWh, usualKWh: usual, extraKWh: extra, extraPence: round(extra * rate) });
  }
  return out;
}

/** Gas days in `window` well above what the fitted signature predicts for that day's temperature. */
export function unusualGas(gasCost, tempByDay, fit, residualSd, window) {
  const { gasMinExtraKWh, gasSigmas } = INSIGHT_CONSTANTS;
  const out = [];
  for (const d of gasCost) {
    if (d.day < window.from || d.day >= window.to || !d.complete) continue;
    const tempC = tempByDay.get(d.day);
    if (tempC == null) continue;
    const usual = predictGas(fit, tempC);
    const extra = d.kWh - usual;
    if (extra < gasMinExtraKWh || extra < gasSigmas * residualSd) continue;
    const rate = d.kWh > 0 ? d.energyPence / d.kWh : 0;
    out.push({ day: d.day, fuel: 'gas', basis: 'weather', tempC, kWh: d.kWh, usualKWh: usual, extraKWh: extra, extraPence: round(extra * rate) });
  }
  return out;
}

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

/**
 * This month so far: cost up to the last day both fuels have complete, its
 * straight-line projection to the month's end, last year's same month, and
 * (with a fit) gas against what this month's weather predicts. Null `days`
 * under `minMonthDays`.
 */
export function monthSoFar({ fuels, today, gasFit, tempByDay }) {
  const { minMonthDays, minLastYearDays } = INSIGHT_CONSTANTS;
  const from = addMonths(today, 0);
  const monthEnd = addMonths(today, 1);
  const present = Object.values(fuels).filter(Boolean);
  if (present.length === 0) return null;
  const ends = present.map((data) => lastCompleteDay(data, from, today));
  if (ends.some((e) => e == null)) return { month: from.slice(0, 7), days: 0 };
  const to = addDays(ends.sort()[0], 1); // the earliest fuel's last complete day, inclusive
  const days = daysBetween(from, to);
  if (days < minMonthDays) return { month: from.slice(0, 7), days };

  const lyFrom = addMonths(from, -12);
  const lyTo = addMonths(from, -11);
  let soFar = 0;
  let lastYear = 0;
  let lastYearDays = Infinity;
  for (const data of present) {
    soFar += sum(costDays(data, from, to), 'totalPence');
    const ly = costDays(data, lyFrom, lyTo);
    lastYear += sum(ly, 'totalPence');
    lastYearDays = Math.min(lastYearDays, ly.filter((d) => d.hasReadings).length);
  }
  const monthDays = daysBetween(from, monthEnd);
  const projected = (soFar / days) * monthDays;
  const comparable = lastYearDays >= minLastYearDays;

  let gasVsWeatherPct = null;
  if (fuels.gas && gasFit) {
    let actual = 0;
    let expected = 0;
    let n = 0;
    for (const g of dailyGas(fuels.gas.readings, from, to)) {
      const tempC = tempByDay.get(g.day);
      if (tempC == null) continue;
      actual += g.kWh;
      expected += predictGas(gasFit, tempC);
      n += 1;
    }
    if (n >= minMonthDays && expected > 0) gasVsWeatherPct = pct(actual, expected);
  }

  return {
    month: from.slice(0, 7),
    days,
    monthDays,
    soFarPence: round(soFar),
    projectedPence: round(projected),
    lastYearPence: comparable ? round(lastYear) : null,
    changePct: comparable && lastYear > 0 ? pct(projected, lastYear) : null,
    gasVsWeatherPct,
  };
}

/**
 * Everything the Insights view shows. `electricity` / `gas`: FuelData (or
 * null) covering the last 12 complete months through today; `temps`:
 * `{ day, tempC }[]` or null (no location / fetch failed).
 */
export function analyseInsights({ electricity, gas, temps, today }) {
  const last12 = last12MonthsRange(today);
  const window = { from: addDays(today, -INSIGHT_CONSTANTS.unusualWindowDays), to: today };
  const tempByDay = new Map((temps ?? []).map((t) => [t.day, t.tempC]));

  let split = [];
  let base = null;
  let car = null;
  let elecDays = null;
  let unusual = [];
  if (electricity) {
    const slots = pricedSlots(electricity, last12.from, today);
    split = splitPriced(slots);
    const year = split.filter((s) => s.day < last12.to);
    base = alwaysOn(slots.filter((s) => s.day < last12.to));
    car = carCharging(year);
    elecDays = costDays(electricity, last12.from, last12.to);
    unusual = unusualElectricity(split, window);
    split = year;
  }

  let gasFit = null;
  let gasCost = null;
  if (gas) {
    const gasDaysAll = dailyGas(gas.readings, last12.from, today);
    const complete = new Set(gasDaysAll.map((g) => g.day));
    const year = temps ? fitYear(gasPoints(gasDaysAll, tempByDay, last12)) : null;
    gasFit = year?.fit ?? null;
    gasCost = costDays(gas, last12.from, last12.to);
    if (gasFit) {
      const resid = year.points.map((p) => p.kWh - predictGas(gasFit, p.tempC));
      const sd = Math.sqrt(resid.reduce((a, r) => a + r * r, 0) / Math.max(1, resid.length - 3));
      const recent = costDays(gas, window.from, window.to).map((d) => ({ ...d, complete: complete.has(d.day) }));
      unusual = unusual.concat(unusualGas(recent, tempByDay, gasFit, sd, window));
    }
  }

  return {
    range: last12,
    monthSoFar: monthSoFar({ fuels: { electricity, gas }, today, gasFit, tempByDay }),
    split: moneySplit({ elecDays, split, baseSlotKWh: base?.baseSlotKWh ?? null, gasCost, gasFit }),
    alwaysOn: base,
    car,
    unusual: unusual.sort((a, b) => b.extraPence - a.extraPence).slice(0, INSIGHT_CONSTANTS.maxUnusual),
    unusualWindow: window,
    gasSplit: Boolean(gasFit),
  };
}
