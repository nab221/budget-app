import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveData } from '../../db/useLiveData.js';
import { gatherEnergyConfig } from '../../db/energyData.js';
import { settings, normaliseSolarPlan } from '../../db/settings.js';
import { dispatchMutation } from '../../db/events.js';
import { createOctopusClient } from '../../api/octopus.js';
import { createOpenMeteoClient, OpenMeteoError } from '../../api/openMeteo.js';
import { addDays, londonDay } from '../../engine/energy.js';
import { analyseHeating, dailyGas, heatingRanges } from '../../engine/heating.js';
import { cached, clearEnergyCache, readingsKey, toInstants } from './energyCache.js';

async function gatherHeatingConfig() {
  const [config, plan] = await Promise.all([gatherEnergyConfig(), settings.getSolarPlan()]);
  return { config, plan: normaliseSolarPlan(plan) };
}

function codedError(message, code, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

const MIN_HISTORY_DAYS = 5 * 365;

export const hasLocation = (plan) => Boolean(plan && plan.latitude != null && plan.longitude != null);

/**
 * Everything the Heating view shows (heating design §3–4): 24 complete months
 * of gas readings, London-day mean temperatures from 10 years before them to
 * their end, and the analysis over both. The location is the solar plan's;
 * `saveLocation` writes it there. `now` is injectable for tests.
 *
 * @param {{ now?: Date }} [args]
 */
export function useHeatingData({ now } = {}) {
  const { data: live, error: configError } = useLiveData(gatherHeatingConfig, []);
  const config = live?.config ?? null;
  const plan = live?.plan ?? null;
  const [tick, setTick] = useState(0);
  const [fetched, setFetched] = useState({ key: null, status: 'loading', error: null, data: null });
  const runRef = useRef(0);
  // Captured once (and again on refresh), never per render — see useEnergyData.
  const [capturedNow, setCapturedNow] = useState(() => Date.now());
  const nowMs = now ? now.getTime() : capturedNow;

  const configKey = config ? [config.configured, config.accountNumber, config.apiKey, config.gasUnits].join('|') : null;
  const ready = Boolean(config?.configured) && hasLocation(plan);
  const fetchKey = ready ? [configKey, plan.latitude, plan.longitude, tick, nowMs].join('|') : null;

  useEffect(() => {
    if (!fetchKey) return undefined;
    const run = ++runRef.current;
    let cancelled = false;
    // No AbortController: requests live in the shared session cache (see useSolarData).
    const today = londonDay(new Date(nowMs).toISOString());
    const ranges = heatingRanges(today);
    const gasRange = { from: ranges.previous.from, to: ranges.current.to };
    const { accountNumber, apiKey, gasUnits } = config;
    const { latitude, longitude } = plan;
    const octopus = createOctopusClient({ accountNumber, apiKey, fetch: (...a) => globalThis.fetch(...a) });
    const openMeteo = createOpenMeteoClient({ fetch: (...a) => globalThis.fetch(...a) });
    const prefix = `${accountNumber}|${apiKey}|${gasUnits}`;
    const lastDay = addDays(ranges.current.to, -1);

    (async () => {
      const account = await cached(`${prefix}|account`, () => octopus.getAccount());
      if (!account.gas) return { noGas: true, ranges };
      const [fromIso, toIso] = toInstants(gasRange);
      const [readings, daily] = await Promise.all([
        // Readings only: the analysis needs no rates (a separate key from the Usage view's FuelData).
        cached(`${readingsKey(prefix, 'gas', gasRange)}|readings`, () =>
          octopus.getConsumption('gas', account.gas, fromIso, toIso, { gasUnits })),
        cached(['temperature', latitude, longitude, ranges.history.from, lastDay].join('|'), () =>
          openMeteo.getDailyTemperature({ latitude, longitude, startDate: ranges.history.from, endDate: lastDay })),
      ]);
      const temps = [];
      daily.time.forEach((day, i) => {
        const tempC = daily.meanC[i];
        if (Number.isFinite(tempC)) temps.push({ day, tempC });
      });
      // The 10-year history is the typical weather; the analysis can't run without most of it.
      if (temps.filter((t) => t.day < ranges.history.to).length < MIN_HISTORY_DAYS) {
        throw new OpenMeteoError('http', 'too little temperature history', 'temperature');
      }
      return { noGas: false, ranges, gasDays: dailyGas(readings, gasRange.from, gasRange.to), temps };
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

  const analysis = useMemo(
    () => (data && !data.noGas ? analyseHeating({ gasDays: data.gasDays, temps: data.temps, ranges: data.ranges }) : null),
    [data],
  );

  const settingsError = useMemo(
    () => (configError ? codedError("Couldn't read your Energy settings", 'settings', configError) : null),
    [configError],
  );

  const saveLocation = useMemo(
    () => ({ latitude, longitude }) => settings.setSolarPlan({ ...(plan ?? {}), latitude, longitude }),
    [plan],
  );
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
  else if (!hasLocation(plan)) status = 'needs-location';
  else if (!current) status = 'loading';
  else if (current.status === 'error') {
    status = 'error';
    error = current.error;
  } else if (data.noGas) status = 'no-gas';
  else if (!analysis.current.fit) status = 'insufficient';
  else status = 'ready';

  return {
    status,
    error,
    analysis: status === 'ready' ? analysis : null,
    coverage: analysis
      ? {
        days: analysis.current.days,
        coldDays: analysis.current.coldDays,
        warmDays: analysis.current.warmDays,
        reason: analysis.current.reason,
      }
      : null,
    updatedAt: current?.updatedAt ?? null,
    plan,
    saveLocation,
    refresh,
  };
}
