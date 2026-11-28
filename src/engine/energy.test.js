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

  it('clamps 29 Feb to 28 Feb in the earlier year', () => {
    expect(comparisonRange('month', '2028-02', '2028-02-29')).toEqual({ from: '2027-02-01', to: '2027-02-28' });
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
  it('costs a flat day: energy and standing charge rounded per day', () => {
    // London 10 Nov is GMT, so the day starts at 00:00Z.
    const data = flat({ readings: slots('2026-11-10T00:00:00Z', 48, 0.5) });
    expect(costDays(data, '2026-11-10', '2026-11-11')).toEqual([
      { day: '2026-11-10', kWh: 24, energyPence: 588, standingPence: 53, totalPence: 641, hasReadings: true, approximate: false, unsupported: false },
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
    expect(day).toMatchObject({ kWh: 0, energyPence: 0, standingPence: 53, totalPence: 53, hasReadings: false });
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
    expect(costDays(data, '2026-11-10', '2026-11-11')[0]).toMatchObject({ kWh: 2, energyPence: 0 });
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
      kWh: 24, energyPence: 588, standingPence: 53, totalPence: 641, daysWithReadings: 1, dayCount: 1, approximate: false,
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
    expect(days[0].energyPence).toBe(Math.round(0.2 * [...Array(48).keys()].reduce((a, i) => a + 10 + i, 0)));
  });
});
