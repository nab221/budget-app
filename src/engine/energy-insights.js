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

/**
 * Car vs house per slot (solar engine's split), with pence. A charge's first
 * and last half-hours are usually partial (under the 2.5 kWh threshold), so a
 * half-hour right next to a car half-hour also counts its excess over the
 * house's usual for that month and half-hour as car.
 */
function splitPriced(slots) {
  const split = splitCar(slots).slots;
  const groups = new Map();
  for (const s of split) {
    if (s.car > 0) continue;
    const key = `${s.month}|${s.slotOfDay}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s.kWh);
  }
  const usual = new Map([...groups].map(([k, v]) => [k, median(v)]));
  const adjacent = (i, j) => split[j]?.car > 0 && Math.abs(Date.parse(split[j].start) - Date.parse(split[i].start)) === 1800000;
  const out = split.map((s, i) => {
    if (s.car > 0 || !(adjacent(i, i - 1) || adjacent(i, i + 1))) return s;
    const house = Math.min(s.kWh, usual.get(`${s.month}|${s.slotOfDay}`) ?? s.kWh);
    return { ...s, house, car: s.kWh - house };
  });
  return out.map((s) => ({ ...s, carPence: s.car * (s.rate ?? 0), housePence: s.house * (s.rate ?? 0) }));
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
  let pricedCarKWh = 0;
  let pricedHouseKWh = 0;
  for (const s of split) {
    carKWh += s.car;
    carPence += s.carPence;
    houseKWh += s.house;
    housePence += s.housePence;
    if (s.rate != null) {
      pricedCarKWh += s.car;
      pricedHouseKWh += s.house;
    }
    const m = months.get(s.month) ?? { month: s.month, kWh: 0, pence: 0 };
    m.kWh += s.car;
    m.pence += s.carPence;
    months.set(s.month, m);
  }
  return {
    kWh: carKWh,
    pence: round(carPence),
    // Averages over priced half-hours only (unpriced ones are costed at 0).
    carPencePerKWh: pricedCarKWh > 0 ? carPence / pricedCarKWh : null,
    housePencePerKWh: pricedHouseKWh > 0 ? housePence / pricedHouseKWh : null,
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
 * A fuel's month cost with gap days filled: energy per day with readings ×
 * the month's days, plus the standing charges of `standingDays` days.
 */
function filledMonth(days, monthDays) {
  const withReadings = days.filter((d) => d.hasReadings).length;
  const energy = sum(days, 'energyPence');
  const standingPerDay = days.length ? sum(days, 'standingPence') / days.length : 0;
  return { withReadings, pence: withReadings ? (energy / withReadings) * monthDays + standingPerDay * monthDays : null };
}

/**
 * This month so far (design §4): each fuel up to its own last complete day
 * (a fuel with none this month is left out and named in `missingFuels`); the
 * days shown are the earliest of those. Projection and last year's month are
 * gap-filled per fuel (energy per day with readings × the month's days, plus
 * standing charges); last year needs ≥ `minLastYearDays` days with readings
 * for every fuel included. With a fit, gas against this month's weather.
 */
export function monthSoFar({ fuels, today, gasFit, tempByDay }) {
  const { minMonthDays, minLastYearDays } = INSIGHT_CONSTANTS;
  const from = addMonths(today, 0);
  const month = from.slice(0, 7);
  const monthDays = daysBetween(from, addMonths(today, 1));
  const lyFrom = addMonths(from, -12);
  const lyDays = daysBetween(lyFrom, addMonths(from, -11));

  const included = [];
  const missingFuels = [];
  for (const [fuel, data] of Object.entries(fuels)) {
    if (!data) continue;
    const end = lastCompleteDay(data, from, today);
    if (end == null) missingFuels.push(fuel);
    else included.push({ fuel, data, to: addDays(end, 1) });
  }
  if (included.length === 0) return { month, days: 0, missingFuels };
  const days = Math.min(...included.map((f) => daysBetween(from, f.to)));
  if (days < minMonthDays) return { month, days, missingFuels };

  let soFar = 0;
  let projected = 0;
  let lastYear = 0;
  let comparable = true;
  for (const f of included) {
    const now = costDays(f.data, from, f.to);
    soFar += sum(costDays(f.data, from, addDays(from, days)), 'totalPence');
    projected += filledMonth(now, monthDays).pence ?? 0;
    const ly = filledMonth(costDays(f.data, lyFrom, addMonths(from, -11)), lyDays);
    if (ly.withReadings < minLastYearDays) comparable = false;
    else lastYear += ly.pence;
  }

  let gasVsWeatherPct = null;
  const gas = included.find((f) => f.fuel === 'gas');
  if (gas && gasFit) {
    let actual = 0;
    let expected = 0;
    let n = 0;
    for (const g of dailyGas(gas.data.readings, from, gas.to)) {
      const tempC = tempByDay.get(g.day);
      if (tempC == null) continue;
      actual += g.kWh;
      expected += predictGas(gasFit, tempC);
      n += 1;
    }
    if (n >= minMonthDays && expected > 0) gasVsWeatherPct = pct(actual, expected);
  }

  return {
    month,
    days,
    monthDays,
    missingFuels,
    soFarPence: round(soFar),
    projectedPence: round(projected),
    lastYearPence: comparable ? round(lastYear) : null,
    changePct: comparable && lastYear > 0 ? pct(projected, lastYear) : null,
    gasVsWeatherPct,
  };
}

/** The fewest days with readings among the fuels present, of the period's days. */
function coverageOf(fuelDays) {
  const present = fuelDays.filter(Boolean);
  if (present.length === 0) return null;
  return {
    days: present[0].length,
    withReadings: Math.min(...present.map((d) => d.filter((x) => x.hasReadings).length)),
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
  const caveats = { approximate: false, unpriced: false, unsupported: false };
  const note = (days) => {
    for (const d of days) {
      if (d.approximate && d.hasReadings) caveats.approximate = true;
      if (d.unpriced) caveats.unpriced = true;
      if (d.unsupported) caveats.unsupported = true;
    }
  };
  if (electricity) {
    // Economy 7 days are left out everywhere, as `costDays` leaves them out of the bill.
    const elecAll = costDays(electricity, last12.from, today);
    note(elecAll);
    const unsupported = new Set(elecAll.filter((d) => d.unsupported).map((d) => d.day));
    const slots = pricedSlots(electricity, last12.from, today).filter((s) => !unsupported.has(s.day));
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
  let gasFitReason = null;
  if (gas) {
    const gasDaysAll = dailyGas(gas.readings, last12.from, today);
    const complete = new Set(gasDaysAll.map((g) => g.day));
    const year = temps ? fitYear(gasPoints(gasDaysAll, tempByDay, last12)) : null;
    gasFit = year?.fit ?? null;
    gasFitReason = year ? year.reason : 'no-temps';
    gasCost = costDays(gas, last12.from, last12.to);
    note(gasCost);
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
    hasElectricity: Boolean(electricity),
    hasGas: Boolean(gas),
    gasSplit: Boolean(gasFit),
    gasFitReason, // null (fitted), 'no-temps', 'coverage' or 'no-pattern'; null without gas
    caveats,
    coverage: coverageOf([elecDays, gasCost]),
  };
}
