// Tariff product picking and 48-slot London-clock price profiles for the solar
// sizing engine. Pure functions; prices are pence/kWh (value_inc_vat).

import { londonDay } from './energy.js';
import { londonSlotOfDay } from './solar.js';

const HALF_HOUR_MS = 1800000;

/** Intelligent Go off-peak window, London clock half-hours: 23:30–05:30 (end exclusive, wraps midnight). */
export const IOG_WINDOW = { startSlot: 47, endSlot: 11 };

const latest = (list) =>
  list.reduce((best, p) => (best == null || Date.parse(p.available_from) > Date.parse(best.available_from) ? p : best), null)?.code ?? null;

/** Product code for each role (latest available_from), or null — design §3.3. */
export function pickSolarProducts(products) {
  const ok = products.filter((p) => !p.is_business && !p.code.includes('-FIX-'));
  const pick = (re, direction, name) =>
    latest(ok.filter((p) => re.test(p.code) && p.direction === direction && (name == null || p.display_name === name)));
  return {
    flexible: pick(/^VAR-/, 'IMPORT', 'Flexible Octopus'),
    go: pick(/^GO-VAR-/, 'IMPORT'),
    iog: pick(/^IOG-.*-VAR-/, 'IMPORT', 'Intelligent Octopus Go'),
    fluxImport: pick(/^FLUX-IMPORT-/, 'IMPORT'),
    fluxExport: pick(/^FLUX-EXPORT-/, 'EXPORT'),
    outgoing: pick(/^OUTGOING-VAR-/, 'EXPORT'),
  };
}

/** Single-register electricity tariff code. */
export const tariffCode = (productCode, region) => `E-1R-${productCode}-${region}`;

/**
 * The rate in force at each London clock half-hour of `refDay` (48 entries),
 * or null if any slot has no rate. On 46/50-slot days slots map by slotOfDay
 * (the repeated hour takes its first occurrence; a skipped hour is read at its
 * GMT-clock instant).
 */
export function priceProfile(rates, refDay) {
  const windows = rates.map((r) => ({
    from: Date.parse(r.from),
    to: r.to == null ? Infinity : Date.parse(r.to),
    value: r.value,
  }));
  const at = (t) => windows.find((w) => w.from <= t && t < w.to)?.value ?? null;
  const out = Array(48).fill(undefined);
  const start = Date.parse(`${refDay}T00:00:00Z`) - 2 * 3600000;
  const end = start + 28 * 3600000;
  for (let t = start; t < end; t += HALF_HOUR_MS) {
    const iso = new Date(t).toISOString();
    if (londonDay(iso) !== refDay) continue;
    const i = londonSlotOfDay(iso);
    if (out[i] === undefined) out[i] = at(t);
  }
  for (let i = 0; i < 48; i++) {
    if (out[i] === undefined) out[i] = at(Date.parse(`${refDay}T00:00:00Z`) + i * HALF_HOUR_MS);
    if (out[i] == null) return null;
  }
  return out;
}

/** Intelligent Go import profile: night rate inside IOG_WINDOW, day rate elsewhere. */
export function iogPriceProfile({ dayRate, nightRate }) {
  const { startSlot, endSlot } = IOG_WINDOW;
  return Array.from({ length: 48 }, (_, i) => (i >= startSlot || i < endSlot ? nightRate : dayRate));
}

/** Assemble a tariff with its cheap/peak slot flags (copies the input arrays). */
export function buildTariff({ id, label, importPrices, exportPrices, standingPence }) {
  const imp = [...importPrices];
  const min = Math.min(...imp);
  const max = Math.max(...imp);
  return {
    id,
    label,
    importPrices: imp,
    exportPrices: [...exportPrices],
    standingPence,
    cheap: imp.map((p) => p === min && min < max),
    peak: imp.map((p) => p === max && min < max),
    gridCharge: id !== 'flexible',
    peakExport: id === 'flux',
    needsHardware: id === 'flux',
  };
}
