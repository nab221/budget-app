import Money from '../components/Money.jsx';
import { comparisonLabel, formatChange, formatKWh } from './format.js';

const FUEL_LABELS = { electricity: 'Electricity', gas: 'Gas' };

function Change({ pct, label }) {
  const text = formatChange(pct);
  if (!text) return null;
  return <span className="stat__sub muted">{text} vs {label}</span>;
}

/**
 * One card per fuel plus the total: kWh, cost, and change against the same
 * period last year. Below: coverage, caveats, and the period's averages.
 */
export default function FuelCards({ view, period, comparisonFrom }) {
  const label = comparisonLabel(period, comparisonFrom);
  const entries = Object.entries(view.fuels);
  const lowest = entries
    .map(([, f]) => f.summary)
    .reduce((a, s) => (a == null || s.daysWithReadings < a.daysWithReadings ? s : a), null);
  const dayCount = lowest?.dayCount ?? 0;

  return (
    <section className="panel" aria-label="Usage and cost">
      <div className="kpi-row">
        {entries.map(([fuel, f]) => (
          <div className="stat" key={fuel}>
            <span className="stat__label">{FUEL_LABELS[fuel]}</span>
            <span className="stat__sub">{formatKWh(f.summary.kWh)}</span>
            <span className="stat__value"><Money pence={f.summary.totalPence} /></span>
            <Change pct={f.change} label={label} />
          </div>
        ))}
        <div className="stat">
          <span className="stat__label">Total</span>
          <span className="stat__sub">&nbsp;</span>
          <span className="stat__value"><Money pence={view.total.totalPence} /></span>
          <Change pct={view.total.change} label={label} />
        </div>
      </div>

      {dayCount === 0 ? (
        <p className="muted">No readings yet for this period.</p>
      ) : (
        <p className="muted energy__coverage">
          Readings for {lowest.daysWithReadings} of {dayCount} days{view.inProgress ? ' so far' : ''}
        </p>
      )}
      {view.approximate && (
        <p className="muted">Intelligent Octopus Go — smart-charge slots may have been billed cheaper</p>
      )}
      {view.unsupported && (
        <p className="muted">Economy 7 periods aren&apos;t supported — those days are left out</p>
      )}

      {dayCount > 0 && (
        <ul className="energy__facts">
          <li>Average per day: <Money pence={Math.round(view.total.totalPence / dayCount)} /></li>
          {entries.map(([fuel, f]) => (
            <li key={fuel}>
              {FUEL_LABELS[fuel]} average paid:{' '}
              {f.summary.kWh > 0 ? `${(f.summary.energyPence / f.summary.kWh).toFixed(1)}p/kWh` : '—'}
            </li>
          ))}
          <li>
            Standing charges:{' '}
            <Money pence={entries.reduce((a, [, f]) => a + f.summary.standingPence, 0)} />
          </li>
        </ul>
      )}
    </section>
  );
}
