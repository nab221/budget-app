import { useMemo, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { formatGBP, fromPence } from '../../engine/currency.js';
import { useChartTokens } from '../components/useChartTokens.js';
import Chart from '../components/Chart.jsx';
import Money from '../components/Money.jsx';

const SERIES = [
  { key: 'electricityPence', label: 'Electricity' },
  { key: 'gasPence', label: 'Gas' },
];

/**
 * Cost per day (month view) or per month (year view), stacked electricity +
 * gas, with the "view as table" fallback every chart in the app carries.
 */
export default function CostChart({ chart, period }) {
  const [asTable, setAsTable] = useState(false);
  const tokens = useChartTokens();
  const label = (key) => (period === 'month' ? format(parseISO(key), 'd') : format(parseISO(`${key}-01`), 'MMM'));
  const longLabel = (key) => (period === 'month' ? format(parseISO(key), 'EEE d MMM') : format(parseISO(`${key}-01`), 'MMMM yyyy'));

  const config = useMemo(() => ({
    data: {
      labels: chart.map((r) => label(r.key)),
      datasets: SERIES.map((s, i) => ({
        label: s.label,
        data: chart.map((r) => fromPence(r[s.key])),
        backgroundColor: tokens.series[i],
        borderColor: tokens.surface,
        borderWidth: { top: i === 0 ? 0 : 2 },
        borderSkipped: false,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      scales: {
        x: { stacked: true, grid: { display: false }, ticks: { color: tokens.muted }, border: { color: tokens.border } },
        y: {
          stacked: true,
          grid: { color: tokens.border },
          border: { display: false },
          ticks: { color: tokens.muted, callback: (v) => `£${Number(v).toLocaleString('en-GB')}` },
        },
      },
      plugins: {
        legend: { position: 'bottom', labels: { color: tokens.text, boxWidth: 12, boxHeight: 12 } },
        tooltip: { callbacks: { label: (item) => `${item.dataset.label}: ${formatGBP(Math.round(item.parsed.y * 100))}` } },
      },
    },
  }), [chart, tokens, period]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="panel">
      <div className="panel__head">
        <h3 className="panel__title">{period === 'month' ? 'Cost per day' : 'Cost per month'}</h3>
        <button type="button" className="btn btn--sm" onClick={() => setAsTable((v) => !v)}>
          {asTable ? 'View as chart' : 'View as table'}
        </button>
      </div>
      {asTable ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{period === 'month' ? 'Day' : 'Month'}</th>
                {SERIES.map((s) => <th key={s.key} className="num">{s.label}</th>)}
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {chart.map((r) => (
                <tr key={r.key}>
                  <td>{longLabel(r.key)}</td>
                  {SERIES.map((s) => <td key={s.key} className="num"><Money pence={r[s.key]} /></td>)}
                  <td className="num"><Money pence={r.electricityPence + r.gasPence} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Chart
          type="bar"
          data={config.data}
          options={config.options}
          height={240}
          ariaLabel={`Energy cost per ${period === 'month' ? 'day' : 'month'}, stacked electricity and gas. Use "View as table" for the figures.`}
        />
      )}
    </section>
  );
}
