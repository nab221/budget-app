import { describe, it, expect } from 'vitest';
import { SOLAR_CONSTANTS, FACING_AZIMUTH, londonSlotOfDay, prepareLoad, splitCar, solarPerKwp } from './solar.js';
import { addDays, londonDay } from './energy.js';

/** A reading for every half-hour of the London days [from, to), via prepareLoad's own grid. */
function fullReadings(from, to, kWhFor) {
  const out = [];
  for (let t = Date.parse(`${addDays(from, -1)}T22:00:00Z`); t < Date.parse(`${to}T02:00:00Z`); t += 1800000) {
    const start = new Date(t).toISOString();
    const day = londonDay(start);
    if (day < from || day >= to) continue;
    const r = kWhFor(start);
    if (r != null) out.push({ start, kWh: r });
  }
  return out;
}

describe('SOLAR_CONSTANTS', () => {
  it('carries the agreed values', () => {
    expect(SOLAR_CONSTANTS).toMatchObject({
      performanceRatio: 0.85,
      roundTrip: 0.9,
      batteryPowerKW: 5,
      exportLimitKW: 3.68,
      chargerKW: 7,
      carSlotThresholdKWh: 2.5,
      degradationPerYear: 0.005,
      replacementYear: 12,
      lifetimeYears: 25,
    });
  });
});

describe('londonSlotOfDay', () => {
  it('maps London clock half-hours', () => {
    expect(londonSlotOfDay('2026-01-01T13:00:00Z')).toBe(26);
    expect(londonSlotOfDay('2026-07-01T23:30:00Z')).toBe(1);
    expect(londonSlotOfDay('2026-10-25T00:30:00Z')).toBe(3);
    expect(londonSlotOfDay('2026-10-25T01:30:00Z')).toBe(3);
  });
});

describe('prepareLoad', () => {
  it('has 46 slots on the spring clock change and 50 on the autumn one', () => {
    expect(prepareLoad([], '2026-03-29', '2026-03-30').slots).toHaveLength(46);
    expect(prepareLoad([], '2026-10-25', '2026-10-26').slots).toHaveLength(50);
  });

  it('labels slots with day, month, weekday and week', () => {
    const { slots } = prepareLoad([], '2026-03-02', '2026-03-03'); // a Monday
    expect(slots[0]).toMatchObject({
      start: '2026-03-02T00:00:00.000Z',
      day: '2026-03-02',
      month: '2026-03',
      slotOfDay: 0,
      weekday: 0,
      weekKey: '2026-03-02',
    });
    const sun = prepareLoad([], '2026-03-08', '2026-03-09').slots[0];
    expect(sun).toMatchObject({ weekday: 6, weekKey: '2026-03-02' });
  });

  it('fills a missing slot with that month\'s average at the same slot-of-day', () => {
    const missing = '2026-02-10T05:00:00.000Z'; // slot 10
    const readings = fullReadings('2026-02-01', '2026-03-01', (s) =>
      s === missing ? null : londonSlotOfDay(s) === 10 ? 0.2 : 0.1,
    );
    const { slots, monthsWithReadings } = prepareLoad(readings, '2026-02-01', '2026-03-01');
    expect(slots.find((s) => s.start === missing).kWh).toBeCloseTo(0.2, 10);
    expect(monthsWithReadings).toBe(1);
  });

  it('leaves a reading-free month at 0 and does not count it', () => {
    const readings = fullReadings('2026-02-01', '2026-03-01', () => 0.1);
    const { slots, monthsWithReadings } = prepareLoad(readings, '2026-02-01', '2026-04-01');
    expect(monthsWithReadings).toBe(1);
    expect(slots.filter((s) => s.month === '2026-03').every((s) => s.kWh === 0)).toBe(true);
  });

  it('ignores readings outside the range', () => {
    const readings = [{ start: '2026-01-15T10:00:00Z', kWh: 9 }];
    const { monthsWithReadings } = prepareLoad(readings, '2026-02-01', '2026-03-01');
    expect(monthsWithReadings).toBe(0);
  });
});

describe('splitCar', () => {
  const car = '2026-02-10T01:00:00.000Z'; // slot 2
  const base = (v) => (s) => (s === car ? v : londonSlotOfDay(s) === 2 ? 0.2 : 0.1);

  it('splits a car slot using the month median of the non-car slots', () => {
    const { slots } = prepareLoad(fullReadings('2026-02-01', '2026-03-01', base(3.7)), '2026-02-01', '2026-03-01');
    const r = splitCar(slots);
    const s = r.slots.find((x) => x.start === car);
    expect(s.car).toBeCloseTo(3.5, 10);
    expect(s.house).toBeCloseTo(0.2, 10);
    expect(r.slots.filter((x) => x.start !== car).every((x) => x.car === 0)).toBe(true);
    expect(r.carKWh).toBeCloseTo(3.5, 10);
  });

  it('gives all car 0 when a month has no car slots', () => {
    const { slots } = prepareLoad(fullReadings('2026-02-01', '2026-03-01', base(0.2)), '2026-02-01', '2026-03-01');
    const r = splitCar(slots);
    expect(r.carKWh).toBe(0);
    expect(r.slots.every((x) => x.car === 0)).toBe(true);
  });

  it('treats the whole slot as car when every sibling is also a car slot', () => {
    const { slots } = prepareLoad(
      fullReadings('2026-02-01', '2026-03-01', (s) => (londonSlotOfDay(s) === 2 ? 4 : 0.1)),
      '2026-02-01',
      '2026-03-01',
    );
    const r = splitCar(slots);
    const s = r.slots.find((x) => x.slotOfDay === 2);
    expect(s.car).toBe(4);
    expect(s.house).toBe(0);
  });

  it('uses the mean of the two middle values for an even count', () => {
    // slot 2 on 28 days: two car days (3.7), 26 others split 0.2 (13) / 0.4 (13) -> median 0.3
    let n = 0;
    const { slots } = prepareLoad(
      fullReadings('2026-02-01', '2026-03-01', (s) => {
        if (londonSlotOfDay(s) !== 2) return 0.1;
        n += 1;
        return n <= 2 ? 3.7 : n % 2 ? 0.2 : 0.4;
      }),
      '2026-02-01',
      '2026-03-01',
    );
    const r = splitCar(slots);
    expect(r.slots.find((x) => x.car > 0).house).toBeCloseTo(0.3, 10);
  });
});

describe('FACING_AZIMUTH', () => {
  it('maps facings to Open-Meteo azimuths (south = 0)', () => {
    expect(FACING_AZIMUTH).toEqual({ S: 0, SE: -45, SW: 45, E: -90, W: 90 });
  });
});

describe('solarPerKwp', () => {
  const slotAt = (start) => ({ start });
  it('feeds the two slots of the preceding hour (preceding-hour mean)', () => {
    const slots = ['2026-06-01T11:30:00.000Z', '2026-06-01T12:00:00.000Z', '2026-06-01T12:30:00.000Z', '2026-06-01T13:00:00.000Z'].map(slotAt);
    const out = solarPerKwp({ time: ['2026-06-01T13:00'], gti: [600] }, slots);
    expect(out).toBeInstanceOf(Float64Array);
    expect(out.length).toBe(4);
    expect(out[0]).toBe(0);
    expect(out[1]).toBeCloseTo(0.255, 10);
    expect(out[2]).toBeCloseTo(0.255, 10);
    expect(out[3]).toBe(0);
  });
  it('treats null gti as 0 and never yields NaN', () => {
    const slots = ['2026-06-01T12:00:00.000Z', '2026-06-01T12:30:00.000Z'].map(slotAt);
    const out = solarPerKwp({ time: ['2026-06-01T13:00'], gti: [null] }, slots);
    expect(Array.from(out)).toEqual([0, 0]);
    expect(out.some(Number.isNaN)).toBe(false);
  });
});
