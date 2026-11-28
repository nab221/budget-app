import { describe, it, expect } from 'vitest';
import { SOLAR_CONSTANTS, FACING_AZIMUTH, TYPICAL_YEAR_YEARS, londonSlotOfDay, prepareLoad, splitCar, solarPerKwp, simulate, monthlySunlight, typicalYearFactors, scaleSolar } from './solar.js';
import { buildTariff } from './solar-tariffs.js';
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

describe('simulate', () => {
  const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
  const flat = (v) => Array(48).fill(v);
  // Flexible: flat 25p import, 15p export, 50p/day standing.
  const FLEXIBLE = buildTariff({ id: 'flexible', label: 'Flexible', importPrices: flat(25), exportPrices: flat(15), standingPence: 50 });
  // Go: 9.4p 00:30–05:30 (slots 1–10), 30p otherwise.
  const GO = buildTariff({
    id: 'go',
    label: 'Go',
    importPrices: Array.from({ length: 48 }, (_, i) => (i >= 1 && i <= 10 ? 9.4 : 30)),
    exportPrices: flat(15),
    standingPence: 50,
  });
  // Flux: import 17p 02:00–05:00 (slots 4–9), 39p 16:00–19:00 (slots 32–37), 28p otherwise;
  // export 6p / 30p / 15p in the same windows.
  const fluxBand = (cheap, peak, std) => Array.from({ length: 48 }, (_, i) => (i >= 4 && i <= 9 ? cheap : i >= 32 && i <= 37 ? peak : std));
  const FLUX = buildTariff({ id: 'flux', label: 'Flux', importPrices: fluxBand(17, 39, 28), exportPrices: fluxBand(6, 30, 15), standingPence: 50 });

  /** SplitSlots for the London days [from, to) with house/car set per slot. */
  function days(from, to, { house = () => 0, car = () => 0 } = {}) {
    return prepareLoad([], from, to).slots.map((s) => {
      const h = house(s);
      const c = car(s);
      return { ...s, kWh: h + c, house: h, car: c };
    });
  }
  /** Solar kWh/kWp per slot from a (slot) => number function. */
  const solarFor = (slots, f = () => 0) => Float64Array.from(slots, f);
  const run = (slots, opts) => simulate({ solar: solarFor(slots), kwp: 0, batteryKwh: 0, tariff: FLEXIBLE, carHomeDays: ALL_DAYS, slots, ...opts });
  /** Every generated kWh goes to house, battery, car, export or clipping (solar-only export). */
  function expectSolarConserved(r) {
    expect(r.solarToHouseKWh + r.solarToBatteryKWh + r.solarToCarKWh + r.exportKWh + r.clippedKWh).toBeCloseTo(r.solarKWh, 9);
  }

  it('no hardware, flat: imports the whole house load', () => {
    // 48 × 0.5 = 24 kWh × 25p = 600p, + 50p standing = 650p.
    const slots = days('2026-03-03', '2026-03-04', { house: () => 0.5 });
    const r = run(slots);
    expect(r.importKWh).toBeCloseTo(24, 9);
    expect(r.importPence).toBe(600);
    expect(r.exportPence).toBe(0);
    expect(r.standingPence).toBe(50);
    expect(r.costPence).toBe(650);
    expect(r.yieldKWhPerKwp).toBeNull();
    expect(r.selfSufficiency).toBe(0);
    expect(r.months).toEqual([{ month: '2026-03', importKWh: expect.closeTo(24, 9), exportKWh: 0, solarKWh: 0, selfUseKWh: 0, costPence: 650 }]);
  });

  it('export cap: clips solar above 1.84 kWh per slot', () => {
    // kwp 10 × 0.3 = 3 kWh, house 0: export min(3, 1.84) = 1.84, clipped 1.16.
    // export 1.84 × 15 = 27.6p -> 28; cost 50 − 27.6 = 22.4 -> 22.
    const slots = days('2026-06-02', '2026-06-03');
    const r = run(slots, { kwp: 10, solar: solarFor(slots, (s) => (s.slotOfDay === 24 ? 0.3 : 0)) });
    expect(r.solarKWh).toBeCloseTo(3, 9);
    expect(r.exportKWh).toBeCloseTo(1.84, 9);
    expect(r.clippedKWh).toBeCloseTo(1.16, 9);
    expect(r.exportPence).toBe(28);
    expect(r.costPence).toBe(22);
    expect(r.yieldKWhPerKwp).toBeCloseTo(0.3, 9);
    expectSolarConserved(r);
  });

  it('battery stores solar for a later load', () => {
    // Slot 24: solar 2, house 0 -> charge 2 (≤ 2.5 power, ≤ 5/0.9 room), soc 1.8.
    // Slot 36: house 1 -> discharge 1 -> imports 0. Cost = standing 50.
    const slots = days('2026-06-02', '2026-06-03', { house: (s) => (s.slotOfDay === 36 ? 1 : 0) });
    const r = run(slots, { kwp: 1, batteryKwh: 5, solar: solarFor(slots, (s) => (s.slotOfDay === 24 ? 2 : 0)) });
    expect(r.importKWh).toBeCloseTo(0, 9);
    expect(r.solarToBatteryKWh).toBeCloseTo(2, 9);
    expect(r.exportKWh).toBe(0);
    expect(r.costPence).toBe(50);
    expect(r.selfSufficiency).toBeCloseTo(1, 9);
    expect(r.months[0].selfUseKWh).toBeCloseTo(2, 9);
    expectSolarConserved(r);
  });

  it('flexible never grid-charges the battery', () => {
    // No solar: a 10 kWh battery stays empty, so cost = 650 either way (as the flat case).
    const slots = days('2026-03-03', '2026-03-04', { house: () => 0.5 });
    const withBattery = run(slots, { batteryKwh: 10 });
    const without = run(slots, { batteryKwh: 0 });
    expect(withBattery.costPence).toBe(650);
    expect(withBattery.costPence).toBe(without.costPence);
    expect(withBattery.importKWh).toBeCloseTo(24, 9);
  });

  it('go grid-charges to the target in the cheap window and serves peak load from the battery', () => {
    // kwp 0 -> surplus 0 -> target 10. Cheap slots 1–10: g = 2.5, 2.5, 2.5, 2.5 (soc 9),
    // then 1/0.9 = 1.111 (soc 10), then 0 -> 11.111 kWh = 10/0.9.
    // Slot 2 (cheap) house 0.5 is imported (no discharge in the cheap window).
    // Slot 36 (30p) house 1 is served from the battery.
    // import 11.111 + 0.5 = 11.611 kWh, all at 9.4p = 109.144p -> 109; cost 159.144 -> 159.
    const slots = days('2026-03-03', '2026-03-04', { house: (s) => (s.slotOfDay === 2 ? 0.5 : s.slotOfDay === 36 ? 1 : 0) });
    const r = run(slots, { batteryKwh: 10, tariff: GO });
    expect(r.importKWh).toBeCloseTo(10 / 0.9 + 0.5, 9);
    expect(r.importPence).toBe(109);
    expect(r.costPence).toBe(159);
  });

  it('go grid-charges only up to capacity minus the month\'s average daily surplus', () => {
    // kwp 1, solar 2 at slot 24 (house 0): surplus 2 -> target 8. Cheap slots: g = 2.5 × 3 (soc 6.75),
    // then 1.25/0.9 = 1.3889 (soc 8) -> 8/0.9 = 8.889 kWh. Solar at noon: charge min(2, 2.5, 2/0.9) = 2 -> soc 9.8.
    const slots = days('2026-06-02', '2026-06-03');
    const r = run(slots, { kwp: 1, batteryKwh: 10, tariff: GO, solar: solarFor(slots, (s) => (s.slotOfDay === 24 ? 2 : 0)) });
    expect(r.importKWh).toBeCloseTo(8 / 0.9, 9);
    expect(r.solarToBatteryKWh).toBeCloseTo(2, 9);
    expect(r.exportKWh).toBe(0);
    expectSolarConserved(r);
  });

  it('car on go: the week\'s car energy is imported in cheap slots at 9.4p', () => {
    // Mon 2 – Sun 8 Mar 2026, house 0, car 3.5 + 3.5 on Wed at 20:00/20:30 (30p slots).
    // 70 cheap slots, 0.1 kWh each; 7 × 9.4 = 65.8p -> 66; standing 7 × 50 = 350; cost 415.8 -> 416.
    const slots = days('2026-03-02', '2026-03-09', { car: (s) => (s.day === '2026-03-04' && (s.slotOfDay === 40 || s.slotOfDay === 41) ? 3.5 : 0) });
    const r = run(slots, { tariff: GO });
    expect(r.importKWh).toBeCloseTo(7, 9);
    expect(r.importPence).toBe(66);
    expect(r.standingPence).toBe(350);
    expect(r.costPence).toBe(416);
  });

  it('car on go: overflow beyond 3.5 kWh per cheap slot moves to later cheap slots, then standard slots', () => {
    // One day, car 4 kWh in 10 daytime slots = 40 kWh. 10 cheap slots, share 4 -> 3.5 each (35 kWh),
    // overflow 5 kWh -> standard slots 3.5 + 1.5. 35 × 9.4 + 5 × 30 = 329 + 150 = 479; cost 529.
    const slots = days('2026-03-03', '2026-03-04', { car: (s) => (s.slotOfDay >= 20 && s.slotOfDay < 30 ? 4 : 0) });
    const r = run(slots, { tariff: GO });
    expect(r.importKWh).toBeCloseTo(40, 9);
    expect(r.importPence).toBe(479);
    expect(r.costPence).toBe(529);
  });

  describe('solar to car only on home days', () => {
    // Sat 7 Mar 2026 (weekday 5). Battery 4.5: solar 2.5 at slots 20, 21 fills it (2 × 2.5 × 0.9 = 4.5).
    // Slot 24: solar 2, battery full. Car 3 kWh at slot 2 (house 0 everywhere), Flexible.
    const slots = days('2026-03-07', '2026-03-08', { car: (s) => (s.slotOfDay === 2 ? 3 : 0) });
    const solar = solarFor(slots, (s) => (s.slotOfDay === 20 || s.slotOfDay === 21 ? 2.5 : s.slotOfDay === 24 ? 2 : 0));
    const opts = { slots, solar, kwp: 1, batteryKwh: 4.5, tariff: FLEXIBLE };

    it('charges the car from surplus on a home day', () => {
      // solarToCar 2; grid car 3 − 2 = 1 × 25 = 25p; cost 75.
      const r = simulate({ ...opts, carHomeDays: [5] });
      expect(r.solarToBatteryKWh).toBeCloseTo(5, 9);
      expect(r.solarToCarKWh).toBeCloseTo(2, 9);
      expect(r.exportKWh).toBe(0);
      expect(r.importKWh).toBeCloseTo(1, 9);
      expect(r.costPence).toBe(75);
      expectSolarConserved(r);
    });

    it('exports the surplus when the day is not a home day', () => {
      // export 1.84, clipped 0.16; import 3 × 25 = 75; export 1.84 × 15 = 27.6; cost 97.4 -> 97.
      const r = simulate({ ...opts, carHomeDays: [0, 1, 2, 3, 4] });
      expect(r.solarToCarKWh).toBe(0);
      expect(r.exportKWh).toBeCloseTo(1.84, 9);
      expect(r.clippedKWh).toBeCloseTo(0.16, 9);
      expect(r.importKWh).toBeCloseTo(3, 9);
      expect(r.costPence).toBe(97);
      expectSolarConserved(r);
    });
  });

  it('battery never feeds the car', () => {
    // Slot 20: solar 2 -> soc 1.8. Slot 36: house 0.5 + car 3. Discharge = 0.5 (house only), soc 1.3 left,
    // which serves slot 40's house 1 (soc 0.3). Car 3 all from the grid: import 3 × 25 = 75; cost 125.
    const slots = days('2026-03-03', '2026-03-04', {
      house: (s) => (s.slotOfDay === 36 ? 0.5 : s.slotOfDay === 40 ? 1 : 0),
      car: (s) => (s.slotOfDay === 36 ? 3 : 0),
    });
    const r = run(slots, { kwp: 1, batteryKwh: 5, solar: solarFor(slots, (s) => (s.slotOfDay === 20 ? 2 : 0)) });
    expect(r.importKWh).toBeCloseTo(3, 9);
    expect(r.costPence).toBe(125);
    expectSolarConserved(r);
  });

  it('flexible takes the solar-covered car energy off the week\'s latest car slots', () => {
    // Week Mon 30 Mar – Sun 5 Apr 2026: car 2 on 30 Mar and 2 on 5 Apr (slot 2), solar 2 at noon 1 Apr.
    // Solar covers the 5 Apr slot, so the 30 Mar car stays imported: March import 2 (50p) + 2 days
    // standing (100) = 150; April import 0, 5 days standing = 250.
    const slots = days('2026-03-30', '2026-04-06', { car: (s) => ((s.day === '2026-03-30' || s.day === '2026-04-05') && s.slotOfDay === 2 ? 2 : 0) });
    const r = run(slots, { kwp: 1, solar: solarFor(slots, (s) => (s.day === '2026-04-01' && s.slotOfDay === 24 ? 2 : 0)) });
    expect(r.solarToCarKWh).toBeCloseTo(2, 9);
    expect(r.months.map((m) => m.month)).toEqual(['2026-03', '2026-04']);
    expect(r.months[0]).toMatchObject({ importKWh: 2, costPence: 150 });
    expect(r.months[1]).toMatchObject({ importKWh: 0, costPence: 250, selfUseKWh: 2, solarKWh: 2 });
    expect(r.costPence).toBe(400);
    expectSolarConserved(r);
  });

  it('flux exports the battery down to the evening reserve during 16:00–19:00', () => {
    // Evening reserve: house 0.25 at slots 38–47 (2.5) + 0.125 at slots 0–3 (0.5) = 3.
    // kwp 0 -> target 10: cheap slots 4–9 charge 2.5 × 4 + 1.111 = 11.111 -> soc 10 (full by 16:00).
    // Peak slots 32–35 export 1.84, 1.84, 1.84, 1.48 (to soc 3); then house 2.5 from the battery.
    // import: 0.5 × 28 = 14 + 11.111 × 17 = 188.889 -> 202.889 -> 203; export 7 × 30 = 210; cost 42.889 -> 43.
    const slots = days('2026-03-03', '2026-03-04', { house: (s) => (s.slotOfDay >= 38 ? 0.25 : s.slotOfDay <= 3 ? 0.125 : 0) });
    const r = run(slots, { batteryKwh: 10, tariff: FLUX });
    expect(r.exportKWh).toBeCloseTo(7, 9);
    expect(r.importKWh).toBeCloseTo(0.5 + 10 / 0.9, 9);
    expect(r.importPence).toBe(203);
    expect(r.exportPence).toBe(210);
    expect(r.costPence).toBe(43);
  });

  it('flux peak export stays within the 1.84 kWh export cap', () => {
    // Battery 15, house 0 -> reserve 0. Cheap slots 4–9: 6 × 2.5 = 15 kWh in -> soc 13.5.
    // Peak slots 32–37: 1.84 each = 11.04 (uncapped would be 13.5).
    const slots = days('2026-03-03', '2026-03-04');
    const r = run(slots, { batteryKwh: 15, tariff: FLUX });
    expect(r.importKWh).toBeCloseTo(15, 9);
    expect(r.exportKWh).toBeCloseTo(11.04, 9);
  });

  describe('battery power limit: 2.5 kWh per slot (5 kW)', () => {
    it('caps solar charging at 2.5 kWh in a slot', () => {
      // Solar 4, house 0, 10 kWh battery: charge min(4, 2.5, 10/0.9) = 2.5, export min(1.5, 1.84) = 1.5.
      const slots = days('2026-06-02', '2026-06-03');
      const r = run(slots, { kwp: 1, batteryKwh: 10, solar: solarFor(slots, (s) => (s.slotOfDay === 24 ? 4 : 0)) });
      expect(r.solarToBatteryKWh).toBeCloseTo(2.5, 9);
      expect(r.exportKWh).toBeCloseTo(1.5, 9);
      expect(r.clippedKWh).toBeCloseTo(0, 9);
      expectSolarConserved(r);
    });

    it('caps discharge at 2.5 kWh in a slot', () => {
      // Battery 4.5 filled by solar 2.5 at slots 20, 21 (2 × 2.25). Slot 36 house 4: discharge 2.5,
      // import 1.5 × 25 = 37.5; cost 87.5 -> 88.
      const slots = days('2026-06-02', '2026-06-03', { house: (s) => (s.slotOfDay === 36 ? 4 : 0) });
      const r = run(slots, { kwp: 1, batteryKwh: 4.5, solar: solarFor(slots, (s) => (s.slotOfDay === 20 || s.slotOfDay === 21 ? 2.5 : 0)) });
      expect(r.importKWh).toBeCloseTo(1.5, 9);
      expect(r.costPence).toBe(88);
      expectSolarConserved(r);
    });

    it('shares the limit between solar and grid charging in a cheap slot', () => {
      // One cheap slot (slot 1, 9.4p), solar 2 there, house 0, battery 10 -> surplus 2, target 8.
      // Solar charge 2 (soc 1.8), then grid g = min(2.5 − 2, (8 − 1.8)/0.9) = 0.5 (uncapped: 2.5).
      // import 0.5 × 9.4 = 4.7; cost 54.7 -> 55.
      const oneCheap = buildTariff({ id: 'go', label: 'Go', importPrices: Array.from({ length: 48 }, (_, i) => (i === 1 ? 9.4 : 30)), exportPrices: flat(15), standingPence: 50 });
      const slots = days('2026-06-02', '2026-06-03');
      const r = run(slots, { kwp: 1, batteryKwh: 10, tariff: oneCheap, solar: solarFor(slots, (s) => (s.slotOfDay === 1 ? 2 : 0)) });
      expect(r.solarToBatteryKWh).toBeCloseTo(2, 9);
      expect(r.importKWh).toBeCloseTo(0.5, 9);
      expect(r.costPence).toBe(55);
      expectSolarConserved(r);
    });

    it('flux peak export shares the limit with discharge to the house', () => {
      // Battery 15, kwp 0 -> soc 13.5 after the cheap window (as the export-cap test), reserve 0.
      // Slot 32 house 1: discharge 1, export min(13.5 − 1, 2.5 − 1, 1.84) = 1.5 (not 1.84).
      // Slots 33–37: 1.84 × 5 = 9.2. Export 10.7 (uncapped by power: 11.04).
      const slots = days('2026-03-03', '2026-03-04', { house: (s) => (s.slotOfDay === 32 ? 1 : 0) });
      const r = run(slots, { batteryKwh: 15, tariff: FLUX });
      expect(r.importKWh).toBeCloseTo(15, 9);
      expect(r.exportKWh).toBeCloseTo(10.7, 9);
    });

    it('flux does not export from the battery in a slot where solar is charging it', () => {
      // kwp 1, solar 1 at slot 32, battery 15: surplus 1 -> target 14; cheap slots 4–9 charge 2.5 each
      // -> soc 13.5 (import 15). Slot 32: solar charge min(1, 2.5, 1.5/0.9) = 1 -> soc 14.4, no battery export.
      // Slots 33–37: 1.84 × 5 = 9.2 (exporting at slot 32 too would give 11.04).
      const slots = days('2026-03-03', '2026-03-04');
      const r = run(slots, { kwp: 1, batteryKwh: 15, tariff: FLUX, solar: solarFor(slots, (s) => (s.slotOfDay === 32 ? 1 : 0)) });
      expect(r.solarToBatteryKWh).toBeCloseTo(1, 9);
      expect(r.importKWh).toBeCloseTo(15, 9);
      expect(r.exportKWh).toBeCloseTo(9.2, 9);
    });
  });

  it('runs a clock-change week and counts 7 standing-charge days', () => {
    // Mon 19 – Sun 25 Oct 2026: 7 × 48 + 2 = 338 slots × 0.1 = 33.8 kWh × 25 = 845p; standing 350; cost 1195.
    const slots = days('2026-10-19', '2026-10-26', { house: () => 0.1 });
    expect(slots).toHaveLength(338);
    const r = run(slots);
    expect(r.standingPence).toBe(350);
    expect(r.importKWh).toBeCloseTo(33.8, 9);
    expect(r.costPence).toBe(1195);
    const go = run(slots, { tariff: GO, batteryKwh: 5, kwp: 2, solar: solarFor(slots, (s) => (s.slotOfDay >= 20 && s.slotOfDay < 30 ? 0.3 : 0)) });
    expect(go.standingPence).toBe(350);
    expect(Number.isFinite(go.costPence)).toBe(true);
    expectSolarConserved(go);
  });

  it('reports self-sufficiency against house plus car load', () => {
    // house 0.5 × 48 = 24, car 0; solar 1 at slot 24 covers 0.5 house, 0.5 exported.
    // import 23.5 -> self-sufficiency 1 − 23.5/24.
    const slots = days('2026-06-02', '2026-06-03', { house: () => 0.5 });
    const r = run(slots, { kwp: 1, solar: solarFor(slots, (s) => (s.slotOfDay === 24 ? 1 : 0)) });
    expect(r.selfSufficiency).toBeCloseTo(1 - 23.5 / 24, 9);
    expect(r.solarToHouseKWh).toBeCloseTo(0.5, 9);
    expect(r.exportKWh).toBeCloseTo(0.5, 9);
    expectSolarConserved(r);
  });
});

describe('typical-year sunlight (design §12)', () => {
  // Hourly rows for whole months: hour label T is the mean of [T−1h, T), so it
  // belongs to the month of T−1h. `kwhFor(start)` gives that hour's W/m².
  function months(fromMonth, toMonth, wFor) {
    const time = [];
    const gti = [];
    for (let t = Date.parse(`${fromMonth}-01T01:00:00Z`); t <= Date.parse(`${toMonth}-01T00:00:00Z`); t += 3600000) {
      time.push(new Date(t).toISOString().slice(0, 16));
      gti.push(wFor(new Date(t - 3600000).toISOString()));
    }
    return { time, gti };
  }
  const join = (...hs) => ({ time: hs.flatMap((h) => h.time), gti: hs.flatMap((h) => h.gti) });
  // One 1000 W/m² hour at noon on the 15th → 1 kWh/m² for that month, × w.
  const noon15 = (w) => (start) => (start.slice(8, 13) === '15T12' ? 1000 * w : 0);

  it('uses 10 years of history', () => {
    expect(TYPICAL_YEAR_YEARS).toBe(10);
  });

  it('totals kWh/m² per calendar month, by the hour each value covers, full months only', () => {
    const june = months('2025-06', '2025-07', (s) => (s === '2025-06-30T23:00:00.000Z' ? 500 : s.slice(8, 13) === '01T12' ? 600 : 0));
    // A stray hour from May before June starts: not a full month, ignored.
    const stray = { time: ['2025-06-01T00:00'], gti: [900] };
    const totals = monthlySunlight(join(stray, june));
    expect(totals.get('06')).toBeCloseTo(1.1, 9); // 0.6 + the 30 Jun 23:00 hour 0.5
    expect(totals.has('05')).toBe(false);
  });

  it('treats a missing value as no sunlight', () => {
    const june = months('2025-06', '2025-07', (s) => (s.slice(8, 13) === '15T12' ? null : 0));
    expect(monthlySunlight(june).get('06')).toBe(0);
  });

  it('factor per month = 10-year mean ÷ this year, and how much sunnier this year was', () => {
    const history = join(...Array.from({ length: 10 }, (_, i) => months(`${2016 + i}-06`, `${2016 + i}-07`, noon15(1))));
    // This year: June 1.25 (sunnier); July 0.5 with no history → factor 1.
    const current = months('2026-06', '2026-08', (s) => (s.startsWith('2026-06') ? noon15(1.25)(s) : noon15(0.5)(s)));
    const { factors, sunnierPct } = typicalYearFactors({ history, current });
    expect(factors['06']).toBeCloseTo(0.8, 9);
    expect(factors['07']).toBe(1);
    expect(sunnierPct).toBe(25); // only months in both count
  });

  it('averages each month over the years actually present, ignoring stray partial months', () => {
    // June in only 2 years (0.8, 1.2 → mean 1.0); a stray June day in 2019 is ignored.
    const strayDay = { time: Array.from({ length: 24 }, (_, h) => `2019-06-30T${String(h + 1).padStart(2, '0')}:00`.replace('T24', 'T23')), gti: Array(24).fill(1000) };
    const history = join(months('2020-06', '2020-07', noon15(0.8)), months('2021-06', '2021-07', noon15(1.2)), strayDay);
    const current = months('2026-06', '2026-07', noon15(0.8));
    const { factors, sunnierPct } = typicalYearFactors({ history, current });
    expect(factors['06']).toBeCloseTo(1.25, 9);
    expect(sunnierPct).toBe(-20);
  });

  it('a month with no sunlight this year keeps factor 1', () => {
    const history = months('2020-12', '2021-01', noon15(0.1));
    const current = months('2026-12', '2027-01', () => 0);
    expect(typicalYearFactors({ history, current }).factors['12']).toBe(1);
  });

  it('scales each slot by its London month factor, without touching the input', () => {
    const slots = [{ month: '2026-06' }, { month: '2026-07' }, { month: '2026-08' }];
    const solar = Float64Array.from([1, 2, 3]);
    const out = scaleSolar(solar, slots, { '06': 0.8, '07': 1.1 });
    expect(out[0]).toBeCloseTo(0.8, 9);
    expect(out[1]).toBeCloseTo(2.2, 9);
    expect(out[2]).toBe(3);
    expect(Array.from(solar)).toEqual([1, 2, 3]);
  });
});
