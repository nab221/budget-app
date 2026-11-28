import { describe, it, expect, vi } from 'vitest';
import { createOpenMeteoClient, OpenMeteoError, openMeteoErrorMessage } from './openMeteo.js';

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const args = { latitude: 51.5, longitude: -0.12, tilt: 35, azimuth: 0, startDate: '2025-01-01', endDate: '2025-12-31' };

describe('openMeteo getHourly', () => {
  it('requests every parameter and parses the hourly arrays', async () => {
    const fetch = vi.fn(async () =>
      json({ hourly: { time: ['2025-01-01T00:00', '2025-01-01T01:00'], global_tilted_irradiance: [0, 5.5], temperature_2m: [3, null] } })
    );
    const out = await createOpenMeteoClient({ fetch }).getHourly(args);
    expect(out).toEqual({ time: ['2025-01-01T00:00', '2025-01-01T01:00'], gti: [0, 5.5], temperature: [3, null] });
    const url = new URL(fetch.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://archive-api.open-meteo.com/v1/archive');
    const q = url.searchParams;
    expect(q.get('latitude')).toBe('51.5');
    expect(q.get('longitude')).toBe('-0.12');
    expect(q.get('tilt')).toBe('35');
    expect(q.get('azimuth')).toBe('0');
    expect(q.get('start_date')).toBe('2025-01-01');
    expect(q.get('end_date')).toBe('2025-12-31');
    expect(q.get('hourly')).toBe('global_tilted_irradiance,temperature_2m');
    expect(q.get('timezone')).toBe('GMT');
  });

  it('maps a rejected fetch to a network error', async () => {
    const fetch = vi.fn(async () => { throw new TypeError('offline'); });
    await expect(createOpenMeteoClient({ fetch }).getHourly(args)).rejects.toMatchObject({ code: 'network' });
  });

  it('re-throws AbortError untouched', async () => {
    const abort = Object.assign(new Error('x'), { name: 'AbortError' });
    const fetch = vi.fn(async () => { throw abort; });
    await expect(createOpenMeteoClient({ fetch }).getHourly(args)).rejects.toBe(abort);
  });

  it('maps HTTP 400 to an http error', async () => {
    const fetch = vi.fn(async () => json({}, 400));
    await expect(createOpenMeteoClient({ fetch }).getHourly(args)).rejects.toMatchObject({ code: 'http' });
  });

  it('maps an unparseable body to an http error', async () => {
    const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }));
    const err = await createOpenMeteoClient({ fetch }).getHourly(args).catch((e) => e);
    expect(err).toBeInstanceOf(OpenMeteoError);
    expect(err.code).toBe('http');
    expect(openMeteoErrorMessage(err)).toBe("Couldn't fetch sunlight data");
  });

  it('re-throws an AbortError while reading the body untouched', async () => {
    const abort = Object.assign(new Error('x'), { name: 'AbortError' });
    const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => { throw abort; } }));
    await expect(createOpenMeteoClient({ fetch }).getHourly(args)).rejects.toBe(abort);
  });

  it('rejects hourly data without time or irradiance arrays', async () => {
    const bodies = [
      { hourly: { global_tilted_irradiance: [0], temperature_2m: [3] } },
      { hourly: { time: 'x', global_tilted_irradiance: [0] } },
      { hourly: { time: ['2025-01-01T00:00'] } },
      { hourly: { time: ['2025-01-01T00:00'], global_tilted_irradiance: null } },
      null,
    ];
    for (const body of bodies) {
      const fetch = vi.fn(async () => json(body));
      const err = await createOpenMeteoClient({ fetch }).getHourly(args).catch((e) => e);
      expect(err).toBeInstanceOf(OpenMeteoError);
      expect(err.code).toBe('http');
    }
  });

  it('rejects a body without hourly data', async () => {
    const fetch = vi.fn(async () => json({}));
    await expect(createOpenMeteoClient({ fetch }).getHourly(args)).rejects.toMatchObject({ code: 'http' });
  });
});

describe('openMeteo getDailyTemperature', () => {
  const daily = { latitude: 52.5, longitude: -1.9, startDate: '2025-01-01', endDate: '2025-01-02' };

  it('requests London-day mean temperatures and parses them', async () => {
    const fetch = vi.fn(async () => json({ daily: { time: ['2025-01-01', '2025-01-02'], temperature_2m_mean: [3.1, null] } }));
    const out = await createOpenMeteoClient({ fetch }).getDailyTemperature(daily);
    expect(out).toEqual({ time: ['2025-01-01', '2025-01-02'], meanC: [3.1, null] });
    const q = new URL(fetch.mock.calls[0][0]).searchParams;
    expect(q.get('daily')).toBe('temperature_2m_mean');
    expect(q.get('timezone')).toBe('Europe/London');
    expect(q.get('start_date')).toBe('2025-01-01');
    expect(q.get('end_date')).toBe('2025-01-02');
    expect(q.get('hourly')).toBeNull();
  });

  it('names temperature in its errors', async () => {
    for (const fetch of [
      vi.fn(async () => { throw new TypeError('offline'); }),
      vi.fn(async () => json({}, 500)),
      vi.fn(async () => json({ daily: { time: ['2025-01-01'], temperature_2m_mean: [] } })),
    ]) {
      const err = await createOpenMeteoClient({ fetch }).getDailyTemperature(daily).catch((e) => e);
      expect(err).toBeInstanceOf(OpenMeteoError);
      expect(openMeteoErrorMessage(err)).toBe("Couldn't fetch temperature data");
    }
  });
});

describe('openMeteoErrorMessage', () => {
  it('is one plain message per subject', () => {
    expect(openMeteoErrorMessage(new OpenMeteoError('network'))).toBe("Couldn't fetch sunlight data");
    expect(openMeteoErrorMessage(new OpenMeteoError('http'))).toBe("Couldn't fetch sunlight data");
    expect(openMeteoErrorMessage(new OpenMeteoError('http', 'x', 'temperature'))).toBe("Couldn't fetch temperature data");
  });
});
