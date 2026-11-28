# Solar & battery sizing — design

**Date:** 2026-11-28
**Status:** approved by owner 2026-11-28 (builder-checked)
**Spec:** will amend `REFACTOR-SPEC.md` (amendment 2026-11-28 (m)); **no schema change**
(one settings key). Builds on `specs/2026-11-28-energy-tab-design.md`.

## 1. Intent

The owner is thinking of installing solar panels **with a battery**. They want to
decide **whether it's worth it, and what size to buy**, judged against their own
real electricity use — the half-hourly Octopus readings the Energy tab already
fetches — rather than an installer's generic estimate.

They charge an **electric car at home**, and the car is parked at home in daylight
most weekends and up to three weekdays a week. They have used Intelligent Octopus Go
before and are now on Flexible Octopus.

Success: open Energy → Solar, enter the roof once, and see a table of panel sizes ×
battery sizes that says, for each, **how many years it takes to pay back** and **how
much better or worse off you are after 25 years than if the money had stayed in
savings** — on the best of a short list of Octopus tariffs. When installer quotes
arrive, type the quoted prices in and the table updates.

### Goals
- Simulate a year of the owner's real half-hourly electricity use against modelled
  solar generation for their roof, for a grid of panel sizes × battery sizes.
- Compare four Octopus import/export tariff pairs (§5), priced from Octopus's live
  published rates, with the battery following a simple per-tariff rule.
- Handle the car: separate its charging from house use, move it into each tariff's
  cheap window, and let spare daytime solar charge it on the days it's at home.
- Per cell: payback years (headline) and 25-year gain vs savings (second line).
- Typical UK installed prices as defaults, each overridable with a real quote.

### Non-goals
- **No heating / boiler / heat-loss analysis** — a separate, later project.
- No "smart insights" on general usage — also later.
- No shading, no multiple roof faces (one orientation only), no panel-by-panel layout.
- No optimiser (Predbat-style). Fixed, simple battery rules per tariff (§6.4).
- No Agile, Cosy, Intelligent Flux, or other suppliers' tariffs/SEG rates.
- No energy price inflation or forecasts: **today's prices held flat** for 25 years.
- No grants, loans or finance; cost is a single upfront payment.
- No future loads (heat pump, second car). The past 12 months are the load.
- Nothing stored except the owner's inputs (one settings key). No results persisted.

### Anti-goals (would make it a failure even if it "works")
- **Crediting solar with savings that really come from a tariff switch.** Moving the
  car onto Go saves money with no panels at all. **Owner-agreed:** every hardware
  option is measured against the **best free switch** (§5), so a cell's saving is
  only what the panels/battery add; the free switch is shown separately as advice.
- **Generation wildly off reality.** The view shows the modelled yield in kWh per
  kWp per year so the owner can compare it with an installer's MCS estimate (UK
  south-facing roofs are typically ~800–1,000).
- **Treating the car as house load for the battery** — e.g. a 10 kWh battery
  "covering" a 7 kW car charge at peak rate.
- **A "worth it" that hides the mid-life replacement** of the battery/inverter.

## 2. Approaches considered

### How it's built
| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | **A Solar view in the Energy tab, computed in the browser.** Live Octopus readings + Open-Meteo hourly sunlight; pure engine module; inputs in one setting. | Most to build, but reusable: re-run as quotes arrive, roof details change, or another year of data lands. |
| B | One-off script producing a static report. | ~⅓ of the effort, but frozen — new quotes mean another run; nothing in the app. |
| ✗ | PVGIS for the solar model. | The standard source, but it **blocks browser requests** (no CORS, by policy) and the app has no server. |

Owner picked **A**.

### Tariffs
| | Approach | Trade-off |
|---|---|---|
| A | Keep the current tariff, add an export rate. | Simplest; undervalues the battery, possibly enough to wrongly say "not worth it". |
| **B (chosen)** | **Compare a short list of Octopus tariffs** with a simple charge-cheap / use-at-peak battery rule. | More to build; reverses the Energy tab's "no tariff comparison" non-goal for this view only. Most of a UK battery's value is here. |

Owner picked **B**: Flexible, Go, Intelligent Go, Flux.

### "Worth it"
Owner picked **both**: payback years as the headline, 25-year gain vs savings
underneath, so a quick payback that hides a weak long-term result is visible.

## 3. Data sources

All three are read-only HTTP GETs from the browser; all verified 2026-11-28 to send
`Access-Control-Allow-Origin: *`.

### 3.1 Octopus readings (existing)
Electricity import consumption via the existing client (`src/api/octopus.js`,
`getFuelData`), for the **last 12 complete calendar months** (`last12MonthsRange`).
*Builder's call (from the review):* fetch the same range the Direct Debit panel uses
(`last12.from` → tomorrow) so the session cache key matches, and slice to the 12
complete months in the engine. Gas is not needed.

- Gap half-hours (no reading) are filled with **that month's average for the same
  London half-hour-of-day**. Fewer than 12 months with readings → no simulation;
  show "Needs 12 months of electricity readings (have N)".
- The slots' existing prices are **not** used: every scenario, including the
  baseline, is priced at today's rates (§5) so the comparison is like-for-like.

### 3.2 Open-Meteo historical weather (new)
`GET https://archive-api.open-meteo.com/v1/archive?latitude&longitude&start_date
&end_date&hourly=global_tilted_irradiance,temperature_2m&tilt&azimuth&timezone=GMT`

- Free, no key, CC BY 4.0 (credit "Weather data: Open-Meteo" in the view).
- Same 12 months as the readings. One request (~8.8k hourly rows).
- `global_tilted_irradiance` (W/m²) on the owner's roof plane. **Open-Meteo azimuth
  convention: 0° = south, −90° = east, 90° = west** — the UI asks for a compass
  direction and converts. *Builder to confirm the convention and whether radiation
  values are the mean of the preceding hour against the API docs, and align hours to
  half-hour slots accordingly.*
- `temperature_2m` is fetched now but only used for the optional temperature
  derating below; it's here because the heating project will want it.
- The archive lags ~5 days; the last 12 *complete* months are well behind that.
- New client `src/api/openMeteo.js`, `fetch` injected, same pattern and error mapping
  as the Octopus client.

### 3.3 Octopus public tariff prices (new calls, existing host)
Public product endpoints, no auth. **Region** = the letter on the account's current
electricity agreement (`parseTariffCode(...).region`).

Product codes change over time (e.g. Intelligent Go was re-issued as
`IOG-SMB-VAR-26-11-04` on 2026-11-05), so **don't hard-code them**: list
`GET /v1/products/?brand=OCTOPUS_ENERGY&is_business=false`, and pick for each role the
product with the latest `available_from` matching:

| Role | Match (code / `direction`) | Seen 2026-11-28 |
|---|---|---|
| Flexible import | `VAR-*`, display name "Flexible Octopus", IMPORT | `VAR-22-11-01` |
| Go import | `GO-VAR-*`, IMPORT | `GO-VAR-22-10-14` |
| Intelligent Go import | `IOG-*-VAR-*`, display name exactly "Intelligent Octopus Go", IMPORT | `IOG-SMB-VAR-26-11-04` |
| Flux import | `FLUX-IMPORT-*` | `FLUX-IMPORT-23-02-14` |
| Flux export | `FLUX-EXPORT-*` | `FLUX-EXPORT-23-02-14` |
| Outgoing export | `OUTGOING-VAR-*`, EXPORT | `OUTGOING-VAR-24-10-26` (12.0p flat) |

Fixed (`-FIX-`), "Max", "EV Saver", prepay and business variants are excluded.

**Prices used = today's.** For each tariff, read today's `standard-unit-rates` and
`standing-charges` (Direct Debit / `null` payment method, `value_inc_vat`) and turn
them into a **48-slot London-local price profile** (Go: 00:30–05:30 cheap; Flux:
02:00–05:00 cheap, 16:00–19:00 peak — observed in today's rates, not hard-coded).
That profile is applied to every day of the simulated year, by London clock time, so
DST days (46/50 slots) work.

**Intelligent Go exception.** The new IOG product publishes no
`standard-unit-rates`; it's a `four_rate_ev_electricity_tariffs` entry with
`day_unit_rate_inc_vat` / `night_unit_rate_inc_vat` and a standing charge on the
product detail endpoint (`GET /v1/products/{code}/`). The off-peak window is
**23:30–05:30 London** (stated in the product description, not in the data): a
named constant. Smart-charge slots outside the window are ignored (cautious).

If a role can't be found or priced, that tariff's column/selector entry shows
"Prices unavailable" and the others still work.

## 4. Inputs (one setting)

New settings key **`solarPlan`** (a plain object; `null` until first saved). Edited on
the Solar view itself in a collapsible "Your roof & costs" panel — not in Settings,
because these are working inputs the owner will tweak while comparing.

| Field | Meaning | Default |
|---|---|---|
| `latitude`, `longitude` | Decimal degrees, pasted from a map | none (required) |
| `facing` | Compass direction of the roof: S, SE, SW, E, W (→ azimuth 0, −45, 45, −90, 90) | `S` |
| `pitchDeg` | Roof pitch | 35 |
| `maxKwp` | Most panels the roof can take, in kWp | none (required) |
| `carHomeDays` | Days the car is usually home in daylight, `[0..6]` Mon=0 | Sat, Sun + Mon, Wed, Fri |
| `savingsRatePct` | What the money would earn in savings, after tax, % a year | 4.0 |
| `quotes` | `[{ kwp, batteryKwh, pricePence, label }]` — integer pence at rest (hard rule); pounds in the form | `[]` |

Constants (named, in the engine, not settings): performance ratio 0.85, battery
round-trip efficiency 90%, battery max charge/discharge 5 kW, export limit 3.68 kW
(G98), car charger 7 kW, car-slot threshold 2.5 kWh, panel degradation 0.5%/yr,
mid-life replacement at year 12, lifetime 25 years.

## 5. Scenarios

**Grid** (my call):
- **Panel rows:** 0, then up to five sizes from 2 kWp to `maxKwp`, evenly spaced and
  rounded to 0.5 kWp (fewer if the roof is small; duplicates dropped).
- **Battery columns:** 0, 5, 10, 15 kWh usable.
- **Tariffs:** Flexible + Outgoing, Go + Outgoing, Intelligent Go + Outgoing,
  Flux import + Flux export. (Flux requires solar *and* a battery, so its
  0 kWp row and 0 kWh column are shown as "not eligible".)

That's ≤ 6 × 4 × 4 = 96 simulations of ~17.5k slots — comfortably under a second.
*Builder's call* whether to run it in a Web Worker; start without one.

Two reference costs, both no panels and no battery, priced at today's rates:

- **Today** = the current tariff (from the account's current electricity agreement;
  the owner's is Flexible), the car charging when it actually did. Used only for the
  "free switch" advice line.
- **Best free switch** (owner-agreed) = the cheapest of the no-hardware options:
  the 0 kWp / 0 kWh scenario on Flexible, Go and Intelligent Go (Flux isn't
  available without panels and a battery, so it's never the reference). Ties → the
  current tariff.

**Annual saving** of any scenario = best-free-switch cost − scenario cost — **on every
tariff, including Flux**. So a cell's saving is only what the hardware adds, and a
hardware option on a worse tariff can show a negative saving. The 0/0 cells show
their cost difference against the best free switch (zero for the best one, ≤ 0 for
the others) and are never ★.

If the current agreement isn't one of the four (e.g. a fixed tariff), "Today" still
uses its own published current prices; only time-of-use shapes not expressible as a
48-slot profile (E-2R) are unsupported, as on the Energy tab.

## 6. Simulation (pure engine, `src/engine/solar.js`)

Per half-hour slot, inputs: house load `H`, car load `C`, solar `S`, import price
`pIn`, export price `pOut`, and flags (cheap window, Flux peak, car-home day).
Energy in kWh (floats); money accumulated in fractional pence and **rounded to integer
pence once per scenario-year** (as `energy.js` does per period).

### 6.1 Splitting car from house
- A slot over **2.5 kWh** is a car slot. Car kWh in it = slot kWh − the house's
  **median** load for that London half-hour across that month's non-car slots
  (floor 0); the remainder is house load.
- Car energy is pooled **per week (Mon–Sun)**. Within a week, timing doesn't change
  cost on these tariffs except via solar, so pooling avoids guessing which night
  each charge "belonged to".
- The view shows "Car charging: N kWh/yr (M% of your electricity)" so the owner can
  sanity-check the split.

### 6.2 Solar
`S = GTI(W/m²) / 1000 × kWp × 0.85 × 0.5 h` per half-hour (each hourly value split
into its two half-hours). *Optional, builder's call:* temperature derating
−0.4%/°C above 25 °C cell temperature; the 0.85 ratio already covers typical UK
losses, so this is a refinement, not required.

### 6.3 Order of use, each slot
1. Solar → house.
2. Solar surplus → battery (up to capacity and 5 kW; 90% efficiency applied on the
   way in).
3. Remaining surplus → **car**, only on `carHomeDays`, only while the week's car pool
   has energy left, up to 7 kW.
4. Remaining → export, capped at 3.68 kW; anything above is lost (clipped).

Battery before car because a kWh in the battery displaces peak-rate import, while a
kWh in the car only displaces cheap-window charging. On Flexible both displace the
same price, so the order doesn't matter there.

### 6.4 Battery rules per tariff
| Tariff | Grid charging | Discharge |
|---|---|---|
| Flexible | None (flat price: round-trip loss makes it a loss) | To house load, any time |
| Go / Intelligent Go | In the cheap window, up to a **target** | To house load outside the cheap window |
| Flux | In the 02:00–05:00 cheap window, up to the target | To house load outside the cheap window; **during 16:00–19:00 also exports** what's left above an evening reserve |

- **Target** = capacity − that calendar month's average daily solar surplus (from
  this scenario), floored at 0 — leave room for tomorrow's typical sunshine.
- **Evening reserve** (Flux) = that month's average house load 19:00–02:00.
- The battery **never** discharges into the car.
- The battery starts the year empty.

### 6.5 Car charging from the grid
After solar has taken its share, the week's remaining car pool is charged from the
grid:
- **Go / Intelligent Go / Flux:** spread evenly across the week's cheap windows, at
  the cheap rate, capped at 7 kW per slot (any overflow goes to the next cheap slot,
  then to the next standard-rate slot).
- **Flexible:** left in the slots where it actually happened (minus what solar
  covered, taken from the latest car slots of the week first). The price is flat, so
  this only matters for reporting.

### 6.6 Outputs per scenario
Annual: import kWh & £, export kWh & £, standing charge £, solar generated kWh,
solar used in the house / battery / car / exported / clipped, kWh per kWp,
self-sufficiency %, net cost, **annual saving vs the best free switch**. Also monthly totals
for the detail panel.

## 7. Money: payback and 25-year result

**Quotes are their own scenarios** *(my call, from the review)*. Real quotes rarely
land on grid sizes (4.3 kWp, 9.5 kWh), so each quote is simulated at its exact size on
every tariff and shown as its own row in a **"Your quotes"** table under the grid,
same cell format, ★-eligible. The grid itself always uses typical prices. A quote
whose size happens to equal a grid cell still appears only in the quotes table.

**Cost** of a grid cell = the typical price:
- Panels: **£1,000 + £1,500 per kWp** (e.g. 4 kWp ≈ £7,000).
- Battery: **£1,000 + £350 per kWh** (e.g. 10 kWh ≈ £4,500); battery with no
  panels uses the same.
- Basis: UK guide prices, Aug–Nov 2026 (MCS data ~£1,565–1,785/kWp; batteries
  £2–5k added; 0% VAT on installs). Shown in the UI as "typical price — replace
  with a quote". Numbers are constants in one place so they're easy to update.

**Mid-life replacement** at year 12 *(my call, from the review)*: **£350 × battery
kWh** (cells, not the fixed install) **+ £1,000** inverter/labour, for any scenario
with panels or a battery. The same formula applies to quoted scenarios — a quote is a
single total, so its battery part isn't known; the typical per-kWh price stands in.

**Year-by-year saving** = annual saving (§5, already net of the free switch) ×
0.995^(year−1) (panel degradation). Applied to the whole saving, including any
battery-only arbitrage part — slightly cautious, and simpler. Battery capacity fade
is not modelled beyond the replacement.

**Payback** = the first year **from which the running total stays ≥ 0 for good**
(running total = −cost + cumulative savings − the replacement once year 12 is
reached), in whole years. So a scenario that's ahead by year 9 but pushed back under
by the replacement shows the year it recovers. "Over 25 years" if it never stays
ahead. *(My call, from the review: the anti-goal about not hiding the replacement.)*

**25-year gain vs savings** = net present value at `savingsRatePct`:
`−cost + Σ_{y=1..25} saving_y / (1+r)^y − replacement / (1+r)^12`, shown as
"+£2,300 vs savings" or "−£800 vs savings" (in today's money). The UI states the two
cautious assumptions plainly: energy prices held flat; savings rate as entered.

## 8. Screen

The Energy tab gets a two-way switch in its header: **Usage | Solar**. Usage is
today's tab, unchanged. Solar:

```
Energy   [ Usage | Solar ]
┌ Your roof & costs ▸ ─────────────────────────────────────────────┐
│ (collapsed once filled: "4.5 kW max · south · 35° · car home 5 days") │
└───────────────────────────────────────────────────────────────────┘
Free first: switching to Intelligent Go saves £400/yr with nothing to buy.
      Savings below are on top of that.
Best: 4 kW + 10 kWh on Intelligent Go — adds £700/yr, pays back in 11 yrs,
      +£1,900 vs savings over 25 yrs
Based on Dec 2025 – Nov 2026 · car charging 2,900 kWh/yr (41%) · 
      modelled yield 930 kWh per kW

Tariff  [ Flexible | Go | Intelligent Go ★ | Flux ]

                 No battery     5 kWh          10 kWh         15 kWh
  No panels      free switch    11 yrs         14 yrs         —
                 (reference)    −£300          −£900          
  2 kW           9 yrs          10 yrs         12 yrs         …
                 +£600          +£400          −£100
  4 kW           9 yrs          10 yrs       ★ 11 yrs         …
                 +£1,100        +£1,500        +£1,900
  …
  (✎ = priced from your quote; others typical)
```

- Each cell: payback (headline), 25-year gain vs savings (second line). Annual saving
  in the cell's accessible label/tooltip. ★ marks the best cell = **highest 25-year
  gain** across all tariffs; the tariff selector opens on the best tariff.
- Selecting a cell opens a detail panel: annual figures from §6.6, a monthly
  import/export/self-use table (chart optional, always with a table — the
  `Chart.jsx` convention), the cost and where it came from, and the assumptions.
- Not configured (Octopus) → the existing empty state. Roof not entered → the roof
  panel open with a prompt. Loading → "Loading readings, weather and prices…".
- Money via the `Money` component (privacy blur applies). Weather credit line.
- Errors: Open-Meteo failure → "Couldn't fetch sunlight data" + Retry; a tariff's
  prices missing → that tariff marked unavailable (§3.3).

## 9. Code layout

- `src/engine/solar.js` + `solar.test.js` — car split, price profiles, solar model,
  slot simulation, grid, payback, NPV. Pure, no network. Run under `test:tz` too.
- `src/api/openMeteo.js` + test — weather client.
- `src/api/octopus.js` — add product listing, product detail and public rate calls
  (no auth needed, but the same client is fine).
- `src/ui/energy/Solar*.jsx` and a `useSolarData` hook (fetch, cache, abort, compute
  via `useMemo` keyed on inputs) — reusing `useEnergyData`'s session cache for the
  readings.
- `src/db/settings.js` — `solarPlan: null` in `SETTINGS_DEFAULTS`, getter/setter
  with validation (numbers in range, lat/long sane).
- Spec amendment (m) in `REFACTOR-SPEC.md`: Solar view; Open-Meteo is a second
  read-only external source (not sync, §8); the Energy tab's "no tariff comparison"
  and "no solar/battery" non-goals are lifted **for this view only**.

## 10. Verification

- Engine tests with hand-checkable mini-scenarios (one day, a few slots): battery
  fill/drain, export cap, car pool, Flux peak export, Flexible no grid charging,
  best-free-switch selection (incl. Flux never chosen) and savings measured against
  it, NPV/payback arithmetic.
- Real data check with the owner: modelled kWh per kWp in the 800–1,000 range for a
  south roof; car kWh/yr plausible against the car's own app; the 0/0 Go cell
  roughly matches what IOG used to save them.
- If the owner gets an installer quote with an MCS generation estimate, compare it
  with the modelled yield.

## 11. Left to the builder

- Component breakdown, styling, whether the detail panel is inline or a drawer.
- Exact rounding of grid sizes; exact cell copy.
- Cache keys; whether the simulation runs in a worker.
- How quotes are entered (inline per cell vs a small list) as long as a quoted cell
  is marked.
- Fixtures: record real responses from the public product/rate endpoints and one
  week of Open-Meteo data; craft readings fixtures.

## 12. Addendum (2026-11-28, owner-approved): typical-year sunlight

**Why.** The first build replayed one year of weather. That year (Nov 2025 – Oct
2026) was unusually sunny: on a 35° south roof in the Midlands, Open-Meteo gives
1,408 kWh/m² of tilted sunlight, against a 10-year average of ~1,207. One sunny year
overstated typical-year generation, and so savings, by ~17%, and the payback and
25-year figures are meant to describe a typical year.

**What.**
- Also fetch the roof's hourly tilted irradiance for the **10 years** before the
  replay window (one Open-Meteo request, ~0.7 s, ~2 MB; cached for the session).
- For each calendar month, the factor = (10-year mean of that month's sunlight) ÷
  (that month's sunlight in the replay year); 1 when the replay month has none.
- Each slot's solar is multiplied by its month's factor before the simulation. The
  half-hour shape of the real year is kept, so battery/car behaviour stays realistic;
  only the monthly total moves to typical.
- The view's context line says it: "modelled yield N kWh per kW in a typical year
  (this year was X% sunnier than the 10-year average)" — or "duller", or "about
  average" within ±1%.
- **Fallback:** if the 10-year request fails, use the replay year as before and say
  "modelled yield N kWh per kW from this year's weather (couldn't fetch the 10-year
  average)". It never blocks the view.

**Approaches.** (a) chosen — scale the replay year by monthly factors; (b) replay all
10 years against the one year of load — 10× the simulation work and the load wouldn't
match the weather anyway; (c) only show the "X% sunnier" warning without correcting —
leaves the headline numbers biased. No toggle (simpler); the line shows both facts.

**Calls (builder's, not the owner's):** 10 years; months by calendar month of the
hour's start (UTC); the residual Open-Meteo-vs-PVGIS difference (~5–10%) is not
corrected — the yield shown lets the owner compare with an installer's estimate.
