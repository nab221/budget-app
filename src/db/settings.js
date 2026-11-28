/**
 * Typed settings helper over the `settings` key/value table.
 *
 * Storage: each setting is one row `{ key, value }`. Pence values are stored as
 * **integer pence** (raw — the settings table is not a money-entity repository,
 * so there is no pounds-at-rest translation on the raw getters). Convenience
 * getters/setters suffixed `Pounds` bridge to the pounds-at-the-edge convention
 * used by the entity repositories.
 *
 * Every setter dispatches `db:mutated` so the React layer re-reads.
 */

import { db } from './schema.js';
import { toPence, fromPence } from '../engine/currency.js';
import { dispatchMutation } from './events.js';

/** The Expenses tab's view switch values, in display order. */
export const EXPENSES_VIEWS = ['cards', 'table', 'by-date'];

export const SETTINGS_DEFAULTS = {
  currentBalancePence: null,
  balanceAsOf: null,
  safetyBufferPence: 20000, // £200
  everydaySpendPence: 0,
  payoffStrategy: 'avalanche',
  payoffExtraPence: 0,
  theme: 'system',
  privacyMode: false,
  lastExportAt: null,
  // Mileage claim tracker (amendment 2026-08-02 (h)). The employer rate is
  // pence PER MILE (not a money total), used only to prefill a new trip's
  // reimbursement; 0 means "employer pays nothing". The marginal rate turns a
  // shortfall into what the claim is actually worth as a refund.
  mileageEmployerRatePence: 0,
  mileageMarginalRate: 0.4,
  // Expenses tab view (design 2026-09-12): 'cards' | 'table' | 'by-date'.
  expensesView: 'cards',
  // Energy tab (design 2026-11-28). The API key is a credential stored on
  // this Mac only — it travels inside JSON backups (spec §8: unencrypted).
  octopusAccountNumber: null,
  octopusApiKey: null,
  energyDirectDebitBillId: null, // a recurringBills id
  energyGasUnits: 'm3', // 'm3' (SMETS2) | 'kWh' (SMETS1)
  // Solar sizing plan (design 2026-11-28 §4); null until first saved.
  solarPlan: null,
};

const SOLAR_FACINGS = ['S', 'SE', 'SW', 'E', 'W'];
const SOLAR_DEFAULT_DAYS = [0, 2, 4, 5, 6];

// Coerce to a finite number within [min, max] (optionally min exclusive),
// otherwise the fallback. Blank/null never count as 0.
function numIn(v, min, max, fallback, minExclusive = false) {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n > max) return fallback;
  if (minExclusive ? n <= min : n < min) return fallback;
  return n;
}

// Always returns a full plan (defaults filled) or null for a non-object; the
// UI decides "needs a plan" from the null lat/long/maxKwp.
export function normaliseSolarPlan(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return null;
  const carHomeDays = Array.isArray(plan.carHomeDays)
    ? [...new Set(plan.carHomeDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
        .sort((a, b) => a - b)
    : SOLAR_DEFAULT_DAYS;
  const quotes = (Array.isArray(plan.quotes) ? plan.quotes : []).flatMap((q) => {
    if (!q || typeof q !== 'object') return [];
    const kwp = Number(q.kwp);
    const batteryKwh = Number(q.batteryKwh);
    const pricePence = Math.round(Number(q.pricePence));
    if (!Number.isFinite(kwp) || !Number.isFinite(batteryKwh) || kwp < 0 || batteryKwh < 0) return [];
    if (kwp === 0 && batteryKwh === 0) return [];
    if (!Number.isInteger(pricePence) || pricePence <= 0) return [];
    return [{ kwp, batteryKwh, pricePence, label: String(q.label ?? '').trim().slice(0, 60) }];
  });
  return {
    latitude: numIn(plan.latitude, -90, 90, null),
    longitude: numIn(plan.longitude, -180, 180, null),
    facing: SOLAR_FACINGS.includes(plan.facing) ? plan.facing : 'S',
    pitchDeg: numIn(plan.pitchDeg, 0, 90, 35),
    maxKwp: numIn(plan.maxKwp, 0, 50, null, true),
    carHomeDays,
    savingsRatePct: numIn(plan.savingsRatePct, 0, 20, 4),
    quotes,
  };
}

const trimOrNull = (s) => {
  const t = String(s ?? '').trim();
  return t === '' ? null : t;
};

/**
 * Raw getter: returns the stored value, or the documented default when unset.
 * @param {string} key
 */
export async function getSetting(key) {
  const row = await db.settings.get(key);
  if (row === undefined || row === null) {
    return key in SETTINGS_DEFAULTS ? SETTINGS_DEFAULTS[key] : undefined;
  }
  return row.value;
}

/**
 * Raw setter: stores the value verbatim and signals a mutation.
 * @param {string} key
 * @param {*} value
 */
export async function setSetting(key, value) {
  await db.settings.put({ key, value });
  dispatchMutation();
}

/** Read every known setting, applying defaults. */
export async function getAllSettings() {
  const out = {};
  for (const key of Object.keys(SETTINGS_DEFAULTS)) {
    out[key] = await getSetting(key);
  }
  return out;
}

// ── Typed convenience (pence at rest; pounds bridges) ──────────────────────

export const settings = {
  // Safety buffer
  getSafetyBufferPence: () => getSetting('safetyBufferPence'),
  setSafetyBufferPence: (pence) => setSetting('safetyBufferPence', pence),
  getSafetyBufferPounds: async () => fromPence(await getSetting('safetyBufferPence')),
  setSafetyBufferPounds: (pounds) => setSetting('safetyBufferPence', toPence(pounds)),

  // Everyday spend allowance
  getEverydaySpendPence: () => getSetting('everydaySpendPence'),
  setEverydaySpendPence: (pence) => setSetting('everydaySpendPence', pence),
  getEverydaySpendPounds: async () => fromPence(await getSetting('everydaySpendPence')),
  setEverydaySpendPounds: (pounds) => setSetting('everydaySpendPence', toPence(pounds)),

  // Payoff strategy + extra
  getPayoffStrategy: () => getSetting('payoffStrategy'),
  setPayoffStrategy: (strategy) => setSetting('payoffStrategy', strategy),
  getPayoffExtraPence: () => getSetting('payoffExtraPence'),
  setPayoffExtraPence: (pence) => setSetting('payoffExtraPence', pence),
  getPayoffExtraPounds: async () => fromPence(await getSetting('payoffExtraPence')),
  setPayoffExtraPounds: (pounds) => setSetting('payoffExtraPence', toPence(pounds)),

  // Current balance anchor (spec §4.1)
  getCurrentBalancePence: () => getSetting('currentBalancePence'),
  setCurrentBalancePence: (pence) => setSetting('currentBalancePence', pence),
  getCurrentBalancePounds: async () => {
    const p = await getSetting('currentBalancePence');
    return p === null ? null : fromPence(p);
  },
  setCurrentBalancePounds: (pounds) => setSetting('currentBalancePence', toPence(pounds)),
  getBalanceAsOf: () => getSetting('balanceAsOf'),
  setBalanceAsOf: (date) => setSetting('balanceAsOf', date),

  // UI prefs
  getTheme: () => getSetting('theme'),
  setTheme: (theme) => setSetting('theme', theme),
  getPrivacyMode: () => getSetting('privacyMode'),
  setPrivacyMode: (on) => setSetting('privacyMode', !!on),

  // Mileage claim tracker. `mileageEmployerRatePence` is pence per mile, so
  // there is deliberately no `Pounds` bridge — it is a rate, not an amount.
  getMileageEmployerRatePence: () => getSetting('mileageEmployerRatePence'),
  setMileageEmployerRatePence: (pencePerMile) =>
    setSetting('mileageEmployerRatePence', Math.max(0, Math.round(Number(pencePerMile) || 0))),
  getMileageMarginalRate: () => getSetting('mileageMarginalRate'),
  // Clamped to 0–1: a rate outside that would make `computeRelief` report a
  // refund bigger than the claim, or a negative one.
  setMileageMarginalRate: (rate) =>
    setSetting('mileageMarginalRate', Math.min(1, Math.max(0, Number(rate) || 0))),

  // Energy tab (design 2026-11-28).
  getOctopusAccountNumber: () => getSetting('octopusAccountNumber'),
  setOctopusAccountNumber: (s) => setSetting('octopusAccountNumber', trimOrNull(s)?.toUpperCase() ?? null),
  getOctopusApiKey: () => getSetting('octopusApiKey'),
  setOctopusApiKey: (s) => setSetting('octopusApiKey', trimOrNull(s)),
  getEnergyDirectDebitBillId: () => getSetting('energyDirectDebitBillId'),
  setEnergyDirectDebitBillId: (id) => setSetting('energyDirectDebitBillId', id ?? null),
  getEnergyGasUnits: () => getSetting('energyGasUnits'),
  setEnergyGasUnits: (units) => setSetting('energyGasUnits', units === 'kWh' ? 'kWh' : 'm3'),

  // Solar sizing plan (design 2026-11-28 §4).
  getSolarPlan: () => getSetting('solarPlan'),
  setSolarPlan: (plan) => setSetting('solarPlan', normaliseSolarPlan(plan)),

  // Expenses tab view. Anything outside EXPENSES_VIEWS is stored as 'cards'
  // so a stale or hand-edited value can never blank the tab.
  getExpensesView: () => getSetting('expensesView'),
  setExpensesView: (view) =>
    setSetting('expensesView', EXPENSES_VIEWS.includes(view) ? view : 'cards'),

  // Backup bookkeeping
  getLastExportAt: () => getSetting('lastExportAt'),
  setLastExportAt: (iso) => setSetting('lastExportAt', iso),
};

export default settings;
