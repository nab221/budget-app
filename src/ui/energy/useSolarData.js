import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveData } from '../../db/useLiveData.js';
import { gatherEnergyConfig } from '../../db/energyData.js';
import { settings, normaliseSolarPlan } from '../../db/settings.js';
import { dispatchMutation } from '../../db/events.js';
import { createOctopusClient, OctopusError } from '../../api/octopus.js';
import { createOpenMeteoClient } from '../../api/openMeteo.js';
import { addDays, last12MonthsRange, londonDay, parseTariffCode } from '../../engine/energy.js';
import {
  FACING_AZIMUTH, TYPICAL_YEAR_YEARS, prepareLoad, scaleSolar, solarPerKwp, splitCar, typicalYearFactors,
} from '../../engine/solar.js';
import { buildTariff, iogPriceProfile, pickSolarProducts, priceProfile, tariffCode } from '../../engine/solar-tariffs.js';
import { runSolarModel } from '../../engine/solar-finance.js';
import { cached, clearEnergyCache, readingsKey, toInstants } from './energyCache.js';

const HOUR_MS = 3600000;

// Solar design §3: the fetched data's sources. Prices are today's, so their
// cache keys carry today's date; none of this is persisted.

/** The exact instant of London midnight starting `day` (BST: 23:00Z the day before). */
function londonMidnight(day) {
  const bst = `${addDays(day, -1)}T23:00:00Z`;
  return londonDay(bst) === day ? bst : `${day}T00:00:00Z`;
}

/** Today's rate windows → the rate in force at `t` (ms), or null. */
const rateAt = (rates, t) => rates.find((r) => Date.parse(r.from) <= t && t < Date.parse(r.to))?.value ?? null;

// A tariff that can't be priced (404, bad data) is just unavailable. Network,
// auth and other HTTP errors (5xx, 429) fail the whole load, so it isn't cached
// and Retry shows.
const unpricedOnNotFound = (err) => {
  if (err instanceof OctopusError && err.code === 'http' && err.status === 404) return null;
  throw err;
};

/** Today's 48-slot unit-rate profile and standing charge (at noon) for one tariff code. */
function todaysPrices(client, code, today, { standing = true } = {}) {
  const fromIso = londonMidnight(today);
  const toIso = londonMidnight(addDays(today, 1));
  const noon = Date.parse(fromIso) + 12 * HOUR_MS;
  return Promise.all([
    client.getTariffRates(code, 'standard-unit-rates', fromIso, toIso),
    standing ? client.getTariffRates(code, 'standing-charges', fromIso, toIso) : [],
  ]).then(
    ([unit, charges]) => ({ prices: priceProfile(unit, today), standingPence: rateAt(charges, noon) }),
    unpricedOnNotFound,
  );
}

/** Intelligent Go from its product detail (it publishes no standard-unit-rates). */
async function iogFromDetail(client, product, region) {
  const detail = await client.getProductDetail(product).catch(unpricedOnNotFound);
  const dd = detail?.four_rate_ev_electricity_tariffs?.[`_${region}`]?.direct_debit_monthly;
  const dayRate = dd?.day_unit_rate_inc_vat;
  const nightRate = dd?.night_unit_rate_inc_vat;
  if (!Number.isFinite(dayRate) || !Number.isFinite(nightRate)) return null;
  const standing = dd.standing_charge_inc_vat;
  return { prices: iogPriceProfile({ dayRate, nightRate }), standingPence: Number.isFinite(standing) ? standing : null };
}

const ROLES = [
  { id: 'flexible', label: 'Flexible', product: 'flexible', exportProduct: 'outgoing' },
  { id: 'go', label: 'Go', product: 'go', exportProduct: 'outgoing' },
  { id: 'iog', label: 'Intelligent Go', product: 'iog', exportProduct: 'outgoing' },
  { id: 'flux', label: 'Flux', product: 'fluxImport', exportProduct: 'fluxExport' },
];

/** The four tariffs at today's prices for a region (null for any that can't be priced). */
async function loadRoleTariffs(client, region, today) {
  const picked = pickSolarProducts(await client.getProducts());
  const exports = {};
  await Promise.all(['outgoing', 'fluxExport'].map(async (key) => {
    exports[key] = picked[key]
      ? (await todaysPrices(client, tariffCode(picked[key], region), today, { standing: false }))?.prices ?? null
      : null;
  }));
  const tariffs = {};
  await Promise.all(ROLES.map(async ({ id, label, product, exportProduct }) => {
    tariffs[id] = null;
    const code = picked[product];
    const exportPrices = exports[exportProduct];
    if (!code || !exportPrices) return;
    let imp = await todaysPrices(client, tariffCode(code, region), today);
    if (id === 'iog' && !imp?.prices) {
      const fallback = await iogFromDetail(client, code, region);
      if (fallback) imp = { prices: fallback.prices, standingPence: imp?.standingPence ?? fallback.standingPence };
    }
    if (!imp?.prices || imp.standingPence == null) return;
    tariffs[id] = buildTariff({ id, label, importPrices: imp.prices, exportPrices, standingPence: imp.standingPence });
  }));
  return { picked, tariffs };
}

/** The account's current agreement when it isn't one of the four: its own prices, no export. */
async function loadCurrentTariff(client, code, today) {
  const imp = await todaysPrices(client, code, today);
  if (!imp?.prices || imp.standingPence == null) return null;
  return {
    ...buildTariff({ id: 'current', label: 'Your current tariff', importPrices: imp.prices, exportPrices: Array(48).fill(0), standingPence: imp.standingPence }),
    gridCharge: false, // Today: the car charges when it actually did.
  };
}

/** The agreement in force at `nowIso`, else the latest. */
function currentAgreement(agreements, nowIso) {
  const now = Date.parse(nowIso);
  const live = agreements.find((a) => Date.parse(a.from) <= now && (a.to == null || Date.parse(a.to) > now));
  if (live) return live;
  return [...agreements].sort((a, b) => Date.parse(b.from) - Date.parse(a.from))[0] ?? null;
}

function parseOrNull(code) {
  try {
    return parseTariffCode(code);
  } catch {
    return null;
  }
}

const planComplete = (plan) => Boolean(plan && plan.latitude != null && plan.longitude != null && plan.maxKwp != null);

async function gatherSolarConfig() {
  const [config, plan] = await Promise.all([gatherEnergyConfig(), settings.getSolarPlan()]);
  return { config, plan: normaliseSolarPlan(plan) };
}

function codedError(message, code, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

/**
 * The replay year's solar per kWp moved to a typical year (design §12), with
 * what the view says about it. Without history, this year's solar unchanged.
 */
function typicalSolar(actual, slots, hourly, history) {
  let actualYield = 0;
  for (let i = 0; i < actual.length; i++) actualYield += actual[i];
  if (!history) return { solar: actual, weather: { typical: false, sunnierPct: null, actualYieldKWhPerKwp: actualYield } };
  const { factors, sunnierPct } = typicalYearFactors({ history, current: hourly });
  return {
    solar: scaleSolar(actual, slots, factors),
    weather: { typical: true, sunnierPct, actualYieldKWhPerKwp: actualYield },
  };
}

/**
 * Everything the Solar view shows (solar design §3, §5): the last 12 complete
 * months of electricity readings (shared with the Usage view's cache), the
 * roof's modelled sunlight, today's prices on the four tariffs, and the model
 * run over them. Editing quotes, the savings rate, the car's home days or the
 * roof size re-runs the model without refetching; only the location, pitch or
 * facing refetch the weather. `now` is injectable for tests.
 *
 * @param {{ now?: Date }} [args]
 */
export function useSolarData({ now } = {}) {
  const { data: live, error: configError } = useLiveData(gatherSolarConfig, []);
  const config = live?.config ?? null;
  const plan = live?.plan ?? null;
  const [tick, setTick] = useState(0);
  const [fetched, setFetched] = useState({ key: null, status: 'loading', error: null, data: null });
  const runRef = useRef(0);
  // Captured once (and again on refresh), never per render — see useEnergyData.
  const [capturedNow, setCapturedNow] = useState(() => Date.now());
  const nowMs = now ? now.getTime() : capturedNow;

  const configKey = config ? [config.configured, config.accountNumber, config.apiKey, config.gasUnits].join('|') : null;
  const ready = Boolean(config?.configured) && planComplete(plan);
  const weatherKey = ready ? [plan.latitude, plan.longitude, plan.pitchDeg, plan.facing].join('|') : null;
  const fetchKey = ready ? [configKey, weatherKey, tick, nowMs].join('|') : null;

  useEffect(() => {
    if (!fetchKey) return undefined;
    const run = ++runRef.current;
    let cancelled = false;
    // No AbortController: every request lives in the shared session cache, and
    // aborting one would fail it for the Usage view too. Stale runs are dropped.
    const nowIso = new Date(nowMs).toISOString();
    const today = londonDay(nowIso);
    const last12 = last12MonthsRange(today);
    const ddRange = { from: last12.from, to: addDays(today, 1) };
    const { accountNumber, apiKey, gasUnits } = config;
    const { latitude, longitude, pitchDeg, facing } = plan;
    const octopus = createOctopusClient({ accountNumber, apiKey, fetch: (...a) => globalThis.fetch(...a) });
    const openMeteo = createOpenMeteoClient({ fetch: (...a) => globalThis.fetch(...a) });
    const prefix = `${accountNumber}|${apiKey}|${gasUnits}`;

    (async () => {
      const account = await cached(`${prefix}|account`, () => octopus.getAccount());
      const meter = account.electricity;
      if (!meter) return { range: last12, monthsWithReadings: 0 };
      const [fromIso, toIso] = toInstants(ddRange);
      const fuelData = await cached(readingsKey(prefix, 'electricity', ddRange), () =>
        octopus.getFuelData('electricity', meter, fromIso, toIso, { gasUnits }));
      const load = prepareLoad(fuelData.readings, last12.from, last12.to);
      if (load.monthsWithReadings < 12) return { range: last12, monthsWithReadings: load.monthsWithReadings };
      const { slots } = splitCar(load.slots);

      const agreement = currentAgreement(meter.agreements, nowIso);
      const current = agreement ? parseOrNull(agreement.tariffCode) : null;
      const azimuth = FACING_AZIMUTH[facing];
      const startDate = addDays(last12.from, -1);
      // Design §12: the replay year's sunlight is moved to a typical year using
      // the 10 years before it. A failed history fetch falls back to this year.
      const historyStart = `${Number(last12.from.slice(0, 4)) - TYPICAL_YEAR_YEARS}${last12.from.slice(4)}`;
      const historyEnd = addDays(last12.from, -1);
      const [hourly, history, roles] = await Promise.all([
        cached(['weather', latitude, longitude, pitchDeg, azimuth, startDate, last12.to].join('|'), () =>
          openMeteo.getHourly({ latitude, longitude, tilt: pitchDeg, azimuth, startDate, endDate: last12.to })),
        cached(['weather-history', latitude, longitude, pitchDeg, azimuth, historyStart, historyEnd].join('|'), () =>
          openMeteo.getHourly({ latitude, longitude, tilt: pitchDeg, azimuth, startDate: historyStart, endDate: historyEnd }))
          .catch((err) => {
            if (err?.name === 'AbortError') throw err;
            return null;
          }),
        current
          ? cached(`solar-tariffs|${current.region}|${today}`, () => loadRoleTariffs(octopus, current.region, today))
          : { picked: {}, tariffs: { flexible: null, go: null, iog: null, flux: null } },
      ]);
      const role = current && ROLES.find((r) => roles.picked[r.product] === current.product);
      const currentTariff = current && !role && current.registers === 1
        ? await cached(`solar-current|${agreement.tariffCode}|${today}`, () => loadCurrentTariff(octopus, agreement.tariffCode, today))
        : null;
      return {
        range: last12,
        monthsWithReadings: load.monthsWithReadings,
        slots,
        ...typicalSolar(solarPerKwp(hourly, slots), slots, hourly, history),
        tariffs: roles.tariffs,
        currentTariffId: role ? role.id : null,
        currentTariff,
      };
    })().then(
      (data) => {
        if (cancelled || run !== runRef.current) return;
        setFetched({ key: fetchKey, status: 'ready', error: null, data, updatedAt: new Date() });
      },
      (error) => {
        if (cancelled || run !== runRef.current) return;
        setFetched({ key: fetchKey, status: 'error', error, data: null });
      },
    );
    return () => { cancelled = true; };
  }, [fetchKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = fetched.key === fetchKey ? fetched : null;
  const data = current?.data ?? null;
  const runnable = Boolean(data?.slots) && data.monthsWithReadings >= 12;
  const maxKwp = plan?.maxKwp ?? null;
  const savingsRatePct = plan?.savingsRatePct ?? null;
  const daysKey = JSON.stringify(plan?.carHomeDays ?? []);
  const quotesKey = JSON.stringify(plan?.quotes ?? []);

  const model = useMemo(() => {
    if (!runnable) return null;
    return runSolarModel({
      slots: data.slots,
      solar: data.solar,
      tariffs: data.tariffs,
      currentTariffId: data.currentTariffId,
      currentTariff: data.currentTariff,
      maxKwp,
      carHomeDays: JSON.parse(daysKey),
      savingsRatePct,
      quotes: JSON.parse(quotesKey),
    });
  }, [runnable, data, maxKwp, daysKey, savingsRatePct, quotesKey]);

  // Stable across renders, so consumers can depend on `error`.
  const settingsError = useMemo(
    () => (configError ? codedError("Couldn't read your Energy settings", 'settings', configError) : null),
    [configError],
  );
  const pricesError = useMemo(
    () => (model && model.freeSwitch === null ? codedError("Couldn't fetch Octopus tariff prices", 'prices') : null),
    [model],
  );

  const savePlan = useMemo(() => (next) => settings.setSolarPlan(next), []);
  const refresh = useMemo(() => () => {
    clearEnergyCache();
    dispatchMutation(); // re-reads the settings too
    setCapturedNow(Date.now());
    setTick((t) => t + 1);
  }, []);

  let status;
  let error = null;
  if (settingsError) {
    status = 'error';
    error = settingsError;
  } else if (!live) status = 'loading';
  else if (!config.configured) status = 'unconfigured';
  else if (!planComplete(plan)) status = 'needs-plan';
  else if (!current) status = 'loading';
  else if (current.status === 'error') {
    status = 'error';
    error = current.error;
  } else if (data.monthsWithReadings < 12) status = 'insufficient';
  else if (pricesError) {
    status = 'error';
    error = pricesError;
  } else status = 'ready';

  return {
    status,
    error,
    model: status === 'ready' ? model : null,
    monthsWithReadings: data?.monthsWithReadings ?? null,
    range: data?.range ?? null,
    weather: data?.weather ?? null,
    updatedAt: current?.updatedAt ?? null,
    plan,
    savePlan,
    refresh,
  };
}
