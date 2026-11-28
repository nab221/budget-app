# Energy Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A top-level Energy tab showing electricity and gas usage (kWh) and cost (£, inc standing charges) per month/year, plus a Direct Debit panel comparing cost with what is paid and suggesting a monthly DD, all fetched live from the Octopus API.

**Architecture:** A pure engine (`src/engine/energy.js`) does all costing, aggregation and the DD maths in integer pence. A small fetch-injected client (`src/api/octopus.js`) talks to Octopus REST + GraphQL. A hook (`useEnergyData`) owns fetching, an in-memory session cache and abort. Settings hold account number, API key, linked DD bill id and gas units. Nothing else is persisted.

**Tech Stack:** React 18 (JSX), Vitest + Testing Library, Dexie (settings only), chart.js via `src/ui/components/Chart.jsx`.

**Spec:** `specs/2026-11-28-energy-tab-design.md` (read it first; this plan argues from it).

## Global Constraints

- Money results are **integer pence**; unit rates/standing charges are passed verbatim as fractional pence (`value_inc_vat`).
- Round **once per period**: day rows keep fractional pence; `summarise`, `bucket` and `gapFilledMonths` round energy and standing separately to integer pence. *(Revised after the final review; per-day rounding billed 53.35p/day as 53p.)*
- Day boundaries are **Europe/London** local dates, independent of the machine TZ.
- Gas: `kWh = m³ × 1.02264 × 39.5 ÷ 3.6` when `energyGasUnits === 'm3'` (default).
- Rates: keep rows with `payment_method` `DIRECT_DEBIT` or `null`.
- Never persist readings, rates, balances or computed rows. No schema version bump.
- No `innerHTML`, no `window.*` handler globals, no inline `onclick=`.
- Money on screen goes through `Money` (privacy blur).
- Every new engine test must also pass under `npm run test:tz`.
- Branch: work on `energy-tab`, never commit to `main`.

## Review Focus

1. **Clock-change days** (25 Oct 2026 has 50 half-hours, 29 Mar 2026 has 46): every slot lands on its London day, none leak to neighbours → test in Task 2.
2. **Rate paging**: an Agile/IOG year has thousands of rate rows across pages; the client must follow `next` for rates as well as readings → test in Task 4.
3. **In-progress period comparison**: viewing the current month on the 28th must compare with the first 27 days of the same month last year, not the whole month (else it always shows ▼70%) → test in Task 1.
4. **Linked DD bill deleted, inactive, or not monthly** (quarterly/annual): deleted/inactive → "link your DD" prompt; other frequencies → monthly equivalent → test in Task 3.
5. **Fast ‹ › clicking**: a slow earlier response must not overwrite the newer period's data → test in Task 6.

---

### Task 1: Engine — tariff codes, gas, London days, periods

**Files:**
- Create: `src/engine/energy.js`
- Test: `src/engine/energy.test.js`

**Interfaces:**
- Produces:
  - `parseTariffCode(code: string) -> { fuel: 'electricity'|'gas', registers: number, product: string, region: string }`
  - `isIntelligentGo(product: string) -> boolean` — true for `/^(INTELLI|IOG)-/`
  - `GAS_VOLUME_CORRECTION = 1.02264`, `GAS_CALORIFIC_VALUE = 39.5`, `m3ToKWh(m3: number) -> number`
  - `londonDay(isoInstant: string) -> 'yyyy-MM-dd'` (via `Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' })`)
  - `periodRange(period: 'month'|'year', anchor: string) -> { from, to }` — anchor `'yyyy-MM'` or `'yyyy'`; `to` exclusive
  - `shiftPeriod(period, anchor, delta: number) -> string`
  - `comparisonRange(period, anchor, today: 'yyyy-MM-dd') -> { from, to }` — same period a year earlier, truncated to the elapsed days when `today` falls inside the viewed period
  - `percentChange(current: number, previous: number) -> number|null` — null when previous is 0/null

- [ ] **Step 1: Create branch and commit the design doc**

```bash
git checkout -b energy-tab
git add specs/2026-11-28-energy-tab-design.md specs/2026-11-28-energy-tab-plan.md
git commit -m "Energy tab: design and plan"
```

- [ ] **Step 2: Write the failing tests**

```js
expect(parseTariffCode('E-1R-VAR-22-11-01-C')).toEqual({ fuel: 'electricity', registers: 1, product: 'VAR-22-11-01', region: 'C' });
expect(parseTariffCode('G-1R-VAR-22-11-01-C').fuel).toBe('gas');
expect(parseTariffCode('E-2R-VAR-22-11-01-A').registers).toBe(2);
expect(parseTariffCode('E-1R-INTELLI-VAR-22-10-14-C').product).toBe('INTELLI-VAR-22-10-14');
expect(isIntelligentGo('INTELLI-VAR-22-10-14')).toBe(true);
expect(isIntelligentGo('IOG-SMB-VAR-26-11-04')).toBe(true);
expect(isIntelligentGo('VAR-22-11-01')).toBe(false);
expect(m3ToKWh(100)).toBeCloseTo(1122.06, 2);
expect(londonDay('2026-06-30T23:00:00Z')).toBe('2026-07-01'); // BST
expect(londonDay('2026-12-31T23:30:00Z')).toBe('2026-12-31'); // GMT
expect(periodRange('month', '2026-10')).toEqual({ from: '2026-10-01', to: '2026-11-01' });
expect(periodRange('year', '2026')).toEqual({ from: '2026-01-01', to: '2027-01-01' });
expect(shiftPeriod('month', '2026-01', -1)).toBe('2025-12');
expect(shiftPeriod('year', '2026', 1)).toBe('2027');
expect(comparisonRange('month', '2026-10', '2026-11-28')).toEqual({ from: '2025-10-01', to: '2025-11-01' });
expect(comparisonRange('month', '2026-11', '2026-11-28')).toEqual({ from: '2025-11-01', to: '2025-11-28' });
expect(comparisonRange('year', '2026', '2026-11-28')).toEqual({ from: '2025-01-01', to: '2025-11-28' });
expect(percentChange(110, 100)).toBeCloseTo(10);
expect(percentChange(5, 0)).toBeNull();
```

- [ ] **Step 3: Run to verify they fail** — `npx vitest run src/engine/energy.test.js` → FAIL (module not found).
- [ ] **Step 4: Implement the functions above in `src/engine/energy.js`.** Date arithmetic on `'yyyy-MM-dd'` strings only (pattern of `plan.js`), no local-time `Date` methods.
- [ ] **Step 5: Run** `npx vitest run src/engine/energy.test.js` and `npm run test:tz -- src/engine/energy.test.js` → PASS.
- [ ] **Step 6: Commit** — `git commit -am "Energy engine: tariff codes, gas conversion, London days, periods"` (add the new files first).

---

### Task 2: Engine — daily costing and period summary

**Files:**
- Modify: `src/engine/energy.js`
- Test: `src/engine/energy.test.js`

**Interfaces:**
- Consumes: Task 1 helpers.
- Produces (shared shapes — used verbatim by Tasks 3, 4, 6, 7):
  - `Reading = { start: string /* ISO instant */, kWh: number }` (gas already converted)
  - `Rate = { from: string, to: string|null, value: number }` (p inc VAT)
  - `Agreement = { tariffCode: string, from: string, to: string|null }`
  - `FuelData = { fuel, agreements: Agreement[], readings: Reading[], unitRates: Rate[], standingCharges: Rate[] }`
  - `rateAt(rates: Rate[], isoInstant: string) -> number|null`
  - `costDays(data: FuelData, from: 'yyyy-MM-dd', to: 'yyyy-MM-dd' /* exclusive */) -> DayCost[]`
    where `DayCost = { day, kWh, energyPence, standingPence, totalPence, hasReadings, approximate, unsupported }`
  - `summarise(days: DayCost[]) -> { kWh, energyPence, standingPence, totalPence, daysWithReadings, dayCount, approximate }`
  - `bucket(days: DayCost[], by: 'day'|'month') -> { key: string, totalPence: number, kWh: number }[]`

Rules (from the design): the agreement and standing charge for a day are looked up at `${day}T12:00:00Z`; a day with no agreement gets standing 0; a day under an `E-2R` agreement is `unsupported: true`, `hasReadings: false`, energy 0; a day under an Intelligent Go product is `approximate: true`; a slot with no unit rate contributes kWh but not cost.

- [ ] **Step 1: Write the failing tests**

```js
// flat day: 48 × 0.5 kWh at 24.5p, standing 53.35p/day
const day = costDays(fixture({ day: '2026-11-10', slots: 48, kWh: 0.5, rate: 24.5, standing: 53.35 }), '2026-11-10', '2026-11-11');
expect(day).toEqual([{ day: '2026-11-10', kWh: 24, energyPence: 588, standingPence: 53.35, totalPence: 641.35, hasReadings: true, approximate: false, unsupported: false, unpriced: false }]);
// rate change at 2026-09-30T23:00:00Z: a slot at 2026-09-30T23:00Z (London 1 Oct) uses the new rate
// gap day inside an agreement: standingPence counted, hasReadings false, energyPence 0
// clock change: 50 slots of 1 kWh from 2026-10-24T23:00:00Z → costDays(..., '2026-10-24', '2026-10-27')
//   gives kWh [0, 50, 0] for 24th/25th/26th
// spring forward: 46 slots from 2026-03-29T00:00:00Z (London day 29 Mar is 23 h) all land on 2026-03-29
// IOG agreement (tariff 'E-1R-INTELLI-VAR-22-10-14-C') → approximate true
// E-2R agreement → unsupported true, hasReadings false, energyPence 0
expect(summarise(days)).toMatchObject({ daysWithReadings: 27, dayCount: 30 });
expect(bucket(day, 'day')).toEqual([{ key: '2026-11-10', totalPence: 641, kWh: 24 }]);
expect(bucket(day, 'month')).toEqual([{ key: '2026-11', totalPence: 641, kWh: 24 }]);
```

The implementer writes a small `fixture(...)` builder in the test file.

- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement.** Group readings by `londonDay(start)` once (Map), then walk days `from`→`to`.
- [ ] **Step 4: Run** both `npx vitest run src/engine/energy.test.js` and `npm run test:tz -- src/engine/energy.test.js` → PASS.
- [ ] **Step 5: Commit** — "Energy engine: daily costing, summary and buckets".

---

### Task 3: Engine — last 12 months, current price, suggested DD

**Files:**
- Modify: `src/engine/energy.js`
- Test: `src/engine/energy.test.js`

**Interfaces:**
- Consumes: `costDays`, `DayCost`, `FuelData`, `rateAt`; `annualisedBillPence` from `src/engine/spending.js`.
- Produces:
  - `last12MonthsRange(today: 'yyyy-MM-dd') -> { from, to }` — `('2026-11-28')` → `{ from: '2025-11-01', to: '2026-11-01' }`
  - `gapFilledMonths(days: DayCost[]) -> { month, kWh, energyPence, standingPence, missing: boolean }[]` — gap days filled with that month's per-reading-day average kWh and energy; `missing` when the month has no reading days
  - `currentPrices(data: FuelData, nowIso: string) -> { unitRate: number|null, standingCharge: number|null }` — current agreement = the one covering `nowIso`. If the unit rates covering the 48 h before `nowIso` have one distinct value → that value; else the kWh-weighted average rate of the last 30 days' readings since the current agreement began.
  - `suggestDirectDebit({ fuels: { months, prices }[], balancePence: number|null }) -> { projectedAnnualPence: number|null, suggestedMonthlyPence: number|null, monthsAvailable: number, withheld: 'history'|'price'|'balance'|null }` — `projected = Σ fuel (Σ months kWh × unitRate + 365 × standingCharge)`; `suggested = max(0, ceil((projected − balance) / 12 / 100) × 100)`; null unless every fuel has 12 non-missing months; `monthsAvailable` = the smallest count across fuels; a null (unavailable) `balancePence` withholds the suggestion (`withheld: 'balance'`) while a numeric 0 is valid. *(Revised after the final review.)*
  - `monthlyDirectDebitPence(bill | null) -> number|null` — `null` for missing or `active === false`; else `Math.round(annualisedBillPence(bill) / 12)`.
  - `normaliseBalance(raw: number) -> number` — **the one place the GraphQL sign is interpreted**; returns positive = in credit. Initial implementation: `return raw;` with a comment pointing at design §6 (owner confirms in verification, Task 8).

- [ ] **Step 1: Write the failing tests**

```js
expect(last12MonthsRange('2026-11-28')).toEqual({ from: '2025-11-01', to: '2026-11-01' });
// Nov 2026: 27 of 30 days with 10 kWh / 250p energy each
expect(gapFilledMonths(nov)[0]).toMatchObject({ month: '2026-11', kWh: 300, energyPence: 7500, missing: false });
// a month with no readings → missing: true

const elec = { months: twelve(200), prices: { unitRate: 26.5956, standingCharge: 53.35 } };
const gas = { months: twelve(1000), prices: { unitRate: 6.2, standingCharge: 29.24 } };
expect(suggestDirectDebit({ fuels: [elec, gas], balancePence: 4800 })).toEqual({ projectedAnnualPence: 168375, suggestedMonthlyPence: 13700, monthsAvailable: 12 });
expect(suggestDirectDebit({ fuels: [elec, gas], balancePence: -4800 }).suggestedMonthlyPence).toBe(14500);
expect(suggestDirectDebit({ fuels: [elec, gas], balancePence: 200000 }).suggestedMonthlyPence).toBe(0);
expect(suggestDirectDebit({ fuels: [{ ...elec, months: eleven(200) }, gas], balancePence: 0 })).toMatchObject({ suggestedMonthlyPence: null, monthsAvailable: 11 });

expect(monthlyDirectDebitPence({ amountPence: 12000, frequency: 'monthly', active: true })).toBe(12000);
expect(monthlyDirectDebitPence({ amountPence: 36000, frequency: 'quarterly', active: true })).toBe(12000);
expect(monthlyDirectDebitPence({ amountPence: 12000, frequency: 'monthly', active: false })).toBeNull();
expect(monthlyDirectDebitPence(null)).toBeNull();

// currentPrices: flat → rate in force now; after a 1 Oct price change, the new rate (not September's average)
```

`projectedAnnualPence` is rounded to integer pence (168374.79 → 168375). Check `BILL_FREQUENCIES` in `src/db/repositories.js` for the exact quarterly key.

- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** normal + `test:tz` → PASS.
- [ ] **Step 5: Commit** — "Energy engine: gap-filled months, current price, suggested Direct Debit".

---

### Task 4: Octopus API client

**Files:**
- Create: `src/api/octopus.js`
- Test: `src/api/octopus.test.js`

**Interfaces:**
- Consumes: `parseTariffCode`, `m3ToKWh`, the shapes from Task 2.
- Produces:
  - `class OctopusError extends Error { code: 'auth'|'not-found'|'network'|'http' }`
  - `createOctopusClient({ accountNumber, apiKey, fetch }) -> client` with:
    - `getAccount(signal?) -> { electricity: MeterPoint|null, gas: MeterPoint|null }`, `MeterPoint = { id: string, serials: string[], agreements: Agreement[] }`
    - `getFuelData(fuel, meterPoint, fromIso, toIso, { gasUnits }, signal?) -> FuelData`
    - `getBalanceRaw(signal?) -> number`
  - `octopusErrorMessage(err: OctopusError) -> string` — auth "Octopus rejected the API key — check it in Settings"; not-found "Account number not found"; network "Couldn't reach Octopus"; http "Octopus returned an error"

Behaviour (design §3):
- Base `https://api.octopus.energy/v1`. REST auth header `Basic ${btoa(apiKey + ':')}`.
- Property: the one without `moved_out_at`, else latest `moved_in_at`. Electricity: first meter point with `is_export` falsy.
- Consumption: `.../consumption/?period_from&period_to&page_size=25000&order_by=period` per serial; follow `next`; merge serials, de-duplicate by `interval_start`; map to `{ start: interval_start, kWh: consumption }`, gas converted with `m3ToKWh` when `gasUnits === 'm3'`.
- Rates: for each agreement overlapping the window, skip `registers === 2`; fetch `standard-unit-rates` and `standing-charges` with `period_from`/`period_to` clamped to the agreement; follow `next`; filter `payment_method`; map to `{ from: valid_from, to: valid_to, value: value_inc_vat }`.
- Balance: POST `/v1/graphql/` `mutation($k:String!){obtainKrakenToken(input:{APIKey:$k}){token}}`, then `query($n:String!){account(accountNumber:$n){balance}}` with `Authorization: <token>`; returns the raw number.
- Errors: HTTP 401/403 → `auth`; 404 on the account → `not-found`; `fetch` rejecting (non-abort) → `network`; other non-2xx → `http`; GraphQL `errors` array → `auth` when the token step fails, else `http`. `AbortError` is rethrown untouched.

- [ ] **Step 1: Write the failing tests** with a fake `fetch` (a `vi.fn` routing on URL to canned JSON):

```js
// getAccount picks the current property, skips the export MPAN, returns serials and agreements
// getFuelData follows `next` on consumption AND on standard-unit-rates (two pages each) — Review Focus 2
// getFuelData merges two serials and drops duplicate interval_start
// gas readings in m³ are converted: 1 m³ → kWh ≈ 11.2206
// E-2R agreement: no rate requests are made for it
// NON_DIRECT_DEBIT rate rows are dropped
// 401 → rejects with OctopusError code 'auth'; account 404 → 'not-found'; fetch throws TypeError → 'network'
// getBalanceRaw sends the token from obtainKrakenToken as the Authorization header and returns account.balance
expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Basic ${btoa('sk_test_key:')}`);
```

- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement.** One private `getJson(url, init, signal)` that maps errors; one private `getAllPages(url)`.
- [ ] **Step 4: Run** `npx vitest run src/api/octopus.test.js` → PASS.
- [ ] **Step 5: Commit** — "Octopus API client".

---

### Task 5: Settings — keys, config gather, Energy section with Test connection

**Files:**
- Modify: `src/db/settings.js` (defaults + typed accessors)
- Create: `src/db/energyData.js`
- Create: `src/ui/settings/EnergySettings.jsx`
- Modify: `src/ui/Settings.jsx` (render between Preferences and Backup)
- Test: `src/db/settings.test.js`, `src/db/energyData.test.js`, `src/ui/settings/energySettings.test.jsx`

**Interfaces:**
- Consumes: `createOctopusClient`, `octopusErrorMessage`, `normaliseBalance`, `parseTariffCode`.
- Produces:
  - `SETTINGS_DEFAULTS` gains `octopusAccountNumber: null, octopusApiKey: null, energyDirectDebitBillId: null, energyGasUnits: 'm3'`
  - `settings.setOctopusAccountNumber(s)` trims + upper-cases, empty → null; `settings.setOctopusApiKey(s)` trims, empty → null; `settings.setEnergyDirectDebitBillId(id|null)`; `settings.setEnergyGasUnits('m3'|'kWh')` (anything else → `'m3'`); matching getters
  - `gatherEnergyConfig() -> { configured: boolean, accountNumber, apiKey, gasUnits, ddBill: rawRecurringBillRow|null }` — reads the bill **raw from `db.recurringBills`** (pence), `null` if the id no longer exists

UI copy (design §6): fields Account number, API key (password input with Show/Hide), "Direct Debit expense" select of active bills (label + amount) with a "None" option, Gas meter reports (m³ / kWh). Note under the key: *"Stored on this Mac only. It's included in JSON backups, so keep backup files private."* **Test connection** shows e.g. `Electricity: VAR-22-11-01 · Gas: VAR-22-11-01` (product codes of the current agreements) and `Balance: £48.00 in credit` / `£12.00 owed`, using `normaliseBalance`. Errors show `octopusErrorMessage(err)`.

- [ ] **Step 1: Write the failing tests**

```js
await settings.setOctopusAccountNumber('  a-1234abcd ');
expect(await settings.getOctopusAccountNumber()).toBe('A-1234ABCD');
await settings.setOctopusApiKey('   ');
expect(await settings.getOctopusApiKey()).toBeNull();
expect(await getSetting('energyGasUnits')).toBe('m3');
// gatherEnergyConfig: configured false until both account and key set; ddBill null after the bill is deleted; ddBill.amountPence is pence
// EnergySettings render: Test connection with a stubbed global fetch shows "in credit" text and the product codes
```

- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement.** Follow `PreferencesSettings.jsx` for layout/flash; client built with `fetch: (...a) => globalThis.fetch(...a)`.
- [ ] **Step 4: Run** `npx vitest run src/db src/ui/settings` → PASS.
- [ ] **Step 5: Commit** — "Energy settings: Octopus account, API key, DD link, gas units".

---

### Task 6: `useEnergyData` hook with session cache

**Files:**
- Create: `src/ui/energy/useEnergyData.js`
- Test: `src/ui/energy/useEnergyData.test.jsx`

**Interfaces:**
- Consumes: `gatherEnergyConfig`, `createOctopusClient`, Task 1–3 engine functions.
- Produces: `useEnergyData({ period, anchor }) -> state`, and `clearEnergyCache()`:

```
state = {
  status: 'unconfigured' | 'loading' | 'ready' | 'error',
  error: OctopusError | null,
  updatedAt: Date | null,
  refresh: () => void,              // clears cache, refetches
  view: {                           // for the viewed period
    fuels: { electricity, gas },    // each: { summary, previous /* summarise() of comparisonRange */, change: percentChange(total) }
    total: { totalPence, previousTotalPence, change },
    chart: { key, electricityPence, gasPence }[],   // bucket by 'day' (month view) or 'month' (year view)
    inProgress: boolean,
    approximate: boolean,
    unsupported: boolean,
  } | null,
  dd: {
    youPayPence: number | null,     // monthlyDirectDebitPence(ddBill)
    balancePence: number | null,    // normaliseBalance(raw), null if the balance call failed
    balanceError: boolean,
    last12CostPence: number,        // Σ summarise(last12 days).totalPence (actual, not gap-filled)
    ...suggestDirectDebit(...)      // projectedAnnualPence, suggestedMonthlyPence, monthsAvailable
  } | null,
}
```

Fetch plan: account once; per fuel, `getFuelData` for (a) the viewed range, (b) the comparison range, (c) `last12MonthsRange(today).from` → tomorrow (DD + current prices). Cache promises in a module-level `Map` keyed `${fuel}:${from}:${to}` (so revisits don't refetch). A missing fuel (no gas meter) → that fuel is omitted. Each effect run gets an `AbortController` and a run id; results from a superseded run are discarded. The balance call failing sets `balanceError` without failing the whole state.

- [ ] **Step 1: Write the failing tests** (stub `globalThis.fetch`, seed settings via `settings.*`, use `renderHook`):

```js
// unconfigured when no key → status 'unconfigured', no fetch calls
// ready: view.fuels.electricity.summary.totalPence matches the fixture; dd.suggestedMonthlyPence computed
// revisiting the same {period, anchor} makes no new consumption requests (cache)
// Review Focus 5: first request for '2026-10' resolves after the request for '2026-09'; the final state shows '2026-09' data
// balance endpoint 500 → status 'ready', dd.balanceError true
// 401 on account → status 'error', error.code 'auth'
```

- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement.** Re-read config when `db:mutated` fires (use `useLiveData(gatherEnergyConfig, [])`).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — "Energy data hook with session cache and abort".

---

### Task 7: Energy screen and tab

**Files:**
- Create: `src/ui/Energy.jsx`, `src/ui/energy/DirectDebitPanel.jsx`, `src/ui/energy/FuelCards.jsx`, `src/ui/energy/CostChart.jsx`
- Modify: `src/App.jsx` (add `{ id: 'energy', label: 'Energy', Component: Energy }` after Pension), `src/styles.css`
- Test: `src/ui/energy/energyRender.test.jsx`

**Interfaces:**
- Consumes: `useEnergyData`, `PeriodSelector` (`options` = Month/Year), `Chart` + `useChartTokens`, `Money`, `EmptyState`, `shiftPeriod`.
- Produces: `export default function Energy({ onNavigate })`.

Screen per design §5 sketch. Fixed copy:
- Unconfigured: EmptyState title "Connect your Octopus account", hint "Add your account number and API key in Settings.", button "Open Settings" → `onNavigate('settings')`.
- DD panel unlinked: "Link your Octopus Direct Debit in Settings".
- Not enough history: `Needs 12 months of readings (have ${n})`.
- Difference line: `£X/mo more than you pay now` / `£X/mo less than you pay now`.
- Balance: `£48.00 credit` / `£12.00 owed`; balance failure: "Balance unavailable".
- Coverage: `Readings for ${daysWithReadings} of ${dayCount} days`; in-progress suffix "so far".
- Approximate: "Intelligent Octopus Go — smart-charge slots may have been billed cheaper".
- Unsupported: "Economy 7 periods aren't supported — those days are left out".
- Errors: `octopusErrorMessage(error)`; network and http also get a Retry button (`refresh`).
- Header right: `Updated HH:mm` from `updatedAt` + a ↻ button (`refresh`).
- Change: `▲ 9% vs Oct 2025` / `▼ 4% vs 2025`; hidden when null.
- ‹ disabled never; › disabled when the next period starts after today. Default anchor: current month.
- Chart: stacked bar (electricity, gas) + a table of the same series below (Chart.jsx convention). Footer: average £/day (`totalPence / dayCount`), average p/kWh paid (`energyPence / kWh`, 1 dp, per fuel), standing charges total.

- [ ] **Step 1: Write the failing render tests** (stub fetch with fixtures as in Task 6):

```js
// unconfigured → "Connect your Octopus account"; clicking "Open Settings" calls onNavigate('settings')
// configured → shows electricity kWh and £ from fixture, "You pay" from a seeded monthly bill, the suggestion text
// clicking "Year" shows the year figures; › is disabled on the current period
// 401 → "Octopus rejected the API key"
```

- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement** the components and styles (reuse existing panel/KPI classes from Mileage/Pension).
- [ ] **Step 4: Run** `npm test -- --run` (whole suite) and `npm run build` → all green.
- [ ] **Step 5: Commit** — "Energy tab: usage, cost and Direct Debit panel".

---

### Task 8: Spec amendment and manual verification

**Files:**
- Modify: `specs/REFACTOR-SPEC.md` (new amendment `2026-11-28 (l)` at the top, in the style of (k)/(h))
- Modify: `docs/VERIFICATION.md` (Energy checklist section)

- [ ] **Step 1: Write amendment (l)** summarising the design: purpose, live fetch / nothing stored, settings keys, DD formula, gas conversion, IOG approximate, non-goals; state explicitly that a read-only pull from a supplier API is not "cloud sync" under §8; link `specs/2026-11-28-energy-tab-design.md`.
- [ ] **Step 2: Add the checklist** to `docs/VERIFICATION.md`: settings save/trim; Test connection shows tariffs + balance; **owner confirms the balance sign matches the Octopus app** (if not, flip `normaliseBalance` and its test); a recent month's electricity cost matches the Octopus app to the penny and gas within ~1%; month/year switching; Safari + Chrome.
- [ ] **Step 3: Run the app** via the project's `verify` skill: unconfigured state, Settings → Energy section renders, then (owner, with their real key) the configured tab. The builder never types the owner's real API key.
- [ ] **Step 4: Commit** — "Spec amendment (l): Energy tab; verification checklist".
