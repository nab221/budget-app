import { useEffect, useRef, useState } from 'react';
import { useLiveData } from '../../db/useLiveData.js';
import { db } from '../../db/schema.js';
import { gatherEnergyConfig } from '../../db/energyData.js';
import { settings } from '../../db/settings.js';
import { createOctopusClient, octopusErrorMessage } from '../../api/octopus.js';
import { normaliseBalance, parseTariffCode } from '../../engine/energy.js';
import { formatGBP } from '../../engine/currency.js';
import Money from '../components/Money.jsx';

/** Product code of the agreement in force now (else the most recent one). */
function currentProduct(meterPoint) {
  if (!meterPoint || meterPoint.agreements.length === 0) return 'none';
  const now = Date.now();
  const live = meterPoint.agreements.find(
    (a) => Date.parse(a.from) <= now && (a.to == null || now < Date.parse(a.to))
  );
  const pick = live ?? [...meterPoint.agreements].sort((a, b) => Date.parse(b.from) - Date.parse(a.from))[0];
  return parseTariffCode(pick.tariffCode).product;
}

async function loadSection() {
  const [config, bills, privacy] = await Promise.all([
    gatherEnergyConfig(),
    db.recurringBills.toArray(),
    settings.getPrivacyMode(),
  ]);
  return { config, bills: bills.filter((b) => b.active !== false), privacy };
}

/**
 * Settings → Energy (design 2026-11-28 §6): the Octopus account number and API
 * key, which expense is the Octopus Direct Debit, and the gas meter's units.
 * Test connection checks the details and shows the balance as the app reads
 * it, so the owner can confirm the credit/debt sign against the Octopus app.
 */
export default function EnergySettings() {
  const { data } = useLiveData(loadSection, []);
  const [account, setAccount] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [test, setTest] = useState(null); // { busy } | { ok, tariffs, balancePence } | { error }
  // Each Test connection run gets an id; editing the credentials bumps it, so
  // a result for credentials that have since changed is dropped.
  const testRun = useRef(0);

  // Sync each draft only when ITS stored value changes, only once no save of
  // that field is still pending (an earlier save's refresh never replaces a
  // later one), and only if the draft hasn't been edited since it was last
  // loaded or sent — so a late save never overwrites newer typing.
  const storedAccount = data?.config.accountNumber;
  const storedKey = data?.config.apiKey;
  const synced = useRef({ account: '', key: '' }); // last value loaded or sent
  const pending = useRef({ account: 0, key: 0 }); // saves still in flight
  const adopt = (field, setter, stored) =>
    setter((draft) => {
      if (pending.current[field] > 0) return draft; // a newer save is coming
      if (draft !== synced.current[field]) return draft; // edited since: keep
      synced.current[field] = stored ?? '';
      return stored ?? '';
    });
  useEffect(() => {
    if (data) adopt('account', setAccount, storedAccount);
  }, [storedAccount, Boolean(data)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (data) adopt('key', setApiKey, storedKey);
  }, [storedKey, Boolean(data)]); // eslint-disable-line react-hooks/exhaustive-deps
  // Saves of one field run one after another, so the last value sent is
  // always the one stored.
  const queue = useRef({ account: Promise.resolve(), key: Promise.resolve() });
  const save = (field, value, saver) => {
    synced.current[field] = value;
    pending.current[field] += 1;
    const run = queue.current[field]
      .catch(() => {})
      .then(() => saver(value))
      .finally(() => { pending.current[field] -= 1; });
    queue.current[field] = run;
    run.catch(() => {}); // a failed save just leaves the stored value as it was
  };

  const editCredential = (setter) => (e) => {
    setter(e.target.value);
    testRun.current += 1;
    setTest(null);
  };

  // Only the first load shows "Loading…": re-reads after each save keep the
  // section mounted, so focus and an in-flight click aren't lost.
  if (!data) {
    return <section className="settings-group"><h3>Energy</h3><p className="muted">Loading…</p></section>;
  }

  const { config, bills, privacy } = data;

  const runTest = async () => {
    const run = ++testRun.current;
    const show = (result) => { if (run === testRun.current) setTest(result); };
    setTest({ busy: true });
    const latest = await gatherEnergyConfig();
    if (!latest.configured) {
      show({ error: 'Enter the account number and API key first.' });
      return;
    }
    const client = createOctopusClient({
      accountNumber: latest.accountNumber,
      apiKey: latest.apiKey,
      fetch: (...args) => globalThis.fetch(...args),
    });
    try {
      const acct = await client.getAccount();
      const tariffs = `Electricity: ${currentProduct(acct.electricity)} · Gas: ${currentProduct(acct.gas)}`;
      let balancePence = null;
      try {
        balancePence = normaliseBalance(await client.getBalanceRaw());
      } catch {
        balancePence = null;
      }
      show({ ok: true, tariffs, balancePence });
    } catch (err) {
      show({ error: octopusErrorMessage(err) });
    }
  };

  return (
    <section className="settings-group">
      <h3>Energy</h3>
      <p className="muted">Connect your Octopus Energy account to see usage and cost on the Energy tab.</p>

      <div className="form-row">
        <div className="field">
          <label htmlFor="octopus-account">Octopus account number</label>
          <input
            id="octopus-account"
            className="input"
            placeholder="A-1234ABCD"
            value={account}
            onChange={editCredential(setAccount)}
            onBlur={() => save('account', account, settings.setOctopusAccountNumber)}
          />
        </div>

        <div className="field">
          <label htmlFor="octopus-key">API key</label>
          <div className="input-with-action">
            <input
              id="octopus-key"
              className="input"
              type={showKey ? 'text' : 'password'}
              autoComplete="off"
              placeholder="sk_live_…"
              value={apiKey}
              onChange={editCredential(setApiKey)}
              onBlur={() => save('key', apiKey, settings.setOctopusApiKey)}
            />
            <button type="button" className="btn btn--sm" onClick={() => setShowKey((s) => !s)}>
              {showKey ? 'Hide' : 'Show'}
            </button>
          </div>
          <span className="field__hint">
            From octopus.energy → Account → Personal details → API access. Stored on this Mac only.
            It&apos;s included in JSON backups, so keep backup files private.
          </span>
        </div>
      </div>

      <div className="form-row">
        <div className="field">
          <label htmlFor="energy-dd">Direct Debit expense</label>
          <select
            id="energy-dd"
            className="input"
            value={config.ddBill ? String(config.ddBill.id) : ''}
            onChange={(e) => settings.setEnergyDirectDebitBillId(e.target.value === '' ? null : Number(e.target.value))}
          >
            <option value="">None</option>
            {bills.map((b) => (
              <option key={b.id} value={String(b.id)}>
                {/* Native options can't be blurred, so privacy mode drops the amount. */}
                {privacy ? b.label : `${b.label} — ${formatGBP(b.amountPence)}`}
              </option>
            ))}
          </select>
          <span className="field__hint">The expense on the Expenses tab that is your Octopus Direct Debit.</span>
        </div>

        <div className="field">
          <label htmlFor="energy-gas-units">Gas meter reports</label>
          <select
            id="energy-gas-units"
            className="input"
            value={config.gasUnits}
            onChange={(e) => settings.setEnergyGasUnits(e.target.value)}
          >
            <option value="m3">Cubic metres (most smart meters)</option>
            <option value="kWh">kWh (older SMETS1 meters)</option>
          </select>
          <span className="field__hint">
            If gas use looks about 11× too high on the Energy tab, choose kWh; about 11× too low, choose cubic metres.
          </span>
        </div>
      </div>

      <div className="form-row">
        <button type="button" className="btn" onClick={runTest} disabled={test?.busy}>
          Test connection
        </button>
      </div>
      {test?.busy && <p className="muted">Checking…</p>}
      {test?.error && <p className="form__error">{test.error}</p>}
      {test?.ok && (
        <div className="settings-flash">
          <p>{test.tariffs}</p>
          <p>
            Balance:{' '}
            {test.balancePence == null ? (
              'unavailable'
            ) : (
              <>
                <Money pence={Math.abs(test.balancePence)} /> {test.balancePence >= 0 ? 'in credit' : 'owed'}
              </>
            )}
            {test.balancePence != null && ' — check this matches the Octopus app.'}
          </p>
        </div>
      )}
    </section>
  );
}
