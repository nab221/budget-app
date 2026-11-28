import { useState } from 'react';
import { createPortal } from 'react-dom';
import { format, parseISO } from 'date-fns';
import { octopusErrorMessage } from '../../api/octopus.js';
import { addMonths } from '../../engine/energy.js';
import EmptyState from '../components/EmptyState.jsx';
import Money from '../components/Money.jsx';
import { useInsightsData } from './useInsightsData.js';
import RefreshControl from './RefreshControl.jsx';
import { formatKWh, monthLabel } from './format.js';

const SAME_PCT = 3; // within ±3% reads "in line with"
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const one = (x) => (Math.round(x * 10) / 10).toLocaleString('en-GB', { maximumFractionDigits: 1 });
const pctOf = (share) => `${Math.round(share * 100)}%`;
const monthName = (month) => format(parseISO(`${month}-01`), 'MMMM');
const dayLabel = (day) => format(parseISO(day), 'EEE d MMM');
const rangeLabel = (r) => `${monthLabel(r.from.slice(0, 7))} – ${monthLabel(addMonths(r.to, -1).slice(0, 7))}`;

function errorMessage(error) {
  if (error?.code === 'settings') return error.message;
  return octopusErrorMessage(error);
}

function ThisMonth({ m }) {
  if (!m) return null;
  if (!m.projectedPence && m.projectedPence !== 0) {
    return (
      <section className="panel energy__lines" aria-label="This month">
        <h3 className="panel__title">This month so far</h3>
        <p className="muted">Too early in {monthName(m.month)} to say — check back in a few days.</p>
      </section>
    );
  }
  let gasLine = null;
  if (m.gasVsWeatherPct != null) {
    const p = m.gasVsWeatherPct;
    gasLine = Math.abs(p) <= SAME_PCT
      ? 'Gas is in line with what this month’s weather would predict.'
      : `Gas is ${Math.abs(p)}% ${p > 0 ? 'above' : 'below'} what this month’s weather would predict.`;
  }
  return (
    <section className="panel energy__lines" aria-label="This month">
      <h3 className="panel__title">This month so far</h3>
      <p>
        {monthName(m.month)} so far ({m.days} {m.days === 1 ? 'day' : 'days'}): <strong><Money pence={m.soFarPence} whole /></strong>,
        on track for <strong><Money pence={m.projectedPence} whole /></strong>.
        {m.lastYearPence != null && (
          <>
            {' '}Last {monthName(m.month)}: <Money pence={m.lastYearPence} whole />
            {Math.abs(m.changePct) <= SAME_PCT ? ' — about the same.' : ` — ${Math.abs(m.changePct)}% ${m.changePct > 0 ? 'more' : 'less'} this year.`}
          </>
        )}
      </p>
      {gasLine && <p>{gasLine}</p>}
    </section>
  );
}

function weatherNote(weather, what) {
  if (weather === 'no-location') return `Add your location in the Heating view to ${what}.`;
  if (weather === 'failed') return `Couldn't fetch temperature data, so we can't ${what}.`;
  return null;
}

function MoneySplit({ insights, weather }) {
  const { split, range, gasSplit } = insights;
  if (split.totalPence <= 0) {
    return <p className="panel muted">No readings in the last 12 months.</p>;
  }
  const note = !gasSplit && split.categories.some((c) => c.id === 'gas') ? weatherNote(weather, 'split gas into heating and hot water') : null;
  return (
    <section className="panel" aria-label="Where the money went">
      <div className="panel__head">
        <h3 className="panel__title">Where the money went</h3>
        <span className="muted">{rangeLabel(range)} · <Money pence={split.totalPence} whole /></span>
      </div>
      <ul className="energy__split">
        {split.categories.map((c) => (
          <li key={c.id}>
            <div className="energy__split-row">
              <span>{c.label}</span>
              <span className="energy__split-figures">
                <Money pence={c.pence} whole /> <span className="muted">{pctOf(c.share)}</span>
              </span>
            </div>
            <div className="energy__split-bar" aria-hidden="true"><span style={{ width: pctOf(c.share) }} /></div>
            {c.kWh != null && <span className="muted energy__split-kwh">{formatKWh(c.kWh)}</span>}
          </li>
        ))}
      </ul>
      {note && <p className="muted">{note}</p>}
    </section>
  );
}

function AlwaysOn({ a }) {
  if (!a) return null;
  const per10W = (a.pencePerYear / a.watts) * 10;
  return (
    <section className="panel energy__lines" aria-label="Always on">
      <h3 className="panel__title">Always on</h3>
      <p>
        Your home never drops below about <strong>{Math.round(a.watts)} W</strong>. That&apos;s about{' '}
        {formatKWh(a.kWhPerYear)} — <strong><Money pence={a.pencePerYear} whole /></strong> — a year for things that
        never switch off: fridges and freezers, the router, devices on standby, pumps and fans.
      </p>
      <p className="muted">Every 10 W less saves about <Money pence={Math.round(per10W)} whole /> a year.</p>
    </section>
  );
}

function Car({ car }) {
  const [open, setOpen] = useState(false);
  if (!car) return null;
  if (car.kWh < 1) {
    return (
      <section className="panel energy__lines" aria-label="Car charging">
        <h3 className="panel__title">Car charging</h3>
        <p className="muted">No car charging spotted in the last 12 months (no half-hours over 2.5 kWh).</p>
      </section>
    );
  }
  return (
    <section className="panel energy__lines" aria-label="Car charging">
      <div className="panel__head">
        <h3 className="panel__title">Car charging</h3>
        <button type="button" className="btn btn--sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide months' : 'Show by month'}
        </button>
      </div>
      <p>
        <strong>{formatKWh(car.kWh)}</strong> over the last 12 months, costing{' '}
        <strong><Money pence={car.pence} whole /></strong>
        {car.carPencePerKWh != null && car.housePencePerKWh != null && (
          <> — an average of {one(car.carPencePerKWh)}p/kWh, against {one(car.housePencePerKWh)}p/kWh for the rest of the house</>
        )}
        .
      </p>
      {open && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Month</th><th className="num">Charged</th><th className="num">Cost</th></tr>
            </thead>
            <tbody>
              {car.months.map((m) => (
                <tr key={m.month}>
                  <td>{monthLabel(m.month)}</td>
                  <td className="num">{formatKWh(m.kWh)}</td>
                  <td className="num"><Money pence={m.pence} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function UnusualDays({ insights, weather }) {
  const { unusual } = insights;
  const note = weatherNote(weather, 'spot unusual gas days');
  return (
    <section className="panel energy__lines" aria-label="Unusual days">
      <h3 className="panel__title">Unusual days</h3>
      {unusual.length === 0 ? (
        <p className="muted">Nothing unusual in the last 90 days.</p>
      ) : (
        <ul className="energy__unusual">
          {unusual.map((u) => (
            <li key={`${u.fuel}|${u.day}`}>
              <strong>{dayLabel(u.day)}</strong> · {u.fuel === 'gas' ? 'Gas' : 'Electricity'}: {formatKWh(u.kWh)},{' '}
              {formatKWh(u.extraKWh)}{' '}
              {u.basis === 'weather'
                ? `more than ${one(u.tempC).replace('-', '−')} °C outside explains`
                : `over a usual ${WEEKDAYS[u.weekday]}`}{' '}
              (<Money pence={u.extraPence} />)
            </li>
          ))}
        </ul>
      )}
      <p className="muted">
        Electricity is compared with the same weekday in the weeks around it, car charging left out; gas with what
        the day&apos;s temperature predicts.
      </p>
      {note && <p className="muted">{note}</p>}
    </section>
  );
}

/**
 * Energy tab, Insights view (insights design §5). All fetching and modelling is
 * in `useInsightsData`; this only lays it out. `headerSlot` gets the refresh control.
 */
export default function InsightsView({ now, onNavigate, headerSlot = null }) {
  const data = useInsightsData({ now });
  const { status, insights, weather } = data;

  if (status === 'unconfigured') {
    return (
      <EmptyState title="Connect your Octopus account" hint="Add your account number and API key in Settings.">
        <button type="button" className="btn btn--primary" onClick={() => onNavigate?.('settings')}>
          Open Settings
        </button>
      </EmptyState>
    );
  }

  return (
    <>
      {headerSlot && createPortal(<RefreshControl updatedAt={data.updatedAt} onRefresh={data.refresh} />, headerSlot)}
      <p className="muted energy__status" role="status" aria-live="polite">
        {status === 'loading' ? 'Loading readings…' : ''}
      </p>
      {status === 'error' && (
        <div className="panel">
          <p className="form__error" role="alert">{errorMessage(data.error)}</p>
          <button type="button" className="btn" onClick={data.refresh}>Retry</button>
        </div>
      )}
      {status === 'no-meters' && <p className="panel muted">Your Octopus account has no electricity or gas meter.</p>}
      {status === 'ready' && insights && (
        <>
          <ThisMonth m={insights.monthSoFar} />
          <MoneySplit insights={insights} weather={weather} />
          <AlwaysOn a={insights.alwaysOn} />
          <Car car={insights.car} />
          <UnusualDays insights={insights} weather={weather} />
          {weather === 'ok' && <p className="muted energy__credit">Weather data: Open-Meteo</p>}
        </>
      )}
    </>
  );
}
