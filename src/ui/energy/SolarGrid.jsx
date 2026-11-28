import Money, { formatWholePounds } from '../components/Money.jsx';
import { TARIFF_LABELS, hardwareLabel, signOf, sizeLabel } from './format.js';

const INELIGIBLE_TITLE = 'Flux needs panels and a battery';

/** The cell's accessible label: size, tariff, payback, 25-year gain and annual saving. */
function cellLabel(name, tariffId, cell) {
  const tariff = TARIFF_LABELS[tariffId];
  if (cell.isReference) return `${name} on ${tariff}: free switch (reference)`;
  const payback = cell.paybackYears != null
    ? `pays back in ${cell.paybackYears} years`
    : "doesn't pay back within 25 years";
  const gain = `${signOf(cell.npvPence)}${formatWholePounds(Math.abs(cell.npvPence))} vs savings over 25 years`;
  const saving = cell.annualSavingPence >= 0
    ? `adds ${formatWholePounds(cell.annualSavingPence)} a year`
    : `costs ${formatWholePounds(-cell.annualSavingPence)} a year more`;
  return `${name} on ${tariff}: ${payback}, ${gain}, ${saving}`;
}

/**
 * One scenario cell: payback over the 25-year gain vs savings. The 0/0 cells
 * have nothing to buy, so they show their yearly cost against the free switch.
 */
function Cell({ cell, name, tariffId, noHardware, best, selected, onSelect }) {
  if (cell === 'unavailable' || !cell) return <td className="energy__cell-na">—</td>;
  if (!cell.eligible) {
    return (
      <td className="energy__cell-na">
        <span title={INELIGIBLE_TITLE}>—</span>
      </td>
    );
  }
  const cls = ['energy__cell', best && 'energy__cell--best', selected && 'is-selected'].filter(Boolean).join(' ');
  let main;
  let sub;
  if (cell.isReference) {
    main = 'free switch (reference)';
  } else if (noHardware) {
    main = <><Money pence={Math.abs(cell.annualSavingPence)} whole />/yr more</>;
    sub = 'vs free switch';
  } else {
    main = cell.paybackYears != null ? `${cell.paybackYears} yrs` : 'Over 25 yrs';
    const gainCls = signOf(cell.npvPence) === '+' ? 'energy__gain--up' : 'energy__gain--down';
    sub = <span className={gainCls}>{signOf(cell.npvPence)}<Money pence={Math.abs(cell.npvPence)} whole /> vs savings</span>;
  }
  return (
    <td>
      <button
        type="button"
        className={cls}
        aria-pressed={selected}
        aria-label={cellLabel(name, tariffId, cell)}
        onClick={onSelect}
      >
        <span className="energy__cell-main">
          {best && <span className="energy__star" aria-hidden="true">★ </span>}
          {main}
        </span>
        {sub && <>{' '}<span className="energy__cell-sub">{sub}</span></>}
      </button>
    </td>
  );
}

const isBestGrid = (best, tariffId, kwp, batteryKwh) =>
  best?.source === 'grid' && best.tariffId === tariffId && best.kwp === kwp && best.batteryKwh === batteryKwh;

/** Index of the quote row `best` points at (first match), or -1. */
export function bestQuoteIndex(model) {
  const b = model.best;
  if (b?.source !== 'quote') return -1;
  return model.quotes.findIndex((q) => q.label === b.label && q.kwp === b.kwp && q.batteryKwh === b.batteryKwh);
}

export const quoteName = (q, i) => q.label || `Quote ${i + 1}`;

/**
 * The scenario grid for one tariff (typical prices), and the owner's quotes
 * on the same tariff underneath. `selected` is the open detail's key.
 */
export default function SolarGrid({ model, tariffId, selected, onSelect }) {
  const rows = model.grid[tariffId];
  const tariff = TARIFF_LABELS[tariffId];
  const bestQuote = model.best?.tariffId === tariffId ? bestQuoteIndex(model) : -1;
  if (rows === 'unavailable') return null;

  return (
    <>
      <div className="table-wrap">
        <table className="table energy__solar-grid">
          <caption className="energy__caption">Payback and 25-year gain on {tariff}</caption>
          <thead>
            <tr>
              <td />
              {model.batterySizes.map((b) => (
                <th key={b} scope="col">{b > 0 ? `${b} kWh` : 'No battery'}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {model.panelSizes.map((kwp, r) => (
              <tr key={kwp}>
                <th scope="row">{kwp > 0 ? `${kwp} kW` : 'No panels'}</th>
                {model.batterySizes.map((b, c) => (
                  <Cell
                    key={b}
                    cell={rows[r]?.[c]}
                    name={sizeLabel(kwp, b)}
                    tariffId={tariffId}
                    noHardware={kwp === 0 && b === 0}
                    best={isBestGrid(model.best, tariffId, kwp, b)}
                    selected={selected?.kind === 'grid' && selected.tariffId === tariffId && selected.kwp === kwp && selected.batteryKwh === b}
                    onSelect={() => onSelect({ kind: 'grid', tariffId, kwp, batteryKwh: b })}
                  />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted energy__note">Priced at typical UK prices — add installers&apos; quotes under Your roof &amp; costs.</p>

      {model.quotes.length > 0 && (
        <div className="table-wrap">
          <table className="table energy__solar-grid">
            <caption className="energy__caption">Your quotes</caption>
            <thead>
              <tr>
                <th scope="col">Quote</th>
                <th scope="col">Size</th>
                <th scope="col" className="num">Price</th>
                <th scope="col">{tariff}</th>
              </tr>
            </thead>
            <tbody>
              {model.quotes.map((q, i) => (
                <tr key={i /* quotes have no id; their order is stable */}>
                  <th scope="row">{quoteName(q, i)}</th>
                  <td>{hardwareLabel(q.kwp, q.batteryKwh)}</td>
                  <td className="num"><Money pence={q.pricePence} whole /></td>
                  <Cell
                    cell={q.cells[tariffId]}
                    name={`${quoteName(q, i)} (${sizeLabel(q.kwp, q.batteryKwh)})`}
                    tariffId={tariffId}
                    noHardware={false}
                    best={i === bestQuote}
                    selected={selected?.kind === 'quote' && selected.tariffId === tariffId && selected.index === i}
                    onSelect={() => onSelect({ kind: 'quote', tariffId, index: i })}
                  />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
