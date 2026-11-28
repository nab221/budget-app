import { useState } from 'react';
import { londonDay, periodRange, shiftPeriod } from '../engine/energy.js';
import { octopusErrorMessage } from '../api/octopus.js';
import PeriodSelector from './components/PeriodSelector.jsx';
import EmptyState from './components/EmptyState.jsx';
import { useEnergyData } from './energy/useEnergyData.js';
import DirectDebitPanel from './energy/DirectDebitPanel.jsx';
import FuelCards from './energy/FuelCards.jsx';
import CostChart from './energy/CostChart.jsx';
import SolarView from './energy/SolarView.jsx';
import HeatingView from './energy/HeatingView.jsx';
import InsightsView from './energy/InsightsView.jsx';
import RefreshControl from './energy/RefreshControl.jsx';
import { periodLabel } from './energy/format.js';

const VIEWS = [
  { value: 'usage', label: 'Usage' },
  { value: 'insights', label: 'Insights' },
  { value: 'solar', label: 'Solar' },
  { value: 'heating', label: 'Heating' },
];

const PERIODS = [
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
];

/**
 * Energy tab (design `specs/2026-11-28-energy-tab-design.md`): electricity and
 * gas usage and cost from the Octopus API, and the Direct Debit check. Fetched
 * live and computed at read time — nothing is stored. The Solar view (design
 * `specs/2026-11-28-solar-sizing-design.md` §8) sits behind a Usage | Solar
 * switch; it always opens on Usage. `now` is for tests.
 */
export default function Energy({ onNavigate, now }) {
  const today = londonDay((now ?? new Date()).toISOString());
  const [period, setPeriod] = useState('month');
  const [anchor, setAnchor] = useState(today.slice(0, 7));
  const [view, setView] = useState('usage');
  const [viewSlot, setViewSlot] = useState(null);
  const data = useEnergyData({ period, anchor, now });

  const changePeriod = (next) => {
    if (next === period) return;
    if (next === 'year') setAnchor(anchor.slice(0, 4));
    else setAnchor(anchor === today.slice(0, 4) ? today.slice(0, 7) : `${anchor}-12`);
    setPeriod(next);
  };
  const nextDisabled = periodRange(period, shiftPeriod(period, anchor, 1)).from > today;

  return (
    <div className="screen">
      <header className="screen__head">
        <h2>Energy</h2>
        {data.status !== 'unconfigured' && (
          <div className="screen__head-actions">
            <PeriodSelector value={view} onChange={setView} options={VIEWS} label="View" />
            {view === 'usage' && (
              <>
                <PeriodSelector value={period} onChange={changePeriod} options={PERIODS} />
                <div className="taxyear-nav" role="group" aria-label="Period">
                  <button
                    type="button"
                    className="btn btn--sm"
                    aria-label="Previous period"
                    onClick={() => setAnchor((a) => shiftPeriod(period, a, -1))}
                  >
                    ‹
                  </button>
                  <span className="taxyear-nav__label">{periodLabel(period, anchor)}</span>
                  <button
                    type="button"
                    className="btn btn--sm"
                    aria-label="Next period"
                    disabled={nextDisabled}
                    onClick={() => setAnchor((a) => shiftPeriod(period, a, 1))}
                  >
                    ›
                  </button>
                </div>
                <RefreshControl updatedAt={data.updatedAt} onRefresh={data.refresh} />
              </>
            )}
            {/* The other views portal their own refresh control into this slot. */}
            {view !== 'usage' && <span ref={setViewSlot} className="energy__head-slot" />}
          </div>
        )}
      </header>

      {data.status === 'unconfigured' && (
        <EmptyState title="Connect your Octopus account" hint="Add your account number and API key in Settings.">
          <button type="button" className="btn btn--primary" onClick={() => onNavigate?.('settings')}>
            Open Settings
          </button>
        </EmptyState>
      )}

      {data.status !== 'unconfigured' && view === 'solar' && <SolarView now={now} onNavigate={onNavigate} headerSlot={viewSlot} />}
      {data.status !== 'unconfigured' && view === 'insights' && <InsightsView now={now} onNavigate={onNavigate} headerSlot={viewSlot} />}
      {data.status !== 'unconfigured' && view === 'heating' && <HeatingView now={now} onNavigate={onNavigate} headerSlot={viewSlot} />}

      {view === 'usage' && data.status === 'error' && (
        <div className="panel">
          <p className="form__error" role="alert">
            {data.error?.code === 'settings' ? data.error.message : octopusErrorMessage(data.error)}
          </p>
          {['network', 'http', 'settings'].includes(data.error?.code) || !data.error?.code ? (
            <button type="button" className="btn" onClick={data.refresh}>Retry</button>
          ) : null}
        </div>
      )}

      {view === 'usage' && (
        <p className="muted energy__status" role="status" aria-live="polite">
          {data.status === 'loading' && !data.view ? 'Loading from Octopus…' : ''}
        </p>
      )}

      {view === 'usage' && data.dd && data.status !== 'error' && <DirectDebitPanel dd={data.dd} onNavigate={onNavigate} />}
      {view === 'usage' && data.view && data.status !== 'error' && (
        <div className={data.status === 'loading' ? 'energy--stale' : undefined}>
          <FuelCards view={data.view} period={data.view.period} comparisonFrom={data.view.comparisonFrom} />
          <CostChart chart={data.view.chart} period={data.view.period} />
        </div>
      )}
    </div>
  );
}
