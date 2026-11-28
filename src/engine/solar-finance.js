// Solar / battery sizing engine — scenario grid, costs, payback and NPV.
// Pure functions; money is integer pence.

import { SOLAR_CONSTANTS, simulate } from './solar.js';

export const TYPICAL_PRICES_PENCE = {
  panelsFixed: 100000,
  panelsPerKwp: 150000,
  batteryFixed: 100000,
  batteryPerKwh: 35000,
  replacementPerKwh: 35000,
  replacementFixed: 100000,
};

export const BATTERY_SIZES = [0, 5, 10, 15];

const halfUp = (x) => Math.floor(x * 2 + 0.5) / 2;

/** Panel rows: 0 plus up to five sizes evenly spaced 2..maxKwp, rounded to 0.5. */
export function panelSizes(maxKwp) {
  if (!(maxKwp > 0)) return [0];
  if (maxKwp < 2) {
    const s = Math.floor(maxKwp * 2) / 2;
    return s > 0 ? [0, s] : [0];
  }
  const cap = Math.floor(maxKwp * 2) / 2; // rounding must never exceed the roof
  const sizes = new Set();
  for (let i = 0; i < 5; i++) sizes.add(Math.min(cap, halfUp(2 + (i * (maxKwp - 2)) / 4)));
  return [0, ...[...sizes].filter((s) => s > 0)];
}

export function typicalCostPence(kwp, batteryKwh) {
  const p = TYPICAL_PRICES_PENCE;
  let cost = 0;
  if (kwp > 0) cost += p.panelsFixed + kwp * p.panelsPerKwp;
  if (batteryKwh > 0) cost += p.batteryFixed + batteryKwh * p.batteryPerKwh;
  return Math.round(cost);
}

export function replacementPence(kwp, batteryKwh) {
  if (!(kwp > 0) && !(batteryKwh > 0)) return 0;
  const p = TYPICAL_PRICES_PENCE;
  return Math.round(batteryKwh * p.replacementPerKwh + p.replacementFixed);
}

/** Payback (first year the running total stays >= 0 through the lifetime) and NPV — design §7. */
export function financials({ costPence, replacementPence: replacement, annualSavingPence, savingsRatePct, degradation = SOLAR_CONSTANTS.degradationPerYear }) {
  const years = SOLAR_CONSTANTS.lifetimeYears;
  const rYear = SOLAR_CONSTANTS.replacementYear;
  const r = savingsRatePct / 100;
  let running = -costPence;
  let npv = -costPence - replacement / (1 + r) ** rYear;
  let payback = null;
  for (let y = 1; y <= years; y++) {
    const saving = annualSavingPence * (1 - degradation) ** (y - 1);
    running += saving - (y === rYear ? replacement : 0);
    npv += saving / (1 + r) ** y;
    if (running >= 0) {
      if (payback === null) payback = y;
    } else {
      payback = null;
    }
  }
  return { paybackYears: annualSavingPence > 0 ? payback : null, npvPence: Math.round(npv) };
}

const REFERENCE_ORDER = ['flexible', 'go', 'iog'];

/**
 * Run the whole grid + quotes model — see the plan's SolarModel shape.
 * `currentTariff` (optional Tariff|null): the account's current agreement when it
 * isn't one of the four in `tariffs` (e.g. a fixed tariff). If given and not
 * needsHardware it is used for the "Today" cost (0/0); otherwise Today uses
 * `tariffs[currentTariffId]`. It never takes part in the reference choice.
 */
export function runSolarModel({
  slots, solar, tariffs, currentTariffId, currentTariff = null, maxKwp, batterySizes = BATTERY_SIZES, carHomeDays, savingsRatePct, quotes = [],
}) {
  const sizes = panelSizes(maxKwp);
  const cache = new Map();
  const sim = (tariff, kwp, batteryKwh) => {
    const key = `${tariff.id}|${kwp}|${batteryKwh}`;
    if (!cache.has(key)) cache.set(key, simulate({ slots, solar, kwp, batteryKwh, tariff, carHomeDays }));
    return cache.get(key);
  };

  let carKWhPerYear = 0;
  let houseKWh = 0;
  for (const s of slots) {
    carKWhPerYear += s.car;
    houseKWh += s.house;
  }
  const carShare = carKWhPerYear + houseKWh > 0 ? carKWhPerYear / (carKWhPerYear + houseKWh) : 0;
  let yieldKWhPerKwp = 0;
  for (let i = 0; i < solar.length; i++) yieldKWhPerKwp += solar[i];

  const ids = ['flexible', 'go', 'iog', 'flux'];
  const avail = (id) => tariffs[id] ?? null;

  // Reference: cheapest 0/0 among flexible, go, iog; ties -> current tariff, then list order.
  let freeSwitch = null;
  let refId = null;
  for (const id of REFERENCE_ORDER) {
    const t = avail(id);
    if (!t) continue;
    const cost = sim(t, 0, 0).costPence;
    if (refId === null || cost < freeSwitch.costPence || (cost === freeSwitch.costPence && id === currentTariffId)) {
      refId = id;
      freeSwitch = { tariffId: id, costPence: cost };
    }
  }
  if (freeSwitch) {
    const cur = currentTariff && !currentTariff.needsHardware
      ? currentTariff
      : REFERENCE_ORDER.includes(currentTariffId) ? avail(currentTariffId) : null;
    freeSwitch.todayCostPence = cur ? sim(cur, 0, 0).costPence : null;
    freeSwitch.savingVsTodayPence = cur ? freeSwitch.todayCostPence - freeSwitch.costPence : null;
  }

  const makeCell = (tariff, kwp, batteryKwh, cost, replacement, isReference) => {
    if (tariff.needsHardware && (kwp === 0 || batteryKwh === 0)) {
      return { eligible: false, isReference: false, costPence: null, replacementPence: null, annualSavingPence: null, paybackYears: null, npvPence: null, result: null };
    }
    const result = sim(tariff, kwp, batteryKwh);
    const annualSavingPence = freeSwitch.costPence - result.costPence;
    const fin = financials({ costPence: cost, replacementPence: replacement, annualSavingPence, savingsRatePct });
    return { eligible: true, isReference, costPence: cost, replacementPence: replacement, annualSavingPence, ...fin, result };
  };

  const grid = {};
  const quoteRows = quotes.map((q) => ({ label: q.label, kwp: q.kwp, batteryKwh: q.batteryKwh, pricePence: q.pricePence, cells: {} }));
  let best = null;
  let bestNpv = -Infinity;
  const consider = (cell, candidate) => {
    if (cell.eligible && cell.npvPence > bestNpv) {
      bestNpv = cell.npvPence;
      best = candidate;
    }
  };

  for (const id of ids) {
    const tariff = avail(id);
    if (!tariff || !freeSwitch) {
      grid[id] = 'unavailable';
      continue;
    }
    grid[id] = sizes.map((kwp) =>
      batterySizes.map((batteryKwh) => {
        const zero = kwp === 0 && batteryKwh === 0;
        const cell = makeCell(tariff, kwp, batteryKwh, typicalCostPence(kwp, batteryKwh), replacementPence(kwp, batteryKwh), zero && id === refId);
        if (!zero) consider(cell, { tariffId: id, kwp, batteryKwh, source: 'grid' });
        return cell;
      }),
    );
  }

  quoteRows.forEach((row, index) => {
    for (const id of ids) {
      const tariff = avail(id);
      if (!tariff || !freeSwitch) {
        row.cells[id] = 'unavailable';
        continue;
      }
      const cell = makeCell(tariff, row.kwp, row.batteryKwh, row.pricePence, replacementPence(row.kwp, row.batteryKwh), false);
      row.cells[id] = cell;
      consider(cell, { tariffId: id, kwp: row.kwp, batteryKwh: row.batteryKwh, source: 'quote', label: row.label, index });
    }
  });

  return { freeSwitch, panelSizes: sizes, batterySizes, grid, quotes: quoteRows, best, carKWhPerYear, carShare, yieldKWhPerKwp };
}
