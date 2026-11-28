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
