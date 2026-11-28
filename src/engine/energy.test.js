import { describe, it, expect } from 'vitest';
import {
  parseTariffCode,
  isIntelligentGo,
  m3ToKWh,
  londonDay,
  periodRange,
  shiftPeriod,
  comparisonRange,
  percentChange,
  rateAt,
  costDays,
  summarise,
  bucket,
  last12MonthsRange,
  gapFilledMonths,
  currentPrices,
  suggestDirectDebit,
  monthlyDirectDebitPence,
  normaliseBalance,
  lastCompleteDay,
} from './energy.js';

describe('parseTariffCode', () => {
  it('splits a single-register electricity tariff code', () => {
    expect(parseTariffCode('E-1R-VAR-22-11-01-C')).toEqual({
      fuel: 'electricity',
      registers: 1,
      product: 'VAR-22-11-01',
      region: 'C',
    });
  });

  it('recognises gas tariffs', () => {
    expect(parseTariffCode('G-1R-VAR-22-11-01-C').fuel).toBe('gas');
  });

  it('reads the register count (Economy 7 is 2)', () => {
    expect(parseTariffCode('E-2R-VAR-22-11-01-A').registers).toBe(2);
  });

  it('keeps hyphenated product codes whole', () => {
    expect(parseTariffCode('E-1R-INTELLI-VAR-22-10-14-C').product).toBe('INTELLI-VAR-22-10-14');
  });
});

describe('isIntelligentGo', () => {
  it('matches Intelligent Octopus Go products', () => {
    expect(isIntelligentGo('INTELLI-VAR-22-10-14')).toBe(true);
    expect(isIntelligentGo('IOG-SMB-VAR-26-11-04')).toBe(true);
  });

  it('does not match Flexible Octopus', () => {
    expect(isIntelligentGo('VAR-22-11-01')).toBe(false);
  });
});

describe('m3ToKWh', () => {
  it('applies the UK bill formula with CV 39.5', () => {
    expect(m3ToKWh(100)).toBeCloseTo(1122.06, 2);
  });
});

describe('londonDay', () => {
  it('uses BST in summer (23:00Z is the next London day)', () => {
    expect(londonDay('2026-06-30T23:00:00Z')).toBe('2026-07-01');
  });

  it('uses GMT in winter', () => {
    expect(londonDay('2026-12-31T23:30:00Z')).toBe('2026-12-31');
  });

  it('accepts offset timestamps as Octopus returns them', () => {
    expect(londonDay('2026-07-01T00:00:00+01:00')).toBe('2026-07-01');
  });
});

describe('periodRange / shiftPeriod', () => {
  it('gives a month as [first, first of next)', () => {
    expect(periodRange('month', '2026-10')).toEqual({ from: '2026-10-01', to: '2026-11-01' });
    expect(periodRange('month', '2026-12')).toEqual({ from: '2026-12-01', to: '2027-01-01' });
  });

  it('gives a calendar year', () => {
    expect(periodRange('year', '2026')).toEqual({ from: '2026-01-01', to: '2027-01-01' });
  });

  it('shifts months across a year boundary and years', () => {
    expect(shiftPeriod('month', '2026-01', -1)).toBe('2025-12');
    expect(shiftPeriod('month', '2026-12', 1)).toBe('2027-01');
    expect(shiftPeriod('year', '2026', 1)).toBe('2027');
  });
});

describe('comparisonRange', () => {
  it('uses the whole same month last year for a finished month', () => {
    expect(comparisonRange('month', '2026-10', '2026-11-28')).toEqual({ from: '2025-10-01', to: '2025-11-01' });
  });

  it('truncates to the elapsed days for the month in progress', () => {
    expect(comparisonRange('month', '2026-11', '2026-11-28')).toEqual({ from: '2025-11-01', to: '2025-11-28' });
  });

  it('truncates the year in progress', () => {
    expect(comparisonRange('year', '2026', '2026-11-28')).toEqual({ from: '2025-01-01', to: '2025-11-28' });
  });

  it('keeps the same elapsed days across a leap day (exclusive 29 Feb end → 1 Mar)', () => {
    expect(comparisonRange('month', '2028-02', '2028-02-29')).toEqual({ from: '2027-02-01', to: '2027-03-01' });
  });
});

describe('percentChange', () => {
  it('returns the percentage change', () => {
    expect(percentChange(110, 100)).toBeCloseTo(10);
  });

  it('is null when there is nothing to compare with', () => {
    expect(percentChange(5, 0)).toBeNull();
    expect(percentChange(5, null)).toBeNull();
  });
});

// ── Task 2: daily costing ───────────────────────────────────────────────────

const FLEX_E = 'E-1R-VAR-22-11-01-C';

/** `count` half-hour readings of `kWh` each, starting at ISO instant `start`. */
function slots(start, count, kWh) {
  const t0 = Date.parse(start);
  return Array.from({ length: count }, (_, i) => ({
    start: new Date(t0 + i * 30 * 60 * 1000).toISOString(),
    kWh,
  }));
}

/** A FuelData with one open-ended agreement and flat rates. */
function flat({ readings = [], rate = 24.5, standing = 53.35, tariffCode = FLEX_E, from = '2020-01-01T00:00:00Z' } = {}) {
  return {
    fuel: 'electricity',
    agreements: [{ tariffCode, from, to: null }],
    readings,
    unitRates: [{ from, to: null, value: rate }],
    standingCharges: [{ from, to: null, value: standing }],
  };
}

describe('rateAt', () => {
  const rates = [
    { from: '2026-09-30T23:00:00Z', to: null, value: 26.5956 },
    { from: '2026-06-30T23:00:00Z', to: '2026-09-30T23:00:00Z', value: 26.3473 },
  ];
  it('finds the rate whose window contains the instant', () => {
    expect(rateAt(rates, '2026-09-30T22:30:00Z')).toBe(26.3473);
    expect(rateAt(rates, '2026-09-30T23:00:00Z')).toBe(26.5956);
  });
  it('is null outside every window', () => {
    expect(rateAt(rates, '2026-01-01T00:00:00Z')).toBeNull();
  });
});

describe('costDays', () => {
  it('costs a flat day: energy and standing charge, unrounded', () => {
    // London 10 Nov is GMT, so the day starts at 00:00Z.
    const data = flat({ readings: slots('2026-11-10T00:00:00Z', 48, 0.5) });
    expect(costDays(data, '2026-11-10', '2026-11-11')).toEqual([
      { day: '2026-11-10', kWh: 24, energyPence: 588, standingPence: 53.35, totalPence: 641.35, hasReadings: true, approximate: false, unsupported: false, unpriced: false },
    ]);
  });

  it('prices each slot at the rate in force at that moment', () => {
    const data = flat({ readings: [...slots('2026-09-30T22:30:00Z', 1, 10), ...slots('2026-09-30T23:00:00Z', 1, 10)] });
    data.unitRates = [
      { from: '2026-09-30T23:00:00Z', to: null, value: 30 },
      { from: '2020-01-01T00:00:00Z', to: '2026-09-30T23:00:00Z', value: 20 },
    ];
    const [sep30, oct1] = costDays(data, '2026-09-30', '2026-10-02');
    expect(sep30.energyPence).toBe(200);
    expect(oct1.energyPence).toBe(300);
  });

  it('charges the standing charge on a day with no readings', () => {
    const [day] = costDays(flat(), '2026-11-10', '2026-11-11');
    expect(day).toMatchObject({ kWh: 0, energyPence: 0, standingPence: 53.35, totalPence: 53.35, hasReadings: false });
  });

  it('charges nothing on a day outside every agreement', () => {
    const [day] = costDays(flat({ from: '2026-12-01T00:00:00Z' }), '2026-11-10', '2026-11-11');
    expect(day).toMatchObject({ standingPence: 0, totalPence: 0 });
  });

  it('keeps all 50 half-hours of the autumn clock-change day on that day', () => {
    // London 25 Oct 2026 runs from 24 Oct 23:00Z (BST) to 26 Oct 00:00Z (GMT).
    const data = flat({ readings: slots('2026-10-24T23:00:00Z', 50, 1) });
    expect(costDays(data, '2026-10-24', '2026-10-27').map((d) => d.kWh)).toEqual([0, 50, 0]);
  });

  it('keeps all 46 half-hours of the spring clock-change day on that day', () => {
    // London 29 Mar 2026 runs from 00:00Z (GMT) to 23:00Z (BST).
    const data = flat({ readings: slots('2026-03-29T00:00:00Z', 46, 1) });
    expect(costDays(data, '2026-03-28', '2026-03-31').map((d) => d.kWh)).toEqual([0, 46, 0]);
  });

  it('marks Intelligent Octopus Go days approximate', () => {
    const data = flat({ readings: slots('2026-11-10T00:00:00Z', 2, 1), tariffCode: 'E-1R-INTELLI-VAR-22-10-14-C' });
    expect(costDays(data, '2026-11-10', '2026-11-11')[0].approximate).toBe(true);
  });

  it('treats Economy 7 days as unsupported gap days', () => {
    const data = flat({ readings: slots('2026-11-10T00:00:00Z', 48, 1), tariffCode: 'E-2R-VAR-22-11-01-C' });
    expect(costDays(data, '2026-11-10', '2026-11-11')[0]).toMatchObject({
      unsupported: true, hasReadings: false, energyPence: 0,
    });
  });

  it('counts kWh but no cost for a slot with no unit rate', () => {
    const data = flat({ readings: slots('2026-11-10T00:00:00Z', 1, 2) });
    data.unitRates = [];
    expect(costDays(data, '2026-11-10', '2026-11-11')[0]).toMatchObject({ kWh: 2, energyPence: 0, unpriced: true });
  });

  it('marks a day unpriced when its agreement has no standing charge', () => {
    const data = flat();
    data.standingCharges = [];
    expect(costDays(data, '2026-11-10', '2026-11-11')[0].unpriced).toBe(true);
  });

  it('is priced on an ordinary day', () => {
    const data = flat({ readings: slots('2026-11-10T00:00:00Z', 48, 0.5) });
    expect(costDays(data, '2026-11-10', '2026-11-11')[0].unpriced).toBe(false);
  });
});

describe('summarise / bucket', () => {
  const data = flat({ readings: slots('2026-11-10T00:00:00Z', 48, 0.5) });
  const day = costDays(data, '2026-11-10', '2026-11-11');

  it('sums a period and counts coverage', () => {
    const month = costDays(
      flat({ readings: Array.from({ length: 27 }, (_, i) => slots(`2026-11-${pad2(i + 1)}T00:00:00Z`, 1, 1)).flat() }),
      '2026-11-01',
      '2026-12-01'
    );
    expect(summarise(month)).toMatchObject({ daysWithReadings: 27, dayCount: 30, kWh: 27, approximate: false });
    expect(summarise(day)).toEqual({
      kWh: 24, energyPence: 588, standingPence: 53, totalPence: 641, daysWithReadings: 1, dayCount: 1, approximate: false, unpriced: false,
    });
  });

  it('buckets by day and by month', () => {
    expect(bucket(day, 'day')).toEqual([{ key: '2026-11-10', totalPence: 641, kWh: 24 }]);
    expect(bucket(day, 'month')).toEqual([{ key: '2026-11', totalPence: 641, kWh: 24 }]);
  });
});

function pad2(n) {
  return String(n).padStart(2, '0');
}

describe('costDays performance', () => {
  it('costs 13 months of half-hourly readings against half-hourly rates quickly', () => {
    const n = 13 * 31 * 48;
    const readings = slots('2025-11-01T00:00:00Z', n, 0.2);
    const t0 = Date.parse('2025-11-01T00:00:00Z');
    const unitRates = Array.from({ length: n }, (_, i) => ({
      from: new Date(t0 + i * 1800000).toISOString(),
      to: new Date(t0 + (i + 1) * 1800000).toISOString(),
      value: 10 + (i % 48),
    })).reverse(); // Octopus returns newest first
    const data = { ...flat({ readings }), unitRates };
    const started = performance.now();
    const days = costDays(data, '2025-11-01', '2026-12-01');
    expect(performance.now() - started).toBeLessThan(1000);
    expect(days[0].energyPence).toBeCloseTo(0.2 * [...Array(48).keys()].reduce((a, i) => a + 10 + i, 0), 6);
  });
});

// ── Task 3: last 12 months and the suggested Direct Debit ──────────────────

describe('last12MonthsRange', () => {
  it('is the 12 calendar months before the current one', () => {
    expect(last12MonthsRange('2026-11-28')).toEqual({ from: '2025-11-01', to: '2026-11-01' });
    expect(last12MonthsRange('2026-01-01')).toEqual({ from: '2025-01-01', to: '2026-01-01' });
  });
});

describe('gapFilledMonths', () => {
  /** Nov 2026 with readings on the first 27 days: 10 kWh and 250p energy each. */
  const nov = Array.from({ length: 30 }, (_, i) => {
    const has = i < 27;
    return {
      day: `2026-11-${pad2(i + 1)}`,
      kWh: has ? 10 : 0,
      energyPence: has ? 250 : 0,
      standingPence: 53,
      totalPence: (has ? 250 : 0) + 53,
      hasReadings: has,
      approximate: false,
      unsupported: false,
    };
  });

  it('fills gap days with the month\'s daily average', () => {
    expect(gapFilledMonths(nov)).toEqual([
      { month: '2026-11', kWh: 300, energyPence: 7500, standingPence: 1590, missing: false },
    ]);
  });

  it('marks a month with no readings as missing', () => {
    const empty = nov.map((d) => ({ ...d, kWh: 0, energyPence: 0, hasReadings: false }));
    expect(gapFilledMonths(empty)[0]).toMatchObject({ month: '2026-11', missing: true, kWh: 0 });
  });
});

describe('currentPrices', () => {
  it('uses the rate in force now on a flat tariff', () => {
    const data = flat({ rate: 24.5, standing: 53.35 });
    expect(currentPrices(data, '2026-11-28T10:00:00Z')).toEqual({ unitRate: 24.5, standingCharge: 53.35 });
  });

  it('uses the new rate straight after a price change, not last month\'s', () => {
    const data = flat({ readings: slots('2026-09-29T12:00:00Z', 10, 1) });
    data.unitRates = [
      { from: '2026-09-30T23:00:00Z', to: null, value: 26.5956 },
      { from: '2026-06-30T23:00:00Z', to: '2026-09-30T23:00:00Z', value: 26.3473 },
    ];
    expect(currentPrices(data, '2026-10-01T09:00:00Z').unitRate).toBe(26.5956);
  });

  it('uses the kWh-weighted average of the last 30 days on a time-of-use tariff', () => {
    const data = flat({ readings: [...slots('2026-11-27T01:00:00Z', 1, 1), ...slots('2026-11-27T18:00:00Z', 1, 3)] });
    data.unitRates = [
      { from: '2026-11-27T00:00:00Z', to: '2026-11-27T05:00:00Z', value: 10 },
      { from: '2026-11-27T05:00:00Z', to: '2026-11-28T00:00:00Z', value: 30 },
      { from: '2026-11-28T00:00:00Z', to: '2026-11-28T05:00:00Z', value: 10 },
      { from: '2026-11-28T05:00:00Z', to: '2026-11-29T00:00:00Z', value: 30 },
    ];
    expect(currentPrices(data, '2026-11-28T10:00:00Z').unitRate).toBe(25);
  });

  it('is null with no agreement now', () => {
    expect(currentPrices(flat({ from: '2027-01-01T00:00:00Z' }), '2026-11-28T10:00:00Z')).toEqual({ unitRate: null, standingCharge: null });
  });
});

describe('suggestDirectDebit', () => {
  const months = (n, kWh) => Array.from({ length: n }, (_, i) => ({ month: `m${i}`, kWh, energyPence: 0, standingPence: 0, missing: false }));
  const elec = { months: months(12, 200), prices: { unitRate: 26.5956, standingCharge: 53.35 } };
  const gas = { months: months(12, 1000), prices: { unitRate: 6.2, standingCharge: 29.24 } };

  it('spreads the projected year minus credit over 12 months, rounded up to a pound', () => {
    expect(suggestDirectDebit({ fuels: [elec, gas], balancePence: 4800 })).toEqual({
      projectedAnnualPence: 168375,
      suggestedMonthlyPence: 13700,
      monthsAvailable: 12,
      withheld: null,
    });
  });

  it('raises the suggestion when the account is in debt', () => {
    expect(suggestDirectDebit({ fuels: [elec, gas], balancePence: -4800 }).suggestedMonthlyPence).toBe(14500);
  });

  it('never suggests less than zero', () => {
    expect(suggestDirectDebit({ fuels: [elec, gas], balancePence: 200000 }).suggestedMonthlyPence).toBe(0);
  });

  it('withholds the suggestion when the balance is unknown, and says why', () => {
    expect(suggestDirectDebit({ fuels: [elec, gas], balancePence: null })).toMatchObject({
      projectedAnnualPence: 168375,
      suggestedMonthlyPence: null,
      withheld: 'balance',
    });
  });

  it('says a missing price, not missing history, withheld it', () => {
    const noPrice = { ...gas, prices: { unitRate: null, standingCharge: null } };
    expect(suggestDirectDebit({ fuels: [elec, noPrice], balancePence: 0 }).withheld).toBe('price');
  });

  it('has nothing withheld when it can suggest', () => {
    expect(suggestDirectDebit({ fuels: [elec, gas], balancePence: 0 }).withheld).toBeNull();
  });

  it('withholds the suggestion with fewer than 12 months of readings', () => {
    const short = { ...elec, months: [...months(11, 200), { month: 'x', kWh: 0, energyPence: 0, standingPence: 0, missing: true }] };
    expect(suggestDirectDebit({ fuels: [short, gas], balancePence: 0 })).toMatchObject({
      suggestedMonthlyPence: null,
      monthsAvailable: 11,
      withheld: 'history',
    });
  });

  it('withholds the suggestion when a current price is unknown', () => {
    const noPrice = { ...gas, prices: { unitRate: null, standingCharge: null } };
    expect(suggestDirectDebit({ fuels: [elec, noPrice], balancePence: 0 }).suggestedMonthlyPence).toBeNull();
  });
});

describe('monthlyDirectDebitPence', () => {
  it('is the bill amount for a monthly bill', () => {
    expect(monthlyDirectDebitPence({ amountPence: 12000, frequency: 'monthly', active: true })).toBe(12000);
  });
  it('is the monthly equivalent for a quarterly bill', () => {
    expect(monthlyDirectDebitPence({ amountPence: 36000, frequency: 'quarterly', active: true })).toBe(12000);
  });
  it('is null for an inactive or missing bill', () => {
    expect(monthlyDirectDebitPence({ amountPence: 12000, frequency: 'monthly', active: false })).toBeNull();
    expect(monthlyDirectDebitPence(null)).toBeNull();
  });
});

describe('normaliseBalance', () => {
  it('returns positive for credit (sign confirmed by the owner in verification)', () => {
    expect(normaliseBalance(4800)).toBe(4800);
  });
});

describe('rounding (once per period, not per day)', () => {
  it('bills October\'s standing charge as 31 × 53.35p = £16.54, not 31 × 53p', () => {
    const days = costDays(flat({ standing: 53.35 }), '2026-10-01', '2026-11-01');
    expect(summarise(days).standingPence).toBe(1654);
  });

  it('gives a monthly bucket the same total as the period summary', () => {
    // October: energy 18252.5p and standing 1653.85p, rounded separately → 19907p.
    const days = costDays(flat({ readings: slots('2026-09-30T23:00:00Z', 1490, 0.5) }), '2026-10-01', '2026-11-01');
    expect(summarise(days).totalPence).toBe(19907);
    expect(bucket(days, 'month')[0].totalPence).toBe(19907);
  });

  it('rounds chart buckets once per bucket', () => {
    const days = costDays(flat({ standing: 53.35 }), '2026-10-01', '2026-11-01');
    expect(bucket(days, 'month')).toEqual([{ key: '2026-10', totalPence: 1654, kWh: 0 }]);
  });
});

describe('lastCompleteDay', () => {
  it('is the latest day with a full set of half-hours, skipping a partial day', () => {
    const data = flat({ readings: [...slots('2026-11-24T00:00:00Z', 48 * 2, 1), ...slots('2026-11-26T00:00:00Z', 10, 1)] });
    expect(lastCompleteDay(data, '2026-11-01', '2026-11-28')).toBe('2026-11-25');
  });

  it('does not count 46 half-hours as complete on an ordinary day', () => {
    const data = flat({ readings: [...slots('2026-11-24T00:00:00Z', 48, 1), ...slots('2026-11-25T00:00:00Z', 46, 1)] });
    expect(lastCompleteDay(data, '2026-11-01', '2026-11-28')).toBe('2026-11-24');
  });

  it('needs all 50 half-hours on the autumn clock-change day', () => {
    // London 24 Oct 2026 runs 23 Oct 23:00Z → 24 Oct 23:00Z; 25 Oct is 50 slots.
    const data = flat({ readings: [...slots('2026-10-23T23:00:00Z', 48, 1), ...slots('2026-10-24T23:00:00Z', 49, 1)] });
    expect(lastCompleteDay(data, '2026-10-01', '2026-10-27')).toBe('2026-10-24');
  });

  it('counts the 46-slot spring clock-change day as complete', () => {
    const data = flat({ readings: slots('2026-03-29T00:00:00Z', 46, 1) });
    expect(lastCompleteDay(data, '2026-03-01', '2026-04-01')).toBe('2026-03-29');
  });

  it('is null with no complete day in range', () => {
    expect(lastCompleteDay(flat({ readings: slots('2026-11-26T00:00:00Z', 10, 1) }), '2026-11-01', '2026-11-28')).toBeNull();
  });
});
