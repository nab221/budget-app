import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveData } from '../../db/useLiveData.js';
import { gatherEnergyConfig } from '../../db/energyData.js';
import { settings, normaliseSolarPlan } from '../../db/settings.js';
import { dispatchMutation } from '../../db/events.js';
import { createOctopusClient } from '../../api/octopus.js';
import { createOpenMeteoClient } from '../../api/openMeteo.js';
import { addDays, last12MonthsRange, londonDay } from '../../engine/energy.js';
import { analyseInsights } from '../../engine/energy-insights.js';
import { cached, clearEnergyCache, readingsKey, toInstants } from './energyCache.js';
import { hasLocation } from './useHeatingData.js';

async function gatherInsightsConfig() {
  const [config, plan] = await Promise.all([gatherEnergyConfig(), settings.getSolarPlan()]);
  return { config, plan: normaliseSolarPlan(plan) };
}

function codedError(message, code, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

const FUELS = ['electricity', 'gas'];

/**
 * Everything the Insights view shows (insights design §3): both fuels' readings
 * and prices for the last 12 complete months through today — the same requests
 * and cache entries as the Usage view's Direct Debit check, so opening Insights
 * after Usage fetches nothing new — plus daily temperatures when a location is
 * saved. A temperature failure only drops the gas-and-weather parts.
 *
 * @param {{ now?: Date }} [args]
 */
export function useInsightsData({ now } = {}) {
  const { data: live, error: configError } = useLiveData(gatherInsightsConfig, []);
  const config = live?.config ?? null;
  const plan = live?.plan ?? null;
  const [tick, setTick] = useState(0);
  const [fetched, setFetched] = useState({ key: null, status: 'loading', error: null, data: null });
  const runRef = useRef(0);
  const [capturedNow, setCapturedNow] = useState(() => Date.now());
  const nowMs = now ? now.getTime() : capturedNow;

  const configKey = config ? [config.configured, config.accountNumber, config.apiKey, config.gasUnits].join('|') : null;
  const located = hasLocation(plan);
  const fetchKey = config?.configured
    ? [configKey, located ? plan.latitude : '', located ? plan.longitude : '', tick, nowMs].join('|')
    : null;

  useEffect(() => {
    if (!fetchKey) return undefined;
    const run = ++runRef.current;
    let cancelled = false;
    const today = londonDay(new Date(nowMs).toISOString());
    const last12 = last12MonthsRange(today);
    // Exactly the Usage view's Direct Debit range, so the cache is shared.
    const ddRange = { from: last12.from, to: addDays(today, 1) };
    const { accountNumber, apiKey, gasUnits } = config;
    const octopus = createOctopusClient({ accountNumber, apiKey, fetch: (...a) => globalThis.fetch(...a) });
    const openMeteo = createOpenMeteoClient({ fetch: (...a) => globalThis.fetch(...a) });
    const prefix = `${accountNumber}|${apiKey}|${gasUnits}`;
    const [fromIso, toIso] = toInstants(ddRange);
    const yesterday = addDays(today, -1);

    (async () => {
      const account = await cached(`${prefix}|account`, () => octopus.getAccount());
      const fuels = {};
      const tempsJob = located
        ? cached(['temperature', plan.latitude, plan.longitude, last12.from, yesterday].join('|'), () =>
          openMeteo.getDailyTemperature({ latitude: plan.latitude, longitude: plan.longitude, startDate: last12.from, endDate: yesterday }))
          .then(
            (d) => d.time.flatMap((day, i) => (Number.isFinite(d.meanC[i]) ? [{ day, tempC: d.meanC[i] }] : [])),
            (err) => {
              if (err?.name === 'AbortError') throw err;
              return 'failed';
            },
          )
        : Promise.resolve(null);
      await Promise.all(FUELS.map(async (fuel) => {
        fuels[fuel] = account[fuel]
          ? await cached(readingsKey(prefix, fuel, ddRange), () =>
            octopus.getFuelData(fuel, account[fuel], fromIso, toIso, { gasUnits }))
          : null;
      }));
      const temps = await tempsJob;
      return { today, fuels, temps };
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

  const insights = useMemo(() => {
    if (!data || (!data.fuels.electricity && !data.fuels.gas)) return null;
    return analyseInsights({
      electricity: data.fuels.electricity,
      gas: data.fuels.gas,
      temps: Array.isArray(data.temps) ? data.temps : null,
      today: data.today,
    });
  }, [data]);

  const settingsError = useMemo(
    () => (configError ? codedError("Couldn't read your Energy settings", 'settings', configError) : null),
    [configError],
  );
  const refresh = useMemo(() => () => {
    clearEnergyCache();
    dispatchMutation();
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
  else if (!current) status = 'loading';
  else if (current.status === 'error') {
    status = 'error';
    error = current.error;
  } else if (!insights) status = 'no-meters';
  else status = 'ready';

  let weather = 'ok';
  if (!located) weather = 'no-location';
  else if (data?.temps === 'failed') weather = 'failed';

  return { status, error, insights: status === 'ready' ? insights : null, weather, updatedAt: current?.updatedAt ?? null, refresh };
}
