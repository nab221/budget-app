import { formatGBP } from '../../engine/currency.js';
import { toPence } from '../../engine/currency.js';

/**
 * Format a pounds value (the currency unit repositories return) as GBP.
 * `formatGBP` works in pence, so convert deliberately at this one edge.
 */
export function formatPounds(pounds) {
  return formatGBP(toPence(pounds ?? 0));
}

const WHOLE_GBP = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'GBP',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

/** Integer pence as whole pounds: `£1,900`. */
export function formatWholePounds(pence) {
  return WHOLE_GBP.format(Math.round((pence ?? 0) / 100));
}

/**
 * Render a money value with the `money` class (targeted by the privacy blur).
 * Pass `pounds` for repository values or `pence` for raw engine pence;
 * `whole` rounds to whole pounds (`£1,900`).
 */
export default function Money({ pounds, pence, whole = false, className = '' }) {
  let text;
  if (whole) text = formatWholePounds(pence != null ? pence : toPence(pounds ?? 0));
  else text = pence != null ? formatGBP(pence) : formatPounds(pounds);
  const cls = className ? `money ${className}` : 'money';
  return <span className={cls}>{text}</span>;
}
