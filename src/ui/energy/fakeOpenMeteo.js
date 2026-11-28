/**
 * Test-only fake of the Open-Meteo archive for the Solar hook and screen tests.
 * Serves hourly GMT rows for start_date..end_date inclusive: tilted irradiance
 * a sine hump between 06:00 and 18:00 GMT peaking at 600 W/m², and 10 °C.
 * `status` other than 200 returns that HTTP error. A request spanning more than
 * 400 days is the 10-year history (solar design §12): `historyStatus` fails just
 * that one, and `historyScale` multiplies its irradiance.
 *
 * Heating: a `daily=` request is served London-day means from `dailyTemp(day)`
 * (default 10 °C); `dailyStatus` fails it.
 */
import { vi } from 'vitest';

export const OPEN_METEO_ORIGIN = 'https://archive-api.open-meteo.com';

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

export function fakeOpenMeteo({ status = 200, historyStatus = 200, historyScale = 1, dailyTemp = () => 10, dailyStatus = 200 } = {}) {
  return vi.fn(async (url) => {
    if (status !== 200) return json({ error: true, reason: 'fake' }, status);
    const q = new URL(url).searchParams;
    if (q.get('daily')) {
      if (dailyStatus !== 200) return json({ error: true, reason: 'fake' }, dailyStatus);
      const time = [];
      for (let t = Date.parse(`${q.get('start_date')}T00:00:00Z`); t <= Date.parse(`${q.get('end_date')}T00:00:00Z`); t += 86400000) {
        time.push(new Date(t).toISOString().slice(0, 10));
      }
      return json({ daily: { time, temperature_2m_mean: time.map((d) => dailyTemp(d)) } });
    }
    const isHistory = Date.parse(q.get('end_date')) - Date.parse(q.get('start_date')) > 400 * 86400000;
    if (isHistory && historyStatus !== 200) return json({ error: true, reason: 'fake' }, historyStatus);
    const scale = isHistory ? historyScale : 1;
    const time = [];
    const gti = [];
    const temperature = [];
    const end = Date.parse(`${q.get('end_date')}T23:00:00Z`);
    for (let t = Date.parse(`${q.get('start_date')}T00:00:00Z`); t <= end; t += 3600000) {
      const hour = new Date(t).getUTCHours();
      time.push(new Date(t).toISOString().slice(0, 16));
      gti.push(hour > 6 && hour <= 18 ? Math.round(600 * Math.sin((Math.PI * (hour - 6)) / 12)) * scale : 0);
      temperature.push(10);
    }
    return json({ hourly: { time, global_tilted_irradiance: gti, temperature_2m: temperature } });
  });
}

/** One fetch that sends Open-Meteo URLs to `meteo` and everything else to `octopus`. */
export function routeFetch(octopus, meteo) {
  return vi.fn((url, init) => (String(url).startsWith(OPEN_METEO_ORIGIN) ? meteo(url, init) : octopus(url, init)));
}
