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
  return { from: yearEarlier(from), to: yearEarlier(end) };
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
function rateLookup(rates) {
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
 * Energy and standing charge are each rounded to whole pence per day.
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
    const standingPence = agreement ? Math.round(rateAt(data.standingCharges, noon) ?? 0) : 0;

    const readings = unsupported ? [] : byDay.get(day) ?? [];
    let kWh = 0;
    let energy = 0;
    for (const r of readings) {
      kWh += r.kWh;
      const rate = unitRate(Date.parse(r.start));
      if (rate != null) energy += r.kWh * rate;
    }
    const energyPence = Math.round(energy);

    out.push({
      day,
      kWh,
      energyPence,
      standingPence,
      totalPence: energyPence + standingPence,
      hasReadings: readings.length > 0,
      approximate: tariff ? isIntelligentGo(tariff.product) : false,
      unsupported,
    });
  }
  return out;
}

/** Totals and coverage for a run of DayCost rows. */
export function summarise(days) {
  const s = { kWh: 0, energyPence: 0, standingPence: 0, totalPence: 0, daysWithReadings: 0, dayCount: days.length, approximate: false };
  for (const d of days) {
    s.kWh += d.kWh;
    s.energyPence += d.energyPence;
    s.standingPence += d.standingPence;
    s.totalPence += d.totalPence;
    if (d.hasReadings) s.daysWithReadings += 1;
    if (d.approximate) s.approximate = true;
  }
  return s;
}

/** Chart series: totals per day (`yyyy-MM-dd`) or per month (`yyyy-MM`). */
export function bucket(days, by) {
  const map = new Map();
  for (const d of days) {
    const key = by === 'month' ? d.day.slice(0, 7) : d.day;
    const b = map.get(key) ?? { key, totalPence: 0, kWh: 0 };
    b.totalPence += d.totalPence;
    b.kWh += d.kWh;
    map.set(key, b);
  }
  return [...map.values()];
}
