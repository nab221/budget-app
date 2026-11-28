// Solar / battery sizing engine — pure functions, no network, no Dexie.
// Energy is kWh as floats; slot positions are Europe/London clock half-hours
// (slotOfDay 0–47; clock-change days have 46 / 50 slots).

import { londonDay, addDays } from './energy.js';

export const SOLAR_CONSTANTS = {
  performanceRatio: 0.85,
  roundTrip: 0.9, // applied on charge
  batteryPowerKW: 5,
  exportLimitKW: 3.68,
  chargerKW: 7,
  carSlotThresholdKWh: 2.5,
  degradationPerYear: 0.005,
  replacementYear: 12,
  lifetimeYears: 25,
};

const HALF_HOUR_MS = 1800000;

const LONDON_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** London clock half-hour of day (0–47) of an ISO instant: hh*2 + (mm >= 30). */
export function londonSlotOfDay(isoInstant) {
  const parts = LONDON_CLOCK.formatToParts(new Date(isoInstant));
  const hh = Number(parts.find((p) => p.type === 'hour').value);
  const mm = Number(parts.find((p) => p.type === 'minute').value);
  return hh * 2 + (mm >= 30 ? 1 : 0);
}

/** Monday = 0 … Sunday = 6 for a `yyyy-MM-dd` day (TZ-free). */
function weekdayOf(day) {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/**
 * One slot per real half-hour from London midnight of `from` to London midnight
 * of `to`, with `readings` ({ start, kWh }) laid on and gaps filled with that
 * month's average over its present readings at the same slot-of-day (a month
 * with no readings stays 0 and is not counted in `monthsWithReadings`).
 * Readings outside [from, to) are ignored.
 */
export function prepareLoad(readings, from, to) {
  const byInstant = new Map();
  for (const r of readings) byInstant.set(Date.parse(r.start), r.kWh);

  const slots = [];
  const first = Date.parse(`${addDays(from, -1)}T22:00:00Z`);
  const end = Date.parse(`${addDays(to, 1)}T02:00:00Z`);
  for (let t = first; t < end; t += HALF_HOUR_MS) {
    const start = new Date(t).toISOString();
    const day = londonDay(start);
    if (day < from) continue;
    if (day >= to) break;
    const weekday = weekdayOf(day);
    const present = byInstant.has(t);
    slots.push({
      start,
      day,
      month: day.slice(0, 7),
      slotOfDay: londonSlotOfDay(start),
      weekday,
      weekKey: addDays(day, -weekday),
      kWh: present ? byInstant.get(t) : 0,
      present,
    });
  }

  const sums = new Map(); // `${month}|${slotOfDay}` → { total, n }
  const months = new Set();
  for (const s of slots) {
    if (!s.present) continue;
    months.add(s.month);
    const key = `${s.month}|${s.slotOfDay}`;
    const acc = sums.get(key) || { total: 0, n: 0 };
    acc.total += s.kWh;
    acc.n += 1;
    sums.set(key, acc);
  }

  const out = slots.map(({ present, ...s }) => {
    if (present) return s;
    const acc = sums.get(`${s.month}|${s.slotOfDay}`);
    return acc ? { ...s, kWh: acc.total / acc.n } : s;
  });
  return { slots: out, monthsWithReadings: months.size };
}

function median(values) {
  if (values.length === 0) return 0;
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * Split car charging from house load. A slot over the car threshold is a car
 * slot: its car kWh is the slot minus the house's median load for that
 * (month, slot-of-day) over the non-car slots, floored at 0.
 */
export function splitCar(slots) {
  const limit = SOLAR_CONSTANTS.carSlotThresholdKWh;
  const groups = new Map();
  for (const s of slots) {
    if (s.kWh > limit) continue;
    const key = `${s.month}|${s.slotOfDay}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s.kWh);
  }
  const medians = new Map();
  for (const [key, values] of groups) medians.set(key, median(values));

  let carKWh = 0;
  const out = slots.map((s) => {
    if (s.kWh <= limit) return { ...s, house: s.kWh, car: 0 };
    const house = Math.min(s.kWh, medians.get(`${s.month}|${s.slotOfDay}`) ?? 0);
    const car = s.kWh - house;
    carKWh += car;
    return { ...s, house, car };
  });
  return { slots: out, carKWh };
}

/** Panel facing → Open-Meteo azimuth (degrees from south, east negative). */
export const FACING_AZIMUTH = { S: 0, SE: -45, SW: 45, E: -90, W: 90 };

/**
 * kWh per kWp for each slot, aligned index-for-index with `slots`.
 * Open-Meteo radiation at hour T (timezone=GMT) is the mean of the preceding
 * hour [T-1h, T), so it feeds the slots starting at T-1h and T-30m:
 * kWh = gti/1000 × performance ratio × 0.5 h. Missing hours / null gti → 0.
 */
export function solarPerKwp(hourly, slots) {
  const byStart = new Map();
  hourly.time.forEach((t, i) => {
    const gti = hourly.gti[i];
    const kwh = gti == null || Number.isNaN(gti) ? 0 : (gti / 1000) * SOLAR_CONSTANTS.performanceRatio * 0.5;
    const end = Date.parse(`${t}:00Z`);
    byStart.set(end - 2 * HALF_HOUR_MS, kwh);
    byStart.set(end - HALF_HOUR_MS, kwh);
  });
  const out = new Float64Array(slots.length);
  slots.forEach((s, i) => {
    out[i] = byStart.get(Date.parse(s.start)) ?? 0;
  });
  return out;
}

/** Years of history the typical-year correction averages over (design §12). */
export const TYPICAL_YEAR_YEARS = 10;

const HOUR_MS = 2 * HALF_HOUR_MS;

/** A month counts toward the correction only with at least 28 days of hourly data. */
const FULL_MONTH_HOURS = 28 * 24;

/**
 * Open-Meteo hourly tilted irradiance → kWh/m² per calendar month ('01'–'12'),
 * counting only months with at least 28 days of data (a request's edges carry a
 * stray hour or day of the month before). Hour label T is the mean of [T−1h, T),
 * so it counts in the month of T−1h (UTC). With `byYear`, keys are 'yyyy-MM'.
 */
export function monthlySunlight(hourly, { byYear = false } = {}) {
  const months = new Map();
  hourly.time.forEach((t, i) => {
    const gti = hourly.gti[i];
    const key = new Date(Date.parse(`${t}:00Z`) - HOUR_MS).toISOString().slice(0, 7);
    const m = months.get(key) ?? { kwh: 0, hours: 0 };
    m.kwh += gti == null || Number.isNaN(gti) ? 0 : gti / 1000;
    m.hours += 1;
    months.set(key, m);
  });
  const totals = new Map();
  for (const [key, m] of months) {
    if (m.hours < FULL_MONTH_HOURS) continue;
    const k = byYear ? key : key.slice(5, 7);
    totals.set(k, (totals.get(k) ?? 0) + m.kwh);
  }
  return totals;
}

/**
 * Monthly factors that move the replay year's sunlight to a typical year:
 * factor = (mean of that month over the history years present) ÷ (this year's
 * month), or 1 when either is missing or this year's month is 0. `sunnierPct`
 * compares this year with the typical year over the months both have.
 * @returns {{ factors: Record<string, number>, sunnierPct: number|null }}
 */
export function typicalYearFactors({ history, current }) {
  const sums = new Map();
  for (const [key, kwh] of monthlySunlight(history, { byYear: true })) {
    const mm = key.slice(5, 7);
    const s = sums.get(mm) ?? { total: 0, years: 0 };
    s.total += kwh;
    s.years += 1;
    sums.set(mm, s);
  }
  const factors = {};
  let nowTotal = 0;
  let typicalTotal = 0;
  for (const [mm, kwh] of monthlySunlight(current)) {
    const s = sums.get(mm);
    const typical = s ? s.total / s.years : null;
    if (typical != null && kwh > 0) {
      factors[mm] = typical / kwh;
      nowTotal += kwh;
      typicalTotal += typical;
    } else factors[mm] = 1;
  }
  const sunnierPct = typicalTotal > 0 ? Math.round((nowTotal / typicalTotal - 1) * 100) : null;
  return { factors, sunnierPct };
}

/** `solar` (aligned with `slots`) with each slot scaled by its London month's factor. */
export function scaleSolar(solar, slots, factors) {
  const out = new Float64Array(solar.length);
  for (let i = 0; i < solar.length; i++) out[i] = solar[i] * (factors[slots[i].month.slice(5, 7)] ?? 1);
  return out;
}

/** Evening-reserve window for Flux: London 19:00–02:00 (slots 38–47 and 0–3). */
const isEveningSlot = (slotOfDay) => slotOfDay >= 38 || slotOfDay <= 3;

/**
 * Grid kWh for the car in each slot of one week (aligned with `week`), after
 * solar has covered `solarCovered` of it — design §6.5.
 * gridCharge tariffs: the remaining `pool` spread evenly over the week's cheap
 * slots, ≤ `chargerSlot` each; overflow carries to later cheap slots, then to
 * the week's other slots in order. Otherwise: the car stays where it happened,
 * minus the solar-covered kWh taken from the latest car slots first.
 */
function weekCarFromGrid(week, tariff, pool, solarCovered, chargerSlot) {
  const out = new Float64Array(week.length);
  if (!tariff.gridCharge) {
    let covered = solarCovered;
    for (let k = week.length - 1; k >= 0; k--) {
      const take = Math.min(week[k].car, covered);
      covered -= take;
      out[k] = week[k].car - take;
    }
    return out;
  }
  if (pool <= 0) return out;
  const cheap = [];
  const other = [];
  week.forEach((s, k) => (tariff.cheap[s.slotOfDay] ? cheap : other).push(k));
  const share = cheap.length ? pool / cheap.length : 0;
  let carry = cheap.length ? 0 : pool;
  for (const k of cheap) {
    const want = share + carry;
    out[k] = Math.min(want, chargerSlot);
    carry = want - out[k];
  }
  for (const k of other) {
    if (carry <= 0) break;
    out[k] = Math.min(carry, chargerSlot);
    carry -= out[k];
  }
  // Only reachable if the car used more than the charger could deliver all week.
  if (carry > 0) out[week.length - 1] += carry;
  return out;
}

/**
 * Simulate one scenario over `slots` (SplitSlot[]) — design §6.3–§6.5.
 * `solar` is kWh per kWp aligned with `slots`; `carHomeDays` are weekdays
 * (Mon = 0) when solar may charge the car. The battery starts empty and never
 * feeds the car. Money is accumulated in fractional pence and rounded once
 * (and once per month row).
 */
export function simulate({ slots, solar, kwp, batteryKwh, tariff, carHomeDays }) {
  const eff = SOLAR_CONSTANTS.roundTrip;
  const batteryPower = SOLAR_CONSTANTS.batteryPowerKW * 0.5;
  const exportSlot = SOLAR_CONSTANTS.exportLimitKW * 0.5;
  const chargerSlot = SOLAR_CONSTANTS.chargerKW * 0.5;
  const cap = batteryKwh;
  const homeDays = new Set(carHomeDays);

  // Pre-pass: per-month day count, average daily solar surplus and evening load.
  const pre = new Map(); // month → { days: Set, surplus, evening }
  slots.forEach((s, i) => {
    if (!pre.has(s.month)) pre.set(s.month, { days: new Set(), surplus: 0, evening: 0 });
    const m = pre.get(s.month);
    m.days.add(s.day);
    m.surplus += Math.max(0, solar[i] * kwp - s.house);
    if (isEveningSlot(s.slotOfDay)) m.evening += s.house;
  });
  const target = new Map();
  const eveningReserve = new Map();
  for (const [month, m] of pre) {
    target.set(month, Math.max(0, cap - m.surplus / m.days.size));
    eveningReserve.set(month, m.evening / m.days.size);
  }

  const t = {
    importKWh: 0, exportKWh: 0, clippedKWh: 0, solarKWh: 0,
    solarToHouseKWh: 0, solarToBatteryKWh: 0, solarToCarKWh: 0,
    importP: 0, exportP: 0, houseKWh: 0, carKWh: 0,
  };
  const months = new Map(); // month → row accumulator, in slot order
  for (const month of pre.keys()) {
    months.set(month, { month, importKWh: 0, exportKWh: 0, solarKWh: 0, selfUseKWh: 0, importP: 0, exportP: 0 });
  }
  const addImport = (s, kWh) => {
    if (kWh <= 0) return;
    const p = kWh * tariff.importPrices[s.slotOfDay];
    const m = months.get(s.month);
    t.importKWh += kWh;
    t.importP += p;
    m.importKWh += kWh;
    m.importP += p;
  };
  const addExport = (s, kWh) => {
    if (kWh <= 0) return;
    const p = kWh * tariff.exportPrices[s.slotOfDay];
    const m = months.get(s.month);
    t.exportKWh += kWh;
    t.exportP += p;
    m.exportKWh += kWh;
    m.exportP += p;
  };

  let soc = 0;
  for (let start = 0; start < slots.length; ) {
    let end = start;
    while (end < slots.length && slots[end].weekKey === slots[start].weekKey) end++;

    let pool = 0;
    for (let i = start; i < end; i++) pool += slots[i].car;
    let weekSolarToCar = 0;

    for (let i = start; i < end; i++) {
      const s = slots[i];
      const m = months.get(s.month);
      let S = solar[i] * kwp;
      let H = s.house;
      t.solarKWh += S;
      m.solarKWh += S;
      t.houseKWh += s.house;
      t.carKWh += s.car;

      // 1. solar → house
      const use = Math.min(S, H);
      S -= use;
      H -= use;
      // 2. solar → battery (90% applied on the way in)
      const charge = Math.min(S, batteryPower, (cap - soc) / eff);
      soc += charge * eff;
      S -= charge;
      // 3. solar → car, on home days, from the week's pool
      let toCar = 0;
      if (homeDays.has(s.weekday)) {
        toCar = Math.min(S, chargerSlot, pool);
        pool -= toCar;
        S -= toCar;
      }
      // 4. export, capped; the rest is clipped
      let exp = Math.min(S, exportSlot);
      t.clippedKWh += S - exp;

      t.solarToHouseKWh += use;
      t.solarToBatteryKWh += charge;
      t.solarToCarKWh += toCar;
      m.selfUseKWh += use + charge + toCar;
      weekSolarToCar += toCar;

      if (tariff.gridCharge && tariff.cheap[s.slotOfDay]) {
        // 5 kW is per slot: grid charge shares it with this slot's solar charge.
        const g = Math.min(batteryPower - charge, Math.max(0, target.get(s.month) - soc) / eff);
        soc += g * eff;
        addImport(s, g + H); // no discharge in the cheap window
      } else {
        const d = Math.min(H, soc, batteryPower);
        soc -= d;
        addImport(s, H - d);
        // Peak export only when the battery isn't charging from solar this slot,
        // and within the 5 kW left after discharging to the house.
        if (tariff.peakExport && tariff.peak[s.slotOfDay] && charge === 0) {
          const e = Math.min(Math.max(0, soc - eveningReserve.get(s.month)), batteryPower - d, exportSlot - exp);
          soc -= e;
          exp += e;
        }
      }
      addExport(s, exp);
    }

    // Car from the grid, after the week's solar pass.
    const week = slots.slice(start, end);
    const grid = weekCarFromGrid(week, tariff, pool, weekSolarToCar, chargerSlot);
    week.forEach((s, k) => addImport(s, grid[k]));

    start = end;
  }

  const allDays = new Set(slots.map((s) => s.day)).size;
  const standingP = tariff.standingPence * allDays;
  const load = t.houseKWh + t.carKWh;
  return {
    costPence: Math.round(t.importP - t.exportP + standingP),
    importKWh: t.importKWh,
    exportKWh: t.exportKWh,
    clippedKWh: t.clippedKWh,
    solarKWh: t.solarKWh,
    solarToHouseKWh: t.solarToHouseKWh,
    solarToBatteryKWh: t.solarToBatteryKWh,
    solarToCarKWh: t.solarToCarKWh,
    importPence: Math.round(t.importP),
    exportPence: Math.round(t.exportP),
    standingPence: Math.round(standingP),
    yieldKWhPerKwp: kwp > 0 ? t.solarKWh / kwp : null,
    selfSufficiency: load > 0 ? 1 - t.importKWh / load : 0,
    months: [...months.values()].map((m) => ({
      month: m.month,
      importKWh: m.importKWh,
      exportKWh: m.exportKWh,
      solarKWh: m.solarKWh,
      selfUseKWh: m.selfUseKWh,
      costPence: Math.round(m.importP - m.exportP + tariff.standingPence * pre.get(m.month).days.size),
    })),
  };
}
