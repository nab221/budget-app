import Money from '../components/Money.jsx';

/**
 * Direct Debit panel (design §4): what you pay (linked Expenses bill), the
 * Octopus balance, the last 12 months' cost, and the suggested monthly DD.
 */
export default function DirectDebitPanel({ dd, onNavigate }) {
  const diff = dd.youPayPence != null && dd.suggestedMonthlyPence != null
    ? dd.suggestedMonthlyPence - dd.youPayPence
    : null;

  return (
    <section className="panel" aria-label="Direct Debit">
      <div className="panel__head">
        <h3 className="panel__title">Direct Debit</h3>
      </div>
      <div className="kpi-row">
        <div className="stat">
          <span className="stat__label">You pay</span>
          {dd.youPayPence != null ? (
            <span className="stat__value"><Money pence={dd.youPayPence} />/mo</span>
          ) : (
            <button type="button" className="linkbtn" onClick={() => onNavigate?.('settings')}>
              Link your Octopus Direct Debit in Settings
            </button>
          )}
        </div>

        <div className="stat">
          <span className="stat__label">Suggested</span>
          {dd.suggestedMonthlyPence != null ? (
            <>
              <span className="stat__value"><Money pence={dd.suggestedMonthlyPence} />/mo</span>
              {diff != null && (
                <span className="stat__sub muted">
                  {diff === 0 ? (
                    'Same as you pay now'
                  ) : (
                    <><Money pence={Math.abs(diff)} />/mo {diff > 0 ? 'more' : 'less'} than you pay now</>
                  )}
                </span>
              )}
            </>
          ) : (
            <span className="stat__sub muted">
              {{
                history: `Needs 12 months of readings (have ${dd.monthsAvailable})`,
                price: 'Needs a current tariff price for each fuel',
                balance: 'Needs your Octopus balance — try ↻',
              }[dd.withheld] ?? 'Not available'}
            </span>
          )}
        </div>

        <div className="stat">
          <span className="stat__label">Octopus balance</span>
          {dd.balancePence != null ? (
            <span className="stat__value">
              <Money pence={Math.abs(dd.balancePence)} /> {dd.balancePence >= 0 ? 'credit' : 'owed'}
            </span>
          ) : (
            <span className="stat__sub muted">Balance unavailable</span>
          )}
        </div>

        <div className="stat">
          <span className="stat__label">Last 12 months cost</span>
          <span className="stat__value"><Money pence={dd.last12CostPence} /></span>
        </div>
      </div>
    </section>
  );
}
