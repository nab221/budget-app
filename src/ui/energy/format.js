import { format, parseISO } from 'date-fns';

/** `648 kWh` — whole kWh, en-GB grouping. */
export const formatKWh = (kWh) => `${Math.round(kWh).toLocaleString('en-GB')} kWh`;

/** Label for a period anchor: `November 2026` or `2026`. */
export const periodLabel = (period, anchor) =>
  period === 'year' ? anchor : format(parseISO(`${anchor}-01`), 'MMMM yyyy');

/** Short label for the comparison period: `Oct 2025` or `2025`. */
export const comparisonLabel = (period, fromDay) =>
  period === 'year' ? fromDay.slice(0, 4) : format(parseISO(fromDay), 'MMM yyyy');

/** `▲ 9%` / `▼ 4%`, or null when there is nothing to compare. */
export const formatChange = (pct) =>
  pct == null ? null : `${pct >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(pct))}%`;

// ── Solar view ────────────────────────────────────────────────────────────

export const TARIFF_LABELS = { flexible: 'Flexible', go: 'Go', iog: 'Intelligent Go', flux: 'Flux' };
export const TARIFF_IDS = ['flexible', 'go', 'iog', 'flux'];

/** `Nov 2025` for a `2025-11` month key. */
export const monthLabel = (month) => format(parseISO(`${month}-01`), 'MMM yyyy');

/** `+` or `−` (U+2212) for a pence amount shown as whole pounds of its size (−£0 reads as +£0). */
export const signOf = (pence) => (pence < 0 && Math.round(-pence / 100) > 0 ? '−' : '+');

/** `4 kW, 10 kWh battery` / `No panels, 5 kWh battery` / `4 kW, no battery`. */
export const sizeLabel = (kwp, batteryKwh) =>
  `${kwp > 0 ? `${kwp} kW` : 'No panels'}, ${batteryKwh > 0 ? `${batteryKwh} kWh battery` : 'no battery'}`;

/** `4 kW + 10 kWh battery` / `5 kWh battery` / `No panels or battery`. */
export const hardwareLabel = (kwp, batteryKwh) =>
  [kwp > 0 && `${kwp} kW`, batteryKwh > 0 && `${batteryKwh} kWh battery`].filter(Boolean).join(' + ') ||
  'No panels or battery';
