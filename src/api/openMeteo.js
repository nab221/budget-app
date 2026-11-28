/**
 * Open-Meteo historical weather client (design `specs/2026-11-28-solar-sizing-design.md` §3.2).
 * `fetch` is injected so tests run against canned responses. Nothing is persisted.
 */

const URL_BASE = 'https://archive-api.open-meteo.com/v1/archive';
const messageFor = (subject) => `Couldn't fetch ${subject} data`;

export class OpenMeteoError extends Error {
  /**
   * @param {'network'|'http'} code
   * @param {string} [detail]
   * @param {'sunlight'|'temperature'} [subject] what was being fetched, for the message
   */
  constructor(code, detail, subject = 'sunlight') {
    super(detail ? `${messageFor(subject)} (${detail})` : messageFor(subject));
    this.name = 'OpenMeteoError';
    this.code = code;
    this.subject = subject;
  }
}

/** The plain, user-facing message for any Open-Meteo error. */
export function openMeteoErrorMessage(error) {
  return messageFor(error?.subject ?? 'sunlight');
}

/** @param {{ fetch: typeof fetch }} opts */
export function createOpenMeteoClient({ fetch }) {
  /** The archive's JSON body for `params`; errors name `subject`. */
  async function getArchive(params, subject, signal) {
    let res;
    try {
      res = await fetch(`${URL_BASE}?${new URLSearchParams(params)}`, { signal });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new OpenMeteoError('network', undefined, subject);
    }
    if (!res.ok) throw new OpenMeteoError('http', `HTTP ${res.status}`, subject);
    try {
      return await res.json();
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new OpenMeteoError('http', 'unreadable response', subject);
    }
  }

  /** Hourly GMT irradiance on a tilted plane and temperature. */
  async function getHourly({ latitude, longitude, tilt, azimuth, startDate, endDate }, signal) {
    const body = await getArchive({
      latitude: String(latitude),
      longitude: String(longitude),
      tilt: String(tilt),
      azimuth: String(azimuth),
      start_date: startDate,
      end_date: endDate,
      hourly: 'global_tilted_irradiance,temperature_2m',
      timezone: 'GMT',
    }, 'sunlight', signal);
    const h = body?.hourly;
    if (!h) throw new OpenMeteoError('http', 'no hourly data');
    if (!Array.isArray(h.time) || !Array.isArray(h.global_tilted_irradiance)) {
      throw new OpenMeteoError('http', 'malformed hourly data');
    }
    return { time: h.time, gti: h.global_tilted_irradiance, temperature: h.temperature_2m };
  }

  /**
   * Daily mean 2 m temperature (°C) for London days `startDate`..`endDate`
   * inclusive (heating design §3). Days not yet in the archive are null.
   */
  async function getDailyTemperature({ latitude, longitude, startDate, endDate }, signal) {
    const body = await getArchive({
      latitude: String(latitude),
      longitude: String(longitude),
      start_date: startDate,
      end_date: endDate,
      daily: 'temperature_2m_mean',
      timezone: 'Europe/London',
    }, 'temperature', signal);
    const d = body?.daily;
    if (!d || !Array.isArray(d.time) || !Array.isArray(d.temperature_2m_mean) || d.time.length !== d.temperature_2m_mean.length) {
      throw new OpenMeteoError('http', 'malformed daily data', 'temperature');
    }
    return { time: d.time, meanC: d.temperature_2m_mean };
  }

  return { getHourly, getDailyTemperature };
}
