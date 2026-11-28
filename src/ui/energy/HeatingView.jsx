import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { octopusErrorMessage } from '../../api/octopus.js';
import { OpenMeteoError, openMeteoErrorMessage } from '../../api/openMeteo.js';
import { HEATING_CONSTANTS } from '../../engine/heating.js';
import { addMonths } from '../../engine/energy.js';
import EmptyState from '../components/EmptyState.jsx';
import Chart from '../components/Chart.jsx';
import { useChartTokens } from '../components/useChartTokens.js';
import { useHeatingData } from './useHeatingData.js';
import RefreshControl from './RefreshControl.jsx';
import { formatKWh, monthLabel } from './format.js';

const {
  boilerEfficiency, designTempC, designIndoorC, heatPumpScop, minDays, minColdDays, coldC, minWarmDays, warmC,
} = HEATING_CONSTANTS;
const EFF_PCT = Math.round(boilerEfficiency * 100);
const SAME_PCT = 3;

const one = (x) => (Math.round(x * 10) / 10).toLocaleString('en-GB', { maximumFractionDigits: 1 });
const temp = (c) => `${one(c).replace('-', '−')} °C`;
const rangeLabel = (r) => `${monthLabel(r.from.slice(0, 7))} – ${monthLabel(addMonths(r.to, -1).slice(0, 7))}`;

function errorMessage(error) {
  if (error?.code === 'settings') return error.message;
  if (error instanceof OpenMeteoError) return openMeteoErrorMessage(error);
  return octopusErrorMessage(error);
}

/** Latitude/longitude, saved into the solar plan (heating design §3). */
function LocationForm({ saveLocation }) {
  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const [error, setError] = useState(null);
  const save = () => {
    const latitude = lat.trim() === '' ? NaN : Number(lat);
    const longitude = lon.trim() === '' ? NaN : Number(lon);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      setError('Enter a latitude (−90 to 90) and longitude (−180 to 180).');
      return;
    }
    setError(null);
    Promise.resolve(saveLocation({ latitude, longitude })).catch(() => setError("Couldn't save — try again."));
  };
  return (
    <section className="panel" aria-label="Your location">
      <p className="energy__plan-prompt">Enter your location to compare your gas use with the local temperature.</p>
      <div className="form">
        <div className="form-row">
          <div className="field">
            <label htmlFor="heating-lat">Latitude</label>
            <input id="heating-lat" className="input" inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="heating-lon">Longitude</label>
            <input id="heating-lon" className="input" inputMode="decimal" value={lon} onChange={(e) => setLon(e.target.value)} />
          </div>
        </div>
        <span className="field__hint">Decimal degrees — right-click your house in a map app to copy them. Also used by the Solar view.</span>
        {error && <p className="form__error" role="alert">{error}</p>}
        <div className="form__actions form__actions--left">
          <button type="button" className="btn btn--primary" onClick={save}>Save</button>
        </div>
      </div>
    </section>
  );
}

function Signature({ analysis }) {
  const { fit, baseShare } = analysis.current;
  const basePct = Math.round(baseShare * 100);
  return (
    <section className="panel energy__lines" aria-label="Your heating">
      <h3 className="panel__title">Your heating</h3>
      <p>
        Your heating comes on below about <strong>{temp(fit.balanceC)}</strong> outside and uses{' '}
        <strong>{one(fit.kWhPerDegreeDay)} kWh of gas for each degree colder</strong> a day.
      </p>
      <p>
        Hot water and cooking: about <strong>{one(fit.baseKWhPerDay)} kWh a day</strong> ({basePct}% of your gas);
        heating the other {100 - basePct}%.
      </p>
      <p>
        Heat loss: about <strong>{Math.round(analysis.heatLossWPerK)} W per °C</strong> between inside and out
        (assuming an {EFF_PCT}%-efficient boiler).
      </p>
      <p className="muted">
        {rangeLabel(analysis.current.range)} · {analysis.current.days} days with complete readings · the model explains{' '}
        {Math.round(fit.r2 * 100)}% of the day-to-day variation
      </p>
    </section>
  );
}

/** "8% less" / "about the same" — within ±3% is noise in a one-year fit. */
const change = (pct) => (Math.abs(pct) <= SAME_PCT ? 'about the same' : `${Math.abs(pct)}% ${pct < 0 ? 'less' : 'more'}`);

function YearOnYear({ analysis }) {
  const { current, previous, changePct, slopeChangePct, colderPct } = analysis;
  let verdict = '';
  if (previous) {
    if (Math.abs(slopeChangePct) <= SAME_PCT) verdict = ': no sign of the house or boiler changing.';
    else if (slopeChangePct < 0) verdict = ': the house is losing less heat, or the heating is set lower or on for less time.';
    else verdict = ': the house is losing more heat, the boiler is less efficient, or the heating is set higher or on for longer.';
  }
  return (
    <section className="panel energy__lines" aria-label="Year on year">
      <h3 className="panel__title">Weather-adjusted</h3>
      <p>
        In a typical year, your house as it ran over the last 12 months would use{' '}
        <strong>{formatKWh(current.typicalKWh)}</strong> of gas
        {previous
          ? <> — {change(changePct)}{Math.abs(changePct) <= SAME_PCT ? ' as' : ' than'} the year before ({formatKWh(previous.typicalKWh)}, {rangeLabel(previous.range)}).</>
          : '.'}
      </p>
      {previous ? (
        <>
          <p>
            Gas for each degree colder: <strong>{one(current.fit.kWhPerDegreeDay)} kWh</strong> a day, against{' '}
            {one(previous.fit.kWhPerDegreeDay)} the year before — {change(slopeChangePct)}{verdict}
          </p>
          <p>
            Hot water and cooking: {one(current.fit.baseKWhPerDay)} kWh a day, against{' '}
            {one(previous.fit.baseKWhPerDay)} the year before.
          </p>
        </>
      ) : (
        <p className="muted">Needs another year of complete readings to compare years.</p>
      )}
      {colderPct != null && (
        <p className="muted">
          {Math.abs(colderPct) <= 1
            ? 'The last 12 months were about as cold as the 10-year average.'
            : `The last 12 months were ${Math.abs(colderPct)}% ${colderPct > 0 ? 'colder' : 'milder'} than the 10-year average (in heating degree-days).`}
        </p>
      )}
    </section>
  );
}

function HeatPump({ analysis }) {
  const { peakKw, heatKWh, electricityKWh } = analysis.heatPump;
  return (
    <section className="panel energy__lines" aria-label="Heat pump">
      <h3 className="panel__title">Heat pump size</h3>
      <p>
        <strong>About {one(peakKw)} kW</strong> to keep the house at {temp(designIndoorC)} when it&apos;s {temp(designTempC)} outside.
      </p>
      <p>
        A typical year needs about {formatKWh(heatKWh)} of heat, including hot water and cooking — about{' '}
        <strong>{formatKWh(electricityKWh)} of electricity</strong> for a heat pump (seasonal efficiency {heatPumpScop}).
      </p>
      <p className="muted">An installer&apos;s room-by-room heat-loss survey is still needed before buying.</p>
    </section>
  );
}

function SignatureChart({ analysis }) {
  const [asTable, setAsTable] = useState(false);
  const tokens = useChartTokens();
  const config = useMemo(() => ({
    data: {
      datasets: [
        {
          type: 'scatter',
          label: 'Days',
          data: analysis.current.points.map((p) => ({ x: p.tempC, y: p.kWh })),
          backgroundColor: tokens.series[1],
          pointRadius: 2.5,
        },
        {
          type: 'line',
          label: 'Fitted',
          data: analysis.line.map((p) => ({ x: p.tempC, y: p.kWh })),
          borderColor: tokens.text,
          borderWidth: 2,
          pointRadius: 0,
          fill: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      scales: {
        x: {
          type: 'linear',
          title: { display: true, text: 'Average outdoor temperature (°C)', color: tokens.muted },
          grid: { color: tokens.border },
          ticks: { color: tokens.muted },
          border: { color: tokens.border },
        },
        y: {
          title: { display: true, text: 'Gas per day (kWh)', color: tokens.muted },
          grid: { color: tokens.border },
          border: { display: false },
          ticks: { color: tokens.muted },
          beginAtZero: true,
        },
      },
      plugins: {
        legend: { position: 'bottom', labels: { color: tokens.text, boxWidth: 12, boxHeight: 12 } },
        tooltip: { callbacks: { label: (item) => `${temp(item.parsed.x)}: ${one(item.parsed.y)} kWh` } },
      },
    },
  }), [analysis, tokens]);

  return (
    <section className="panel">
      <div className="panel__head">
        <h3 className="panel__title">Gas against temperature</h3>
        <button type="button" className="btn btn--sm" onClick={() => setAsTable((v) => !v)}>
          {asTable ? 'View as chart' : 'View as table'}
        </button>
      </div>
      {asTable ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Month</th>
                <th className="num">Average temperature</th>
                <th className="num">Gas</th>
                <th className="num">Days</th>
              </tr>
            </thead>
            <tbody>
              {analysis.months.map((m) => (
                <tr key={m.month}>
                  <td>{monthLabel(m.month)}</td>
                  <td className="num">{temp(m.meanTempC)}</td>
                  <td className="num">{formatKWh(m.kWh)}</td>
                  <td className="num">{m.days}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Chart
          type="scatter"
          data={config.data}
          options={config.options}
          height={260}
          ariaLabel='Daily gas use against average outdoor temperature, with the fitted line. Use "View as table" for monthly figures.'
        />
      )}
    </section>
  );
}

/**
 * Energy tab, Heating view (heating design §5): the home's energy signature
 * from gas readings and local temperature. All fetching and modelling is in
 * `useHeatingData`; this only lays it out. `headerSlot` gets the refresh control.
 */
export default function HeatingView({ now, onNavigate, headerSlot = null }) {
  const data = useHeatingData({ now });
  const { status, analysis } = data;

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
      {status === 'needs-location' && <LocationForm saveLocation={data.saveLocation} />}

      <p className="muted energy__status" role="status" aria-live="polite">
        {status === 'loading' ? 'Loading gas readings and temperatures…' : ''}
      </p>

      {status === 'error' && (
        <div className="panel">
          <p className="form__error" role="alert">{errorMessage(data.error)}</p>
          <button type="button" className="btn" onClick={data.refresh}>Retry</button>
        </div>
      )}

      {status === 'no-gas' && <p className="panel muted">Your Octopus account has no gas meter.</p>}

      {status === 'insufficient' && data.coverage?.reason === 'no-pattern' && (
        <p className="panel muted">
          Your gas use doesn&apos;t rise when it gets colder, so there&apos;s no heating pattern to measure. Is the
          heating electric, or are the gas units in Settings → Energy right?
        </p>
      )}
      {status === 'insufficient' && data.coverage?.reason !== 'no-pattern' && (
        <p className="panel muted">
          Needs at least {minDays} days of complete gas readings in the last 12 months, including {minColdDays} days
          below {coldC} °C and {minWarmDays} at {warmC} °C or above (have {data.coverage?.days ?? 0}:{' '}
          {data.coverage?.coldDays ?? 0} cold, {data.coverage?.warmDays ?? 0} warm).
        </p>
      )}

      {status === 'ready' && analysis && (
        <>
          <Signature analysis={analysis} />
          <YearOnYear analysis={analysis} />
          <HeatPump analysis={analysis} />
          <SignatureChart analysis={analysis} />
          <p className="muted energy__note">
            Boiler efficiency itself can&apos;t be measured from a gas meter and outdoor temperature — nothing records the
            heat the boiler delivers. Figures that need it assume {EFF_PCT}%, typical for a condensing boiler. A rising gas
            per degree from year to year is the sign to look for.
          </p>
        </>
      )}

      <p className="muted energy__credit">Weather data: Open-Meteo</p>
    </>
  );
}
