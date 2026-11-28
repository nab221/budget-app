import { useState } from 'react';
import { createPortal } from 'react-dom';
import { addMonths } from '../../engine/energy.js';
import { octopusErrorMessage } from '../../api/octopus.js';
import { OpenMeteoError, openMeteoErrorMessage } from '../../api/openMeteo.js';
import Money from '../components/Money.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { useSolarData } from './useSolarData.js';
import SolarPlanForm from './SolarPlanForm.jsx';
import SolarGrid, { quoteName } from './SolarGrid.jsx';
import SolarDetail from './SolarDetail.jsx';
import RefreshControl from './RefreshControl.jsx';
import { TARIFF_IDS, TARIFF_LABELS, hardwareLabel, monthLabel, signOf } from './format.js';

function errorMessage(error) {
  if (error?.code === 'settings' || error?.code === 'prices') return error.message;
  if (error instanceof OpenMeteoError) return openMeteoErrorMessage(error);
  return octopusErrorMessage(error);
}

/** The model's cell for a selection (`grid` by size, `quote` by index), or null. */
function resolve(model, sel) {
  if (!sel) return null;
  if (sel.kind === 'grid') {
    const rows = model.grid[sel.tariffId];
    const r = model.panelSizes.indexOf(sel.kwp);
    const c = model.batterySizes.indexOf(sel.batteryKwh);
    const cell = rows === 'unavailable' || r < 0 || c < 0 ? null : rows[r][c];
    if (!cell?.eligible) return null;
    return {
      cell,
      title: `${hardwareLabel(sel.kwp, sel.batteryKwh)} on ${TARIFF_LABELS[sel.tariffId]}`,
      source: 'typical price',
    };
  }
  const q = model.quotes[sel.index];
  const cell = q?.cells[sel.tariffId];
  if (!cell?.eligible) return null;
  const name = quoteName(q, sel.index);
  return {
    cell,
    title: `${name} (${hardwareLabel(q.kwp, q.batteryKwh)}) on ${TARIFF_LABELS[sel.tariffId]}`,
    source: `your quote: ${name}`,
  };
}

/** The ★ scenario's cell, from the grid or a quote row. */
function bestCell(model) {
  const b = model.best;
  if (!b) return null;
  if (b.source === 'quote') {
    return model.quotes[b.index]?.cells[b.tariffId] ?? null;
  }
  const rows = model.grid[b.tariffId];
  return rows === 'unavailable' ? null : rows[model.panelSizes.indexOf(b.kwp)]?.[model.batterySizes.indexOf(b.batteryKwh)] ?? null;
}

/** How the modelled yield relates to the weather (solar design §12). */
function weatherBasis(weather) {
  if (!weather?.typical) return " from this year's weather (couldn't fetch the 10-year average)";
  const pct = weather.sunnierPct;
  if (pct == null) return ' in a typical year';
  if (Math.abs(pct) <= 1) return ' in a typical year (this year was about average)';
  return ` in a typical year (this year was ${Math.abs(pct)}% ${pct > 0 ? 'sunnier' : 'duller'} than the 10-year average)`;
}

function Headline({ model, range, weather }) {
  const fs = model.freeSwitch;
  const best = model.best;
  const cell = bestCell(model);
  const sizes = best && `${best.kwp} kW + ${best.batteryKwh} kWh`;
  const what = best && (best.source === 'quote' ? `${quoteName(model.quotes[best.index], best.index)} (${sizes})` : sizes);
  const saving = fs.savingVsTodayPence;
  let free;
  if (saving == null) {
    free = (
      <p>
        Savings below are measured against {TARIFF_LABELS[fs.tariffId]} with nothing bought (we couldn&apos;t price
        your current tariff).
      </p>
    );
  } else if (saving > 0) {
    free = (
      <p>
        Free first: switching to {TARIFF_LABELS[fs.tariffId]} saves <Money pence={saving} whole />/yr
        with nothing to buy. Savings below are on top of that.
      </p>
    );
  } else {
    free = <p>You&apos;re already on the cheapest tariff without buying anything.</p>;
  }
  return (
    <section className="panel energy__solar-lines" aria-label="Summary">
      {free}
      {best && cell && (
        <p className="energy__best">
          {cell.npvPence < 0 ? 'None of these beat keeping the money in savings. Closest: ' : 'Best: '}
          {what} on {TARIFF_LABELS[best.tariffId]} —{' '}
          {cell.annualSavingPence >= 0
            ? <>adds <Money pence={cell.annualSavingPence} whole />/yr</>
            : <>costs <Money pence={-cell.annualSavingPence} whole />/yr more</>},{' '}
          {cell.paybackYears != null ? `pays back in ${cell.paybackYears} yrs` : "doesn't pay back within 25 yrs"},{' '}
          {signOf(cell.npvPence)}<Money pence={Math.abs(cell.npvPence)} whole /> vs savings over 25 yrs
        </p>
      )}
      {range && (
        <p className="muted">
          Based on {monthLabel(range.from.slice(0, 7))} – {monthLabel(addMonths(range.to, -1).slice(0, 7))} · car
          charging {Math.round(model.carKWhPerYear).toLocaleString('en-GB')} kWh/yr ({Math.round(model.carShare * 100)}%)
          · modelled yield {Math.round(model.yieldKWhPerKwp).toLocaleString('en-GB')} kWh per kW{weatherBasis(weather)}
        </p>
      )}
    </section>
  );
}

function TariffTabs({ model, value, onChange }) {
  return (
    <div className="segmented energy__tariffs" role="group" aria-label="Tariff">
      {TARIFF_IDS.map((id) => {
        const unavailable = model.grid[id] === 'unavailable';
        return (
          <button
            key={id}
            type="button"
            className={`segmented__btn${value === id ? ' is-active' : ''}`}
            aria-pressed={value === id}
            disabled={unavailable}
            onClick={() => onChange(id)}
          >
            {TARIFF_LABELS[id]}
            {model.best?.tariffId === id && <span aria-hidden="true"> ★</span>}
            {unavailable && <span className="energy__tab-note"> Prices unavailable</span>}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Energy tab, Solar view (solar design §8): what panels and a battery would
 * save, across sizes and tariffs, from the last 12 months of readings. All
 * fetching and modelling is in `useSolarData`; this only lays it out.
 * `headerSlot` (an element in the Energy header) gets the refresh control.
 */
export default function SolarView({ now, onNavigate, headerSlot = null }) {
  const data = useSolarData({ now });
  const { status, model, plan } = data;
  const [picked, setPicked] = useState(null);
  const [selected, setSelected] = useState(null);

  if (status === 'unconfigured') {
    return (
      <EmptyState title="Connect your Octopus account" hint="Add your account number and API key in Settings.">
        <button type="button" className="btn btn--primary" onClick={() => onNavigate?.('settings')}>
          Open Settings
        </button>
      </EmptyState>
    );
  }

  const available = (id) => model && model.grid[id] !== 'unavailable';
  const tariffId = model
    ? [picked, model.best?.tariffId, ...TARIFF_IDS].find((id) => id && available(id)) ?? null
    : null;
  const detail = model && selected?.tariffId === tariffId ? resolve(model, selected) : null;
  const showForm = status !== 'loading' || plan != null;

  return (
    <>
      {headerSlot && createPortal(<RefreshControl updatedAt={data.updatedAt} onRefresh={data.refresh} />, headerSlot)}
      {showForm && (
        <SolarPlanForm
          plan={plan}
          savePlan={data.savePlan}
          prompt={status === 'needs-plan' ? 'Enter your roof to see what solar would save.' : null}
        />
      )}

      <p className="muted energy__status" role="status" aria-live="polite">
        {status === 'loading' ? 'Loading readings, weather and prices…' : ''}
      </p>

      {status === 'error' && (
        <div className="panel">
          <p className="form__error" role="alert">{errorMessage(data.error)}</p>
          <button type="button" className="btn" onClick={data.refresh}>Retry</button>
        </div>
      )}

      {status === 'insufficient' && (
        <p className="panel muted">Needs 12 months of electricity readings (have {data.monthsWithReadings ?? 0})</p>
      )}

      {status === 'ready' && model && (
        <>
          <Headline model={model} range={data.range} weather={data.weather} />
          {tariffId && (
            <section className="panel energy__solar" aria-label="Solar and battery options">
              <div className="energy__tariff-row">
                <span className="muted">Tariff</span>
                <TariffTabs
                  model={model}
                  value={tariffId}
                  onChange={(id) => {
                    setPicked(id);
                    setSelected(null);
                  }}
                />
              </div>
              <SolarGrid model={model} tariffId={tariffId} selected={selected} onSelect={setSelected} />
            </section>
          )}
          {detail && (
            <SolarDetail
              title={detail.title}
              tariffId={tariffId}
              cell={detail.cell}
              source={detail.source}
              savingsRatePct={plan?.savingsRatePct ?? 4}
              onClose={() => setSelected(null)}
            />
          )}
        </>
      )}

      <p className="muted energy__credit">Weather data: Open-Meteo</p>
    </>
  );
}
