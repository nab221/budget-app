import Money from '../components/Money.jsx';
import { formatKWh, monthLabel, signOf } from './format.js';

const kWhCell = (kWh) => Math.round(kWh).toLocaleString('en-GB');

function Fact({ label, children }) {
  return (
    <div className="energy__fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * Detail for one scenario (solar design §6.6, §8): what it costs and where the
 * price came from, the year's figures, a month-by-month table, and the
 * assumptions behind the money.
 *
 * @param {{ title: string, tariffId: string, cell: object, source: string,
 *   savingsRatePct: number, onClose: () => void }} props
 */
export default function SolarDetail({ title, tariffId, cell, source, savingsRatePct, onClose }) {
  const r = cell.result;
  const hasSolar = r.solarKWh > 0;
  const solarExported = Math.max(0, r.solarKWh - r.solarToHouseKWh - r.solarToBatteryKWh - r.solarToCarKWh - r.clippedKWh);
  const exportLabel = tariffId === 'flux' ? 'Exported (solar + battery)' : 'Exported';
  // Grid charging can make "self-sufficiency" negative; it means none.
  const selfSufficiency = Math.max(0, Math.round(r.selfSufficiency * 100));

  return (
    <section className="panel energy__detail" aria-label={title}>
      <div className="panel__head">
        <h3 className="panel__title">{title}</h3>
        <button type="button" className="btn btn--sm" onClick={onClose}>Close</button>
      </div>

      <dl className="energy__facts-grid">
        <Fact label="Cost">
          <Money pence={cell.costPence} /> <span className="muted">({source})</span>
        </Fact>
        {cell.replacementPence > 0 && (
          <Fact label="Mid-life replacement (year 12)"><Money pence={cell.replacementPence} /></Fact>
        )}
        <Fact label="Saving a year vs the free switch">
          {signOf(cell.annualSavingPence)}<Money pence={Math.abs(cell.annualSavingPence)} whole />
        </Fact>
        <Fact label="Pays back">
          {cell.paybackYears != null ? `in ${cell.paybackYears} years` : 'Not within 25 years'}
        </Fact>
        <Fact label="Over 25 years">
          {signOf(cell.npvPence)}<Money pence={Math.abs(cell.npvPence)} whole /> vs savings
        </Fact>
        <Fact label="Net cost a year"><Money pence={r.costPence} whole /></Fact>
        <Fact label="Imported">{formatKWh(r.importKWh)} · <Money pence={r.importPence} whole /></Fact>
        <Fact label={exportLabel}>{formatKWh(r.exportKWh)} · <Money pence={r.exportPence} whole /></Fact>
        <Fact label="Standing charge"><Money pence={r.standingPence} whole /></Fact>
        <Fact label="Self-sufficiency">{selfSufficiency}%</Fact>
        {hasSolar && (
          <>
            <Fact label="Solar generated">{formatKWh(r.solarKWh)}</Fact>
            {r.yieldKWhPerKwp != null && <Fact label="Per kW of panels">{formatKWh(r.yieldKWhPerKwp)}</Fact>}
            <Fact label="Solar used in the house">{formatKWh(r.solarToHouseKWh)}</Fact>
            <Fact label="Solar into the battery">{formatKWh(r.solarToBatteryKWh)}</Fact>
            <Fact label="Solar into the car">{formatKWh(r.solarToCarKWh)}</Fact>
            <Fact label="Solar exported">{formatKWh(solarExported)}</Fact>
            <Fact label="Solar clipped">{formatKWh(r.clippedKWh)}</Fact>
          </>
        )}
      </dl>

      <div className="table-wrap">
        <table className="table energy__months">
          <caption className="energy__caption">Month by month</caption>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col" className="num">Solar (kWh)</th>
              <th scope="col" className="num">Self-use (kWh)</th>
              <th scope="col" className="num">Import (kWh)</th>
              <th scope="col" className="num">Export (kWh)</th>
              <th scope="col" className="num">Cost</th>
            </tr>
          </thead>
          <tbody>
            {r.months.map((m) => (
              <tr key={m.month}>
                <th scope="row">{monthLabel(m.month)}</th>
                <td className="num">{kWhCell(m.solarKWh)}</td>
                <td className="num">{kWhCell(m.selfUseKWh)}</td>
                <td className="num">{kWhCell(m.importKWh)}</td>
                <td className="num">{kWhCell(m.exportKWh)}</td>
                <td className="num"><Money pence={m.costPence} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="muted energy__note">
        Energy prices held at today&apos;s rates. Savings rate {savingsRatePct}% a year, as entered. Typical prices
        are UK guide prices from late 2026 — replace them with quotes.
      </p>
    </section>
  );
}
