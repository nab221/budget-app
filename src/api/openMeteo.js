/**
 * Open-Meteo historical weather client (design `specs/2026-11-28-solar-sizing-design.md` §3.2).
 * `fetch` is injected so tests run against canned responses. Nothing is persisted.
 */

const URL_BASE = 'https://archive-api.open-meteo.com/v1/archive';
const MESSAGE = "Couldn't fetch sunlight data";

export class OpenMeteoError extends Error {
  /** @param {'network'|'http'} code */
  constructor(code, detail) {
    super(detail ? `${MESSAGE} (${detail})` : MESSAGE);
    this.name = 'OpenMeteoError';
    this.code = code;
  }
}

/** The plain, user-facing message for any Open-Meteo error. */
export function openMeteoErrorMessage() {
  return MESSAGE;
}

/** @param {{ fetch: typeof fetch }} opts */
export function createOpenMeteoClient({ fetch }) {
  /** Hourly GMT irradiance on a tilted plane and temperature. */
  async function getHourly({ latitude, longitude, tilt, azimuth, startDate, endDate }, signal) {
    const q = new URLSearchParams({
      latitude: String(latitude),
      longitude: String(longitude),
      tilt: String(tilt),
      azimuth: String(azimuth),
      start_date: startDate,
      end_date: endDate,
      hourly: 'global_tilted_irradiance,temperature_2m',
      timezone: 'GMT',
    });
    let res;
    try {
      res = await fetch(`${URL_BASE}?${q}`, { signal });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new OpenMeteoError('network');
    }
    if (!res.ok) throw new OpenMeteoError('http', `HTTP ${res.status}`);
    let body;
    try {
      body = await res.json();
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new OpenMeteoError('http', 'unreadable response');
    }
    const h = body?.hourly;
    if (!h) throw new OpenMeteoError('http', 'no hourly data');
    if (!Array.isArray(h.time) || !Array.isArray(h.global_tilted_irradiance)) {
      throw new OpenMeteoError('http', 'malformed hourly data');
    }
    return { time: h.time, gti: h.global_tilted_irradiance, temperature: h.temperature_2m };
  }

  return { getHourly };
}
