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
