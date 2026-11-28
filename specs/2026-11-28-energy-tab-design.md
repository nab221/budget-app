# Energy tab — design

**Date:** 2026-11-28
**Status:** draft — builder-checked, awaiting owner approval
**Spec:** will amend `REFACTOR-SPEC.md` (amendment 2026-11-28 (l)); **no schema change**
(settings keys only)

## 1. Intent

The owner is an Octopus Energy customer with smart meters for electricity and gas.
They want a tab that shows **how much energy they use and what it costs**, over the
last month and the last year, and that **compares what it costs with what they pay
by Direct Debit**, so they can set the Direct Debit to the right figure.

Success: open the tab, see this month's and this year's kWh and £ per fuel at a
glance, see whether the Octopus account is drifting into debt or piling up credit,
and get a concrete "set your DD to £X" figure.

### Goals
- Usage (kWh) and cost (£, including standing charges) per fuel and in total, for a
  chosen calendar month or calendar year, browsable backwards.
- A daily (month view) / monthly (year view) cost chart.
- A Direct Debit panel: what you pay (from the linked Expenses bill), Octopus account
  balance, last-12-months cost, and a suggested monthly DD.
- Data pulled automatically from the Octopus API — no typing in readings.

### Non-goals
- No tariff comparison or "would Agile be cheaper?" analysis.
- No forecasting beyond the single suggested-DD figure.
- No storing readings locally (owner chose live fetch, §3). No offline mode.
- No export / solar / battery (export MPANs are ignored).
- No Economy 7 / two-register tariffs (`E-2R-…`): the API doesn't say when the
  meter's night hours are. Shown as a clear "not supported" message.
- No multiple properties: the current property on the account only.
- Nothing on this tab writes to the rest of the budget. The owner updates the
  Expenses bill by hand when they change their DD.

### Anti-goals (would make it a failure even if it "works")
- Costs that are visibly different from what Octopus charged. Cost must use the price
  that applied **at the time**, inc VAT, Direct Debit rates, plus standing charges.
  **Tolerance (owner-agreed):** electricity to the penny; gas within ~1% (fixed
  calorific value, §3); Intelligent Octopus Go months marked approximate (§3).
  Reference: the monthly usage/cost figures in the Octopus app.
- Gas usage shown in m³ treated as kWh (a ~11× error).
- Silently showing a partial month as if it were complete.

## 2. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | **Live fetch, store nothing.** Account number + API key in Settings; each visit fetches readings, tariff rates and balance, computes everything at read time. | Smallest build; fits "never persist computed rows" and "choose the simpler option"; always fresh. Needs internet; 1–2 s load; history limited to what Octopus keeps (years in practice). |
| B | Download readings into a new Dexie table and top up incrementally. | Offline + history survives leaving Octopus, but a new table, gap-filling sync code and ~35k rows/year in backups — for benefits the owner didn't ask for. |
| C | Manual entry of monthly readings / bills. | Rejected — the owner specifically wants automatic data. |

Owner picked **A**.

## 3. Data source — the Octopus API

Verified 2026-11-28: `api.octopus.energy` returns `Access-Control-Allow-Origin: *` and
allows the `Authorization` header on both REST and GraphQL, so the browser can call it
directly. There is precedent: `banking-calendar.js` already fetches gov.uk.

**Auth.** REST uses HTTP Basic with the API key as username and an empty password.
GraphQL (`/v1/graphql/`) needs a token from the `obtainKrakenToken(input: {APIKey})`
mutation, sent as `Authorization: <token>`.

**Calls, in order:**

1. `GET /v1/accounts/{accountNumber}/` → `properties[]`. Use the property with no
   `moved_out_at` (else the most recent `moved_in_at`). From it:
   - `electricity_meter_points[]` (skip `is_export: true`): `mpan`, `meters[].serial_number`,
     `agreements[]` (`tariff_code`, `valid_from`, `valid_to`).
   - `gas_meter_points[]`: `mprn`, `meters[]`, `agreements[]`.
2. **Consumption**, half-hourly (no `group_by` — time-of-use tariffs need per-slot
   pricing): `GET /v1/{electricity|gas}-meter-points/{id}/meters/{serial}/consumption/
   ?period_from=…&period_to=…&page_size=25000&order_by=period`. A year is ~17.5k slots
   per fuel, so normally one page; follow `next` if present. If a meter point has more
   than one serial (meter replaced), fetch each and merge by `interval_start`.
3. **Rates**, for each agreement overlapping the window. Product code = tariff code
   minus the `E-1R-` / `G-1R-` prefix and the trailing `-<region letter>`
   (`E-1R-AGILE-24-10-01-C` → `AGILE-24-10-01`):
   - `GET /v1/products/{product}/{electricity|gas}-tariffs/{tariff}/standard-unit-rates/`
   - `GET /v1/products/{product}/{electricity|gas}-tariffs/{tariff}/standing-charges/`

   with `period_from` / `period_to` and paging. Keep rows whose `payment_method` is
   `DIRECT_DEBIT` or `null`; use `value_inc_vat` (pence, fractional). Agile/Go/Cosy
   publish their time-varying prices through the same `standard-unit-rates` endpoint,
   so one code path covers flat and time-of-use tariffs.
4. **Balance**, GraphQL: `account(accountNumber) { balance }`, in pence.
   The sign convention isn't documented; normalise to "positive = in credit" and have
   the owner confirm it via Test connection (§6).

**Owner's tariff history.** Currently **Flexible Octopus** (single-rate) for both
fuels; previously **Intelligent Octopus Go** on electricity for a while. Intelligent Go
bills smart-charge slots outside the off-peak window at the off-peak rate, which the
`standard-unit-rates` endpoint can't show (it needs GraphQL dispatch data).
*Decision (simpler option):* price Intelligent Go periods with the published
peak/off-peak rates only, and mark any day under an Intelligent Go agreement as
**approximate** ("Intelligent Octopus Go — smart-charge slots may have been billed
cheaper"). This affects only historic month/year views and the last-12-months cost;
the suggested DD uses today's Flexible prices (§4), so it's unaffected. Economy 7 has
never applied; if an `E-2R` agreement is ever met, days under it are shown as "not
supported" and treated as gap days (below), rather than blocking the whole tab.

**Gas units.** SMETS2 gas meters report m³; SMETS1 report kWh; the API doesn't say
which. A setting `energyGasUnits` (`'m3'` default, or `'kWh'`). Conversion (the
formula on UK bills): `kWh = m³ × 1.02264 × CV ÷ 3.6`, with CV fixed at **39.5**
(the owner can't see the daily CV via this API; the error is ~1%).

**Fetching behaviour.**
- An API client module with `fetch` injected, so it's testable with canned responses.
- Results cached **in memory for the session**, keyed by fuel + range. Switching
  month/year back and forth doesn't refetch. A ↻ button clears the cache.
- Requests are aborted when the user navigates away (AbortController).
- Errors map to plain messages: 401 → "Octopus rejected the API key"; 404 on the account
  → "Account number not found"; network failure → "Couldn't reach Octopus" + Retry; an
  `E-2R` tariff → the Economy 7 not-supported message. Partial failure (e.g. balance
  fails but readings work) shows what succeeded and flags the missing piece.

## 4. Calculations (pure engine, pence)

New `src/engine/energy.js`, pure and tested, no network.

- **Slot cost** = `kWh × unit rate (p/kWh inc VAT)` for the rate whose
  `[valid_from, valid_to)` contains the slot's `interval_start`.
- **Standing charge** = the day's `p/day` rate, counted for **every day in the window
  that falls inside an agreement**, whether or not readings arrived (that's what the
  bill does).
- **Rounding.** Compute in fractional pence and round to integer pence **once per
  period** (month/year summary, chart bucket, month of the DD history). Rounding each day
  would bill a 53.35p/day standing charge as 53p, about 11p a month low. *(Revised
  after the final review; the first build rounded per day.)* Rates are
  stored and passed verbatim as fractional pence per kWh / per day — like
  `ratePencePerMile`, they're rates, not money.
- **Day boundaries** are **Europe/London local dates** (slots arrive in UTC/with
  offset). Run the engine tests under `npm run test:tz` too.
- **Late readings.** Smart-meter data arrives a day or two late. A period in progress is
  cut, per fuel, after its last **complete** day of readings (46+ half-hours), and the
  year-earlier comparison is cut to the same day, so the headline change isn't biased
  down by days not yet delivered. *(Added after the final review.)*
- **Coverage.** For each period, report days with readings vs days in period. The UI
  shows "readings for 27 of 30 days" when incomplete, and marks the current
  (in-progress) month/year as "so far".
- **Gap days (owner-agreed).** A day with no readings for a fuel:
  - **month/year views:** standing charge counted, energy shown as-is (no estimate),
    coverage note displayed;
  - **last-12-months cost and suggested DD:** the gap day's kWh and energy cost are
    filled with **that month's daily average** for that fuel. A month with *no*
    readings at all for a fuel can't be filled and counts as missing.
- **"Complete month"** = a calendar month that has ended. The last 12 months are the
  12 calendar months before the current one; a late final day is handled by the
  gap-day fill.
- **Averages shown:** £/day, average p/kWh paid (energy cost ÷ kWh, excluding standing
  charges), and standing charges total.

### Comparison figure
Each fuel card shows a change versus the **same period last year** (month vs the same
month a year earlier; year vs the previous year), not versus the previous month: gas
use swings by season, so "▲62% vs September" is noise. Hidden when the earlier period
has no data.

### Direct Debit panel
- **You pay** = monthly equivalent of the linked Expenses bill:
  `annualisedBillPence(bill) / 12` from `src/engine/spending.js`. Unlinked, or the
  linked bill was deleted → a "Link your Octopus Direct Debit in Settings" prompt in
  place of the figure.
- **Balance** = Octopus balance (positive = credit).
- **Last 12 months cost** = the last 12 **complete** calendar months at the prices
  actually paid.
- **Suggested DD**:
  1. `projectedAnnual` = for each fuel, last-12-months kWh (gap-filled) × **current
     price** + 365 × **current standing charge**, using **today's** prices
     (owner-agreed), so the suggestion moves the day a price change lands.
     "Current price" = the unit rate in force **now** on the current agreement when it
     is single-rate (the owner's case: Flexible Octopus). If the current agreement is
     time-of-use, price the last 30 days' slot pattern at the current agreement's
     rates and use the resulting kWh-weighted average.
  2. `suggested = max(0, (projectedAnnual − balance) / 12)`, rounded **up** to a whole
     pound. A balance in debt raises it; credit lowers it.
  3. Fewer than 12 complete months with readings (after gap-filling) → no suggestion;
     show "Needs 12 months of readings (have N)". Likewise withheld, with its own
     message, when a current price or the Octopus balance is unavailable — assuming a
     zero balance would skew the figure by the credit held. *(Added after the final
     review.)*
  4. The panel shows the difference ("£15/mo more than you pay now").

## 5. Screen

New top-level **Energy** tab, after Pension in `App.jsx`.

```
Energy                                   Updated 08:14 · ↻
┌───────────────────────────────────────────────────────────┐
│ Direct Debit   You pay £120/mo  ·  Suggested £135/mo      │
│ Octopus balance £48 credit · last 12 months cost £1,668   │
└───────────────────────────────────────────────────────────┘
 [ Month ]  [ Year ]                     ‹ Oct 2026 ›
┌─────────────┬─────────────┬─────────────┐
│ Electricity │ Gas         │ Total       │
│ 212 kWh     │ 640 kWh     │             │
│ £61.20      │ £48.90      │ £110.10     │
│ ▼ 4% vs     │ ▲ 9% vs     │ ▲ 3%        │
│  Oct 2025   │  Oct 2025   │             │
└─────────────┴─────────────┴─────────────┘
 [stacked bar: daily (month) / monthly (year) cost, elec + gas]
 [table view of the same series — Chart.jsx convention]
 Average £/day · average p/kWh paid · standing charges total
```

- Month/Year via the existing `PeriodSelector` with `options` = Month/Year. ‹ ›
  navigation, no going past the current period. Default: the current month.
- Chart via `src/ui/components/Chart.jsx` + `useChartTokens`, always paired with an
  accessible table (the existing convention; jsdom renders no canvas).
- Not configured (no account number or key) → `EmptyState` with a button to Settings
  (`onNavigate('settings')`).
- Loading → skeleton/spinner. Errors per §3.
- Money via the existing `Money` component, so the privacy blur applies.

## 6. Settings

New **Energy** section in Settings (`src/ui/settings/EnergySettings.jsx`), between
Preferences and Backup:

| Key | Value | Default |
|---|---|---|
| `octopusAccountNumber` | `A-XXXXXXXX` string | `null` |
| `octopusApiKey` | string (`sk_live_…`), password-style input with show/hide | `null` |
| `energyDirectDebitBillId` | id of a `recurringBills` row, picked from a dropdown of active bills | `null` |
| `energyGasUnits` | `'m3'` \| `'kWh'` | `'m3'` |

- A **Test connection** button calls the account endpoint and reports meters and
  tariffs found (e.g. "Electricity: Flexible Octopus · Gas: Flexible Octopus"), so setup
  errors show up here rather than on the tab. It also shows the **balance as
  interpreted** ("£48 in credit"). The builder can't see the account, so **the owner
  confirms the balance sign during verification** by checking that line against the
  Octopus app. Until confirmed, the sign handling lives in one clearly named function
  so it is a one-line flip.
- A plain note under the key: *"Stored on this Mac only. It's included in JSON backups,
  so keep backup files private."* Backups stay unencrypted (spec §8). The owner was told
  of this trade-off.
- Wipe-all clears these with every other setting, as it already does.

## 7. Code layout

- `src/engine/energy.js` + `energy.test.js` — tariff-code parsing, rate lookup, slot
  costing, daily/monthly aggregation (London dates), gas conversion, coverage,
  comparison, suggested DD. Pure; all money results integer pence.
- `src/api/octopus.js` + test — the client (§3), `fetch` injected. *Builder's call:*
  a new `src/api/` folder, because the engine is meant to be pure. If that's judged
  over-structured, it can sit beside the engine, but it must not import Dexie.
- `src/ui/Energy.jsx` + `src/ui/energy/*` — screen, panels, a `useEnergyData` hook
  owning fetch/abort/cache.
- `src/ui/settings/EnergySettings.jsx`; keys added to `SETTINGS_DEFAULTS`.
- Spec amendment (l) in `REFACTOR-SPEC.md` summarising this doc. It must state that a
  read-only pull from a supplier API is not "cloud sync" (§8).

## 8. Left to the builder

- Component breakdown, styles, loading visuals.
- Cache structure and exact range-splitting for fetches.
- Test fixtures (record real response shapes from the public product endpoints; craft
  account/consumption fixtures to match the documented shapes).
- Whether the year view's monthly chart reuses the month view's fetch or fetches once
  for the year.
