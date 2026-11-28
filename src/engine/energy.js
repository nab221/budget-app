/**
 * energy.js — Energy tab engine (design `specs/2026-11-28-energy-tab-design.md`).
 *
 * Pure module: no network, no DB. Turns Octopus readings and tariff rates into
 * daily cost rows, period summaries, and the suggested Direct Debit. Money
 * results are integer pence. Unit rates and standing charges are fractional
 * pence and are passed through as rates, not money.
 *
 * Days are Europe/London local dates (`yyyy-MM-dd`), whatever the machine's
 * timezone. Date arithmetic on day strings uses UTC so it is TZ-free.
 */

import { annualisedBillPence } from './spending.js';

// ── Tariff codes ────────────────────────────────────────────────────────────

/**
 * `E-1R-VAR-22-11-01-C` → { fuel: 'electricity', registers: 1,
 * product: 'VAR-22-11-01', region: 'C' }.
 * @param {string} code
 */
export function parseTariffCode(code) {
  const m = /^([EG])-(\d)R-(.+)-([A-Z])$/.exec(code);
  if (!m) throw new Error(`Unrecognised tariff code "${code}"`);
  return {
    fuel: m[1] === 'E' ? 'electricity' : 'gas',
    registers: Number(m[2]),
    product: m[3],
    region: m[4],
  };
}

/** Intelligent Octopus Go products (smart-charge pricing isn't in the rates feed). */
export function isIntelligentGo(product) {
  return /^(INTELLI|IOG)-/.test(product);
}

// ── Gas ─────────────────────────────────────────────────────────────────────

export const GAS_VOLUME_CORRECTION = 1.02264;
export const GAS_CALORIFIC_VALUE = 39.5;

/** Convert a gas volume in m³ to kWh using the formula on UK bills. */
export function m3ToKWh(m3) {
  return (m3 * GAS_VOLUME_CORRECTION * GAS_CALORIFIC_VALUE) / 3.6;
}

// ── Days and periods ────────────────────────────────────────────────────────

const LONDON_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The Europe/London calendar date of an ISO instant. */
export function londonDay(isoInstant) {
  return LONDON_DATE.format(new Date(isoInstant));
}

const pad = (n) => String(n).padStart(2, '0');

/** Add `n` days to a `yyyy-MM-dd` string (UTC arithmetic, TZ-free). */
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** First day of the month `n` months after the month of `day`. */
export function addMonths(day, n) {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  return `${yy}-${pad(mm + 1)}-01`;
}

/** Same calendar date one year earlier; 29 Feb clamps to 28 Feb. */
function yearEarlier(day) {
  const y = Number(day.slice(0, 4)) - 1;
  let rest = day.slice(4);
  if (rest === '-02-29') rest = '-02-28';
  return `${y}${rest}`;
}

/**
 * Day range of a calendar month (`'yyyy-MM'`) or year (`'yyyy'`), `to` exclusive.
 * @param {'month'|'year'} period
 * @param {string} anchor
 */
export function periodRange(period, anchor) {
  if (period === 'year') {
    const y = Number(anchor);
    return { from: `${y}-01-01`, to: `${y + 1}-01-01` };
  }
  const from = `${anchor}-01`;
  return { from, to: addMonths(from, 1) };
}

/** Step a month/year anchor by `delta` periods. */
export function shiftPeriod(period, anchor, delta) {
  if (period === 'year') return String(Number(anchor) + delta);
  return addMonths(`${anchor}-01`, delta).slice(0, 7);
}

/**
 * The same period a year earlier. When `today` falls inside the viewed period
 * (it is still in progress), the earlier range stops at the same elapsed day,
 * so a part-month is compared like-for-like.
 */
export function comparisonRange(period, anchor, today) {
  const { from, to } = periodRange(period, anchor);
  const end = today >= from && today < to ? today : to;
  // `end` is exclusive: stopping before 29 Feb means "all of February", so a
  // year earlier that is before 1 Mar — the same number of elapsed days.
  const earlierEnd = end.slice(5) === '02-29' ? `${Number(end.slice(0, 4)) - 1}-03-01` : yearEarlier(end);
  return { from: yearEarlier(from), to: earlierEnd };
}

/** Percentage change, or null when there is nothing to compare with. */
export function percentChange(current, previous) {
  if (!previous) return null;
  return ((current - previous) / previous) * 100;
}

// ── Daily costing ───────────────────────────────────────────────────────────
//
// Shapes (shared with the API client and the UI):
//   Reading   = { start: ISO instant, kWh }            (gas already in kWh)
//   Rate      = { from: ISO, to: ISO|null, value }     (pence inc VAT)
//   Agreement = { tariffCode, from: ISO, to: ISO|null }
//   FuelData  = { fuel, agreements, readings, unitRates, standingCharges }
//   DayCost   = { day, kWh, energyPence, standingPence, totalPence,
//                 hasReadings, approximate, unsupported }
//
// DayCost money is UNROUNDED pence: a standing charge of 53.35p/day must bill
// as 31 × 53.35 = 1654p a month, not 31 × 53. Everything that leaves the engine
// for display (summarise, bucket, gapFilledMonths, suggestDirectDebit) is
// rounded once, to integer pence, per period.

const inWindow = (w, t) => Date.parse(w.from) <= t && (w.to == null || t < Date.parse(w.to));

/** The rate whose [from, to) window contains `isoInstant`, or null. */
export function rateAt(rates, isoInstant) {
  const t = Date.parse(isoInstant);
  const hit = rates.find((r) => inWindow(r, t));
  return hit ? hit.value : null;
}

/**
 * A fast `t (ms) → rate value | null` lookup for many queries: windows sorted
 * by start and binary-searched (Agile publishes one rate per half-hour, so a
 * linear scan per slot is quadratic over a year).
 */
export function rateLookup(rates) {
  const sorted = rates
    .map((r) => ({ from: Date.parse(r.from), to: r.to == null ? Infinity : Date.parse(r.to), value: r.value }))
    .sort((a, b) => a.from - b.from);
  return (t) => {
    let lo = 0;
    let hi = sorted.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].from <= t) { idx = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    // The latest-starting window at or before t (published windows for one
    // tariff and payment method don't overlap).
    return idx >= 0 && t < sorted[idx].to ? sorted[idx].value : null;
  };
}

function agreementAt(agreements, isoInstant) {
  const t = Date.parse(isoInstant);
  return agreements.find((a) => inWindow(a, t)) ?? null;
}

/**
 * One cost row per London day in [from, to). The agreement and standing
 * charge for a day are looked up at noon UTC, clear of midnight rate changes.
 * Money is left unrounded here and rounded once per period downstream.
 * @param {object} data FuelData
 * @param {string} from yyyy-MM-dd
 * @param {string} to   yyyy-MM-dd (exclusive)
 */
export function costDays(data, from, to) {
  const byDay = new Map();
  for (const r of data.readings) {
    const day = londonDay(r.start);
    if (day < from || day >= to) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(r);
  }

  const unitRate = rateLookup(data.unitRates);
  const out = [];
  for (let day = from; day < to; day = addDays(day, 1)) {
    const noon = `${day}T12:00:00Z`;
    const agreement = agreementAt(data.agreements, noon);
    const tariff = agreement ? parseTariffCode(agreement.tariffCode) : null;
    const unsupported = tariff?.registers === 2;
    const standingRate = agreement ? rateAt(data.standingCharges, noon) : null;
    const standingPence = standingRate ?? 0;
    let unpriced = Boolean(agreement) && !unsupported && standingRate == null;

    const readings = unsupported ? [] : byDay.get(day) ?? [];
    let kWh = 0;
    let energy = 0;
    for (const r of readings) {
      kWh += r.kWh;
      const rate = unitRate(Date.parse(r.start));
      if (rate != null) energy += r.kWh * rate;
      else unpriced = true;
    }
    const energyPence = energy;

    out.push({
      day,
      kWh,
      energyPence,
      standingPence,
      totalPence: energyPence + standingPence,
      hasReadings: readings.length > 0,
      approximate: tariff ? isIntelligentGo(tariff.product) : false,
      unsupported,
      // A reading or standing charge with no published price: costed at zero,
      // so the total is understated — the UI says so.
      unpriced,
    });
  }
  return out;
}

/** Half-hours in a London day: 48, or 46 / 50 on the clock-change days. */
export function slotsInLondonDay(day) {
  let n = 0;
  const start = Date.parse(`${addDays(day, -1)}T22:00:00Z`);
  const end = Date.parse(`${addDays(day, 1)}T02:00:00Z`);
  for (let t = start; t < end; t += 1800000) {
    if (londonDay(new Date(t).toISOString()) === day) n += 1;
  }
  return n;
}

/**
 * The latest London day in [from, to) with every one of its half-hours (48, or
 * 46 / 50 on the clock-change days), or null. Smart-meter data
 * arrives a day or two late and the newest day is often partial, so a period
 * in progress is cut here — on both sides of the year-on-year comparison.
 */
export function lastCompleteDay(data, from, to) {
  const slots = new Map(); // day → distinct half-hour starts
  for (const r of data.readings) {
    const day = londonDay(r.start);
    if (day < from || day >= to) continue;
    if (!slots.has(day)) slots.set(day, new Set());
    slots.get(day).add(Date.parse(r.start));
  }
  let last = null;
  for (const [day, set] of slots) {
    if ((last == null || day > last) && set.size >= slotsInLondonDay(day)) last = day;
  }
  return last;
}

/** Totals (integer pence, rounded once) and coverage for a run of DayCost rows. */
export function summarise(days) {
  const s = { kWh: 0, energyPence: 0, standingPence: 0, totalPence: 0, daysWithReadings: 0, dayCount: days.length, approximate: false, unpriced: false };
  for (const d of days) {
    s.kWh += d.kWh;
    s.energyPence += d.energyPence;
    s.standingPence += d.standingPence;
    if (d.hasReadings) s.daysWithReadings += 1;
    if (d.approximate) s.approximate = true;
    if (d.unpriced) s.unpriced = true;
  }
  s.energyPence = Math.round(s.energyPence);
  s.standingPence = Math.round(s.standingPence);
  s.totalPence = s.energyPence + s.standingPence;
  return s;
}

/** Chart series: totals per day (`yyyy-MM-dd`) or per month (`yyyy-MM`). */
export function bucket(days, by) {
  const map = new Map();
  for (const d of days) {
    const key = by === 'month' ? d.day.slice(0, 7) : d.day;
    const b = map.get(key) ?? { key, energy: 0, standing: 0, kWh: 0 };
    b.energy += d.energyPence;
    b.standing += d.standingPence;
    b.kWh += d.kWh;
    map.set(key, b);
  }
  // Round energy and standing separately, exactly as `summarise` does, so a
  // month's bar always equals that month's total.
  return [...map.values()].map((b) => ({
    key: b.key,
    totalPence: Math.round(b.energy) + Math.round(b.standing),
    kWh: b.kWh,
  }));
}

// ── Last 12 months and the suggested Direct Debit ──────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;

/** The 12 complete calendar months before the month of `today`. */
export function last12MonthsRange(today) {
  return { from: addMonths(today, -12), to: addMonths(today, 0) };
}

/**
 * Per-month totals where each gap day (no readings) is filled with that
 * month's average per reading-day. A month with no readings is `missing`.
 */
export function gapFilledMonths(days) {
  const months = new Map();
  for (const d of days) {
    const key = d.day.slice(0, 7);
    const m = months.get(key) ?? { month: key, days: 0, readingDays: 0, kWh: 0, energy: 0, standingPence: 0 };
    m.days += 1;
    m.standingPence += d.standingPence;
    if (d.hasReadings) {
      m.readingDays += 1;
      m.kWh += d.kWh;
      m.energy += d.energyPence;
    }
    months.set(key, m);
  }
  return [...months.values()].map((m) => {
    const scale = m.readingDays ? m.days / m.readingDays : 0;
    return {
      month: m.month,
      kWh: m.kWh * scale,
      energyPence: Math.round(m.energy * scale),
      standingPence: Math.round(m.standingPence),
      missing: m.readingDays === 0,
    };
  });
}

/**
 * Prices to project the coming year with: today's standing charge and unit
 * rate on the current agreement. On a time-of-use tariff (the rate window
 * containing now is shorter than a day) the unit rate is the kWh-weighted
 * average paid over the last 30 days since the current agreement began.
 */
export function currentPrices(data, nowIso) {
  const agreement = agreementAt(data.agreements, nowIso);
  if (!agreement) return { unitRate: null, standingCharge: null };
  const now = Date.parse(nowIso);
  const standingCharge = rateAt(data.standingCharges, nowIso);
  const window = data.unitRates.find((r) => inWindow(r, now));
  const nowRate = window ? window.value : null;
  const timeOfUse = window && window.to != null && Date.parse(window.to) - Date.parse(window.from) < DAY_MS;
  if (!timeOfUse) return { unitRate: nowRate, standingCharge };

  const since = Math.max(now - 30 * DAY_MS, Date.parse(agreement.from));
  const unitRate = rateLookup(data.unitRates);
  let kWh = 0;
  let cost = 0;
  for (const r of data.readings) {
    const t = Date.parse(r.start);
    if (t < since || t >= now) continue;
    const rate = unitRate(t);
    if (rate == null) continue;
    kWh += r.kWh;
    cost += r.kWh * rate;
  }
  return { unitRate: kWh > 0 ? cost / kWh : nowRate, standingCharge };
}

/**
 * Suggested monthly Direct Debit: the last 12 months' usage at today's prices,
 * less the credit already held, over 12, rounded up to a whole pound.
 * Withheld — and `withheld` says why — without 12 months of readings
 * ('history'), a current price ('price') or the account balance ('balance'):
 * guessing a zero balance would skew the figure by the credit held.
 * @param {{ fuels: { months: object[], prices: { unitRate, standingCharge } }[], balancePence: number|null }} args
 */
export function suggestDirectDebit({ fuels, balancePence }) {
  const counts = fuels.map((f) => f.months.filter((m) => !m.missing).length);
  const monthsAvailable = counts.length ? Math.min(...counts) : 0;
  const priced = fuels.every((f) => f.prices.unitRate != null && f.prices.standingCharge != null);
  if (monthsAvailable < 12 || !priced) {
    return {
      projectedAnnualPence: null,
      suggestedMonthlyPence: null,
      monthsAvailable,
      withheld: monthsAvailable < 12 ? 'history' : 'price',
    };
  }
  const projected = fuels.reduce((sum, f) => {
    const kWh = f.months.reduce((a, m) => a + m.kWh, 0);
    return sum + kWh * f.prices.unitRate + 365 * f.prices.standingCharge;
  }, 0);
  const projectedAnnualPence = Math.round(projected);
  if (balancePence == null) {
    return { projectedAnnualPence, suggestedMonthlyPence: null, monthsAvailable, withheld: 'balance' };
  }
  const monthly = (projectedAnnualPence - balancePence) / 12;
  return {
    projectedAnnualPence,
    suggestedMonthlyPence: Math.max(0, Math.ceil(monthly / 100) * 100),
    monthsAvailable,
    withheld: null,
  };
}

/** Monthly equivalent of the linked Direct Debit bill (raw row, pence). */
export function monthlyDirectDebitPence(bill) {
  if (!bill || bill.active === false) return null;
  return Math.round(annualisedBillPence(bill) / 12);
}

/**
 * The ONE place the Octopus GraphQL balance sign is interpreted. Returns
 * positive = in credit. The convention isn't documented, so the owner confirms
 * it during verification (design §6); if it's the other way round, flip this
 * line and its test.
 */
export function normaliseBalance(raw) {
  return raw;
}
