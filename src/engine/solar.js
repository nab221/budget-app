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
