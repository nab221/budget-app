import { useEffect, useState } from 'react';
import { toPence } from '../../engine/currency.js';
import Money from '../components/Money.jsx';
import CurrencyInput from '../components/CurrencyInput.jsx';
import { hardwareLabel } from './format.js';

const FACINGS = [
  { value: 'S', label: 'South' },
  { value: 'SE', label: 'South-east' },
  { value: 'SW', label: 'South-west' },
  { value: 'E', label: 'East' },
  { value: 'W', label: 'West' },
];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DEFAULT_DAYS = [0, 2, 4, 5, 6];

export const planComplete = (plan) =>
  Boolean(plan && plan.latitude != null && plan.longitude != null && plan.maxKwp != null);

const str = (v) => (v == null ? '' : String(v));
const num = (s) => {
  if (String(s).trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const toDraft = (plan) => ({
  latitude: str(plan?.latitude),
  longitude: str(plan?.longitude),
  facing: plan?.facing ?? 'S',
  pitchDeg: str(plan?.pitchDeg ?? 35),
  maxKwp: str(plan?.maxKwp),
  carHomeDays: plan?.carHomeDays ?? DEFAULT_DAYS,
  savingsRatePct: str(plan?.savingsRatePct ?? 4),
});

const fromDraft = (d, quotes) => ({
  latitude: num(d.latitude),
  longitude: num(d.longitude),
  facing: d.facing,
  pitchDeg: num(d.pitchDeg) ?? 35,
  maxKwp: num(d.maxKwp),
  carHomeDays: [...d.carHomeDays].sort((a, b) => a - b),
  savingsRatePct: num(d.savingsRatePct) ?? 4,
  quotes,
});

function roofError(p) {
  if (p.latitude == null || p.longitude == null || p.maxKwp == null) {
    return 'Enter the latitude, longitude and the most panels your roof can take.';
  }
  if (Math.abs(p.latitude) > 90 || Math.abs(p.longitude) > 180) return 'That latitude or longitude is out of range.';
  if (!(p.maxKwp > 0 && p.maxKwp <= 50)) return 'Enter a roof size between 0 and 50 kW.';
  return null;
}

/** `4.5 kW max · south · 35° · car home 5 days` */
function summary(plan) {
  const facing = FACINGS.find((f) => f.value === plan.facing)?.label.toLowerCase() ?? plan.facing;
  const n = plan.carHomeDays.length;
  return `${plan.maxKwp} kW max · ${facing} · ${plan.pitchDeg}° · car home ${n} ${n === 1 ? 'day' : 'days'}`;
}

const EMPTY_QUOTE = { label: '', kwp: '', batteryKwh: '', price: null };

/**
 * "Your roof & costs" (solar design §4): the roof, car and savings inputs and
 * the installers' quotes. Edits stay local until Save — every save re-runs the
 * whole model — and adding or removing a quote saves straight away. Collapses
 * to a one-line summary once the roof is entered.
 */
export default function SolarPlanForm({ plan, savePlan, prompt }) {
  const complete = planComplete(plan);
  const [open, setOpen] = useState(!complete);
  const [draft, setDraft] = useState(() => toDraft(plan));
  const [quote, setQuote] = useState(EMPTY_QUOTE);
  const [error, setError] = useState(null);
  const quotes = plan?.quotes ?? [];

  // Re-sync when the saved plan changes (first load, or after a save).
  const { quotes: _ignored, ...roof } = plan ?? {};
  const roofKey = JSON.stringify(roof);
  useEffect(() => {
    setDraft(toDraft(plan));
  }, [roofKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const toggleDay = (day) =>
    set({ carHomeDays: draft.carHomeDays.includes(day) ? draft.carHomeDays.filter((d) => d !== day) : [...draft.carHomeDays, day] });

  const save = (next, onSaved) => {
    setError(null);
    Promise.resolve(savePlan(next)).then(onSaved, () => setError("Couldn't save — try again."));
  };

  const saveRoof = () => {
    const next = fromDraft(draft, quotes);
    const problem = roofError(next);
    if (problem) {
      setError(problem);
      return;
    }
    save(next, () => setOpen(false));
  };

  const addQuote = () => {
    // Blank is none; anything else must be a plain number (no "4.3kW" or "4,3").
    const size = (s) => (String(s).trim() === '' ? 0 : num(s));
    const kwp = size(quote.kwp);
    const batteryKwh = size(quote.batteryKwh);
    if (kwp == null || kwp < 0) {
      setError('Enter panel size in kW, e.g. 4.3');
      return;
    }
    if (batteryKwh == null || batteryKwh < 0) {
      setError('Enter battery size in kWh, e.g. 9.5');
      return;
    }
    const pricePence = quote.price == null ? 0 : toPence(quote.price);
    if ((kwp === 0 && batteryKwh === 0) || pricePence <= 0) {
      setError("Enter the quote's panels or battery size, and its price.");
      return;
    }
    const base = plan ?? fromDraft(draft, []);
    save({ ...base, quotes: [...quotes, { label: quote.label.trim(), kwp, batteryKwh, pricePence }] }, () => setQuote(EMPTY_QUOTE));
  };

  const removeQuote = (i) => save({ ...plan, quotes: quotes.filter((_, j) => j !== i) });

  return (
    <section className="panel energy__plan" aria-label="Your roof & costs">
      <button type="button" className="energy__plan-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Your roof &amp; costs <span aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {!open && complete && <p className="muted energy__plan-summary">{summary(plan)}</p>}
      {prompt && <p className="energy__plan-prompt">{prompt}</p>}

      {open && (
        <div className="form">
          <div className="form-row">
            <div className="field">
              <label htmlFor="solar-lat">Latitude</label>
              <input id="solar-lat" className="input" inputMode="decimal" value={draft.latitude} onChange={(e) => set({ latitude: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="solar-lon">Longitude</label>
              <input id="solar-lon" className="input" inputMode="decimal" value={draft.longitude} onChange={(e) => set({ longitude: e.target.value })} />
            </div>
          </div>
          <span className="field__hint">Decimal degrees — right-click your roof in a map app to copy them.</span>
          <div className="form-row">
            <div className="field">
              <label htmlFor="solar-facing">Roof faces</label>
              <select id="solar-facing" className="input" value={draft.facing} onChange={(e) => set({ facing: e.target.value })}>
                {FACINGS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="solar-pitch">Roof pitch (°)</label>
              <input id="solar-pitch" className="input" inputMode="decimal" value={draft.pitchDeg} onChange={(e) => set({ pitchDeg: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="solar-max">Most panels the roof takes (kW)</label>
              <input id="solar-max" className="input" inputMode="decimal" value={draft.maxKwp} onChange={(e) => set({ maxKwp: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="solar-rate">Savings rate (% a year, after tax)</label>
              <input id="solar-rate" className="input" inputMode="decimal" value={draft.savingsRatePct} onChange={(e) => set({ savingsRatePct: e.target.value })} />
            </div>
          </div>
          <fieldset className="energy__days">
            <legend>Car usually home in daylight</legend>
            {DAYS.map((d, i) => (
              <label key={d} className="checkbox">
                <input type="checkbox" checked={draft.carHomeDays.includes(i)} onChange={() => toggleDay(i)} />
                {d}
              </label>
            ))}
          </fieldset>
          <div className="form__actions form__actions--left">
            <button type="button" className="btn btn--primary" onClick={saveRoof}>Save</button>
          </div>

          <h4 className="energy__plan-sub">Installers&apos; quotes</h4>
          {quotes.length > 0 && (
            <ul className="energy__quotes">
              {quotes.map((q, i) => {
                const name = q.label || `Quote ${i + 1}`;
                return (
                  <li key={i /* quotes have no id; their order is stable */}>
                    <span>{name}</span>
                    <span className="muted">{hardwareLabel(q.kwp, q.batteryKwh)}</span>
                    <Money pence={q.pricePence} />
                    <button type="button" className="btn btn--sm" aria-label={`Remove ${name}`} onClick={() => removeQuote(i)}>
                      Remove
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="form-row">
            <div className="field">
              <label htmlFor="solar-q-label">Quote name</label>
              <input id="solar-q-label" className="input" maxLength={60} value={quote.label} onChange={(e) => setQuote((q) => ({ ...q, label: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="solar-q-kwp">Panels (kW)</label>
              <input id="solar-q-kwp" className="input" inputMode="decimal" value={quote.kwp} onChange={(e) => setQuote((q) => ({ ...q, kwp: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="solar-q-kwh">Battery (kWh)</label>
              <input id="solar-q-kwh" className="input" inputMode="decimal" value={quote.batteryKwh} onChange={(e) => setQuote((q) => ({ ...q, batteryKwh: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="solar-q-price">Price</label>
              <CurrencyInput id="solar-q-price" value={quote.price} onChange={(price) => setQuote((q) => ({ ...q, price }))} />
            </div>
            <button type="button" className="btn" onClick={addQuote}>Add quote</button>
          </div>
          {error && <p className="form__error" role="alert">{error}</p>}
        </div>
      )}
    </section>
  );
}
