import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveData } from '../../db/useLiveData.js';
import { gatherEnergyConfig } from '../../db/energyData.js';
import { dispatchMutation } from '../../db/events.js';
import { createOctopusClient } from '../../api/octopus.js';
import {
  addDays,
  bucket,
  comparisonRange,
  costDays,
  currentPrices,
  gapFilledMonths,
  last12MonthsRange,
  lastCompleteDay,
  londonDay,
  monthlyDirectDebitPence,
  normaliseBalance,
  percentChange,
  periodRange,
  suggestDirectDebit,
  summarise,
} from '../../engine/energy.js';

const FUELS = ['electricity', 'gas'];

// Session cache of in-flight/settled requests (design §3): switching periods
// back and forth doesn't refetch. Keys include the account and gas units, so
// changed settings never read stale data. `refresh` clears it.
const cache = new Map();

/** Forget every cached Octopus response (the ↻ button; tests). */
export function clearEnergyCache() {
  cache.clear();
}

function cached(key, load) {
  if (!cache.has(key)) {
    const p = load();
    cache.set(key, p);
    p.catch(() => cache.delete(key)); // never cache a failure
  }
  return cache.get(key);
}

/**
 * London-day range → ISO instants for the API. London midnight is 23:00Z the
 * day before in summer and 00:00Z in winter; asking from 23:00Z the day before
 * covers both, and `costDays` drops anything outside the London days.
 */
const toInstants = ({ from, to }) => [`${addDays(from, -1)}T23:00:00Z`, `${to}T00:00:00Z`];

function computeView(fuelData, { period, anchor, range, cmp, inProgress }) {
  const fuels = {};
  const chart = new Map();
  let unsupported = false;
  for (const [fuel, { view, previous }] of Object.entries(fuelData)) {
    // A period in progress stops after this fuel's last complete day of
    // readings (data arrives late), and so does its comparison a year earlier.
    let fuelRange = range;
    let fuelCmp = cmp;
    if (inProgress) {
      const last = lastCompleteDay(view, range.from, range.to);
      fuelRange = { from: range.from, to: last ? addDays(last, 1) : range.from };
      fuelCmp = comparisonRange(period, anchor, fuelRange.to);
    }
    const days = costDays(view, fuelRange.from, fuelRange.to);
    const summary = summarise(days);
    const prev = summarise(costDays(previous, fuelCmp.from, fuelCmp.to));
    fuels[fuel] = {
      summary,
      previous: prev,
      change: prev.daysWithReadings ? percentChange(summary.totalPence, prev.totalPence) : null,
    };
    if (days.some((d) => d.unsupported)) unsupported = true;
    for (const b of bucket(days, period === 'month' ? 'day' : 'month')) {
      const row = chart.get(b.key) ?? { key: b.key, electricityPence: 0, gasPence: 0 };
      row[`${fuel === 'electricity' ? 'electricity' : 'gas'}Pence`] = b.totalPence;
      chart.set(b.key, row);
    }
  }
  const list = Object.values(fuels);
  const totalPence = list.reduce((a, f) => a + f.summary.totalPence, 0);
  const previousTotalPence = list.reduce((a, f) => a + f.previous.totalPence, 0);
  const comparable = list.length > 0 && list.every((f) => f.previous.daysWithReadings > 0);
  return {
    period,
    range,
    comparisonFrom: cmp.from,
    fuels,
    total: { totalPence, previousTotalPence, change: comparable ? percentChange(totalPence, previousTotalPence) : null },
    chart: [...chart.values()],
    inProgress,
    approximate: list.some((f) => f.summary.approximate),
    unpriced: list.some((f) => f.summary.unpriced),
    unsupported,
  };
}

function computeDirectDebit(ddFuelData, { last12, nowIso, ddBill, balance }) {
  const fuels = [];
  let last12CostPence = 0;
  for (const data of Object.values(ddFuelData)) {
    // Gap days filled with the month's daily average (design §4), the same
    // history the suggestion is projected from.
    const months = gapFilledMonths(costDays(data, last12.from, last12.to));
    last12CostPence += months.reduce((a, m) => a + m.energyPence + m.standingPence, 0);
    fuels.push({ months, prices: currentPrices(data, nowIso) });
  }
  const balancePence = balance.ok ? normaliseBalance(balance.value) : null;
  return {
    youPayPence: monthlyDirectDebitPence(ddBill),
    balancePence,
    balanceError: !balance.ok,
    last12CostPence,
    ...suggestDirectDebit({ fuels, balancePence }),
  };
}

/**
 * Everything the Energy tab shows for one month or year, fetched live from
 * Octopus (design §3–§4). `now` is injectable for tests.
 *
 * @param {{ period: 'month'|'year', anchor: string, now?: Date }} args
 */
export function useEnergyData({ period, anchor, now }) {
  const { data: config, error: configError } = useLiveData(gatherEnergyConfig, []);
  const [tick, setTick] = useState(0);
  const [state, setState] = useState({ status: 'loading', error: null, view: null, dd: null, updatedAt: null });
  const runRef = useRef(0);
  // "Now" is captured once (and again on refresh), never per render: the effect
  // depends on it, so a fresh Date each render would re-run it forever.
  const [capturedNow, setCapturedNow] = useState(() => Date.now());
  const nowMs = now ? now.getTime() : capturedNow;

  const configKey = config
    ? [config.configured, config.accountNumber, config.apiKey, config.gasUnits, config.ddBill?.id,
      config.ddBill?.amountPence, config.ddBill?.frequency, config.ddBill?.active].join('|')
    : null;

  useEffect(() => {
    if (configError) {
      // Reading the settings from the database failed: say so (Retry re-reads).
      const error = new Error("Couldn't read your Energy settings");
      error.code = 'settings';
      error.cause = configError;
      setState((s) => ({ ...s, status: 'error', error }));
      return undefined;
    }
    if (!config) return undefined;
    if (!config.configured) {
      setState({ status: 'unconfigured', error: null, view: null, dd: null, updatedAt: null });
      return undefined;
    }
    const run = ++runRef.current;
    let cancelled = false;
    setState((s) => ({ ...s, status: 'loading', error: null }));

    const nowIso = new Date(nowMs).toISOString();
    const today = londonDay(nowIso);
    const full = periodRange(period, anchor);
    const inProgress = today >= full.from && today < full.to;
    // The period in progress stops before today, like the comparison range.
    const range = inProgress ? { from: full.from, to: today } : full;
    const cmp = comparisonRange(period, anchor, today);
    const last12 = last12MonthsRange(today);
    const ddRange = { from: last12.from, to: addDays(today, 1) };

    const { accountNumber, apiKey, gasUnits } = config;
    const client = createOctopusClient({ accountNumber, apiKey, fetch: (...a) => globalThis.fetch(...a) });
    const prefix = `${accountNumber}|${apiKey}|${gasUnits}`;

    (async () => {
      const account = await cached(`${prefix}|account`, () => client.getAccount());
      const fetchRange = (fuel, r) => {
        const [fromIso, toIso] = toInstants(r);
        return cached(`${prefix}|${fuel}|${fromIso}|${toIso}`, () =>
          client.getFuelData(fuel, account[fuel], fromIso, toIso, { gasUnits }));
      };
      const present = FUELS.filter((f) => account[f]);
      const balancePromise = cached(`${prefix}|balance`, () => client.getBalanceRaw())
        .then((value) => ({ ok: true, value }), () => ({ ok: false }));

      const viewData = {};
      const ddData = {};
      await Promise.all(present.map(async (fuel) => {
        const [view, previous, dd] = await Promise.all([
          fetchRange(fuel, range), fetchRange(fuel, cmp), fetchRange(fuel, ddRange),
        ]);
        viewData[fuel] = { view, previous };
        ddData[fuel] = dd;
      }));
      const balance = await balancePromise;

      return {
        view: computeView(viewData, { period, anchor, range, cmp, inProgress }),
        dd: computeDirectDebit(ddData, { last12, nowIso, ddBill: config.ddBill, balance }),
      };
    })().then(
      ({ view, dd }) => {
        if (cancelled || run !== runRef.current) return;
        setState({ status: 'ready', error: null, view, dd, updatedAt: new Date() });
      },
      (error) => {
        if (cancelled || run !== runRef.current) return;
        setState((s) => ({ ...s, status: 'error', error }));
      }
    );

    return () => { cancelled = true; };
  }, [configKey, configError, period, anchor, tick, nowMs]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = useMemo(() => () => {
    clearEnergyCache();
    dispatchMutation(); // re-reads the settings too (live queries re-run)
    setCapturedNow(Date.now());
    setTick((t) => t + 1);
  }, []);
  return { ...state, refresh };
}
