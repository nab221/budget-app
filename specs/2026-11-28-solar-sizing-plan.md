# Solar & Battery Sizing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Solar view inside the Energy tab that replays the owner's last 12 months of half-hourly electricity use against modelled solar for their roof, for a grid of panel × battery sizes on four Octopus tariffs, and shows per option the payback year and the 25-year gain vs savings — measured against the best free tariff switch.

**Architecture:** Three pure engine modules: `solar.js` (load prep, car split, solar model, slot simulation), `solar-tariffs.js` (product picking, 48-slot London price profiles), `solar-finance.js` (sizes, costs, payback/NPV, whole-model orchestration). Two fetch-injected clients (`openMeteo.js` new; `octopus.js` gains public product/rate calls). A `useSolarData` hook shares the Energy tab's session cache, and the UI adds a Usage | Solar switch to `Energy.jsx`. One new settings key, `solarPlan`.

**Tech Stack:** React 18 (JSX), Vitest + Testing Library, Dexie (settings only).

**Spec:** `specs/2026-11-28-solar-sizing-design.md` (read it first; this plan argues from it). Background: `specs/2026-11-28-energy-tab-design.md`.

## Global Constraints

- Energy in kWh as floats; money accumulated in **fractional pence** and rounded to **integer pence once per scenario-year** (and once per month row for the detail table). Quote prices at rest are **integer pence** (`pricePence`).
- Slot positions are **London clock half-hours** (`slotOfDay` 0–47); clock-change days have 46/50 slots and must work.
- Prices: today's rates only, Direct Debit or `null` payment method, `value_inc_vat`; applied to every day by London clock time.
- Named constants (in `solar.js` `SOLAR_CONSTANTS`): performance ratio **0.85**, round-trip **0.9** (applied on charge), battery power **5 kW**, export limit **3.68 kW**, charger **7 kW**, car-slot threshold **2.5 kWh**, panel degradation **0.005/yr**, replacement year **12**, lifetime **25** years.
- Typical prices (in `solar-finance.js` `TYPICAL_PRICES_PENCE`): panels **100000 + 150000/kWp**; battery **100000 + 35000/kWh**; replacement **35000/kWh + 100000** inverter.
- Battery columns **0, 5, 10, 15** kWh; panel rows per §5 of the design.
- Tariff ids: `'flexible' | 'go' | 'iog' | 'flux'`. Flux needs panels *and* a battery; it is never the free-switch reference.
- Savings are always **best-free-switch cost − scenario cost** (owner-agreed).
- Open-Meteo credit line "Weather data: Open-Meteo" on the Solar view.
- Never persist readings, weather, prices or results. No schema version bump.
- No `innerHTML`, no `window.*` handler globals, no inline `onclick=`. Money on screen via `Money`.
- Every engine test must also pass under `npm run test:tz`.
- Branch: `solar-sizing`; never commit to `main`.

## Review Focus

1. **Clock-change days** in the load grid and price profiles (29 Mar 2026 = 46 slots, 25 Oct 2026 = 50): every slot gets its London `slotOfDay`, prices apply by clock time → tests in Tasks 1 and 2.
2. **Fewer than 12 months of readings** (smart meter fitted mid-year): no grid, "Needs 12 months of electricity readings (have N)" → tests in Tasks 4 and 8.
3. **Open-Meteo `null` irradiance hours** (the archive has occasional gaps): treated as 0 generation, never `NaN` in totals → test in Task 2.
4. **A tariff that can't be found or priced** (product re-issued, IOG publishing no unit rates): that tariff shows "Prices unavailable", the others still run, the free-switch reference picks among the available ones → tests in Tasks 2, 4 and 8.
5. **A small roof** (`maxKwp` 1.5 or 0.4): rows `[0, 1.5]` / `[0]`, no duplicate or zero-size panel rows → test in Task 4.

---

### Task 1: Engine — London slots, load grid, car split

**Files:**
- Create: `src/engine/solar.js`
- Test: `src/engine/solar.test.js`

**Interfaces:**
- Consumes: `londonDay`, `addDays`, `addMonths` from `src/engine/energy.js`.
- Produces:
  - `SOLAR_CONSTANTS` (values in Global Constraints).
  - `londonSlotOfDay(isoInstant: string) -> number` — `hh*2 + (mm>=30)` in Europe/London.
  - `prepareLoad(readings: {start, kWh}[], from: 'yyyy-MM-dd', to: 'yyyy-MM-dd') -> { slots: Slot[], monthsWithReadings: number }` — one Slot per real half-hour instant from London midnight of `from` to London midnight of `to`; gaps filled per design §3.1. `Slot = { start: ISO, day, month: 'yyyy-MM', slotOfDay, weekday: 0..6 (Mon=0), weekKey: 'yyyy-MM-dd' (that week's Monday), kWh }`.
  - `splitCar(slots: Slot[]) -> { slots: SplitSlot[], carKWh: number }` where `SplitSlot = Slot & { house: number, car: number }`.

- [ ] **Step 1: Branch and commit the design and plan**

```bash
git checkout -b solar-sizing
git add specs/2026-11-28-solar-sizing-design.md specs/2026-11-28-solar-sizing-plan.md
git commit -m "Solar sizing: design and plan"
```

- [ ] **Step 2: Write the failing tests**

- `londonSlotOfDay`: `'2026-01-01T13:00:00Z'` → 26; `'2026-07-01T23:30:00Z'` → 1 (00:30 BST); `'2026-10-25T00:30:00Z'` and `'2026-10-25T01:30:00Z'` → both 3 (01:30 twice).
- `prepareLoad` over `'2026-03-29'..'2026-03-30'` yields 46 slots; over `'2026-10-25'..'2026-10-26'` yields 50.
- Gap fill: a month where slot-of-day 10 is 0.2 kWh on every day except one missing → the missing slot gets 0.2; a reading-free month counts as not having readings (`monthsWithReadings` excludes it) and its slots are 0.
- `splitCar`: in one month, slot-of-day 2 is 3.7 kWh on one day and 0.2 on the others → that slot `car` 3.5, `house` 0.2; slots ≤ 2.5 kWh have `car` 0; `carKWh` sums. A month with **no** car slots → all `car` 0, `carKWh` 0. A slot over 2.5 where every same-slot sibling is also a car slot → median of an empty set is 0, so `car` = the whole slot.

- [ ] **Step 3: Run to see them fail**

Run: `npx vitest run src/engine/solar.test.js` — Expected: FAIL (module not found).

- [ ] **Step 4: Implement the three functions and constants in `src/engine/solar.js`**

London clock via `Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })`. Generate slot instants by stepping 30 min from `London midnight of from` (find it as `energy.js` does: start at `${addDays(from,-1)}T22:00:00Z` and skip instants whose `londonDay` < `from`). Median per (month, slotOfDay) over non-car slots.

- [ ] **Step 5: Run tests (both normal and TZ)**

Run: `npx vitest run src/engine/solar.test.js && TZ=Europe/London npx vitest run src/engine/solar.test.js` — Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/engine/solar.js src/engine/solar.test.js
git commit -m "Solar engine: London slots, load grid, car split"
```

---

### Task 2: Engine — solar model and tariff price profiles

**Files:**
- Modify: `src/engine/solar.js` (add `solarPerKwp`, `FACING_AZIMUTH`)
- Create: `src/engine/solar-tariffs.js`
- Test: `src/engine/solar.test.js`, `src/engine/solar-tariffs.test.js`
- Fixture: `src/engine/__fixtures__/octopus-products-2026-11-28.json` (record `GET /v1/products/?brand=OCTOPUS_ENERGY&is_business=false` live, trimmed to `code`, `display_name`, `direction`, `is_business`, `available_from`)

**Interfaces:**
- Produces:
  - `FACING_AZIMUTH = { S: 0, SE: -45, SW: 45, E: -90, W: 90 }`.
  - `solarPerKwp(hourly: { time: string[], gti: (number|null)[] }, slots: Slot[]) -> Float64Array` — kWh per kWp per slot = `gti/1000 × 0.85 × 0.5`. Hour `T` (Open-Meteo, `timezone=GMT`) is the mean of `[T−1h, T)` and feeds the two slots starting at `T−1h` and `T−30m`. **Confirm this convention against the Open-Meteo archive docs before writing the test;** if it's instantaneous at `T`, feed `T` and `T+30m` and note the change in the PR.
  - `pickSolarProducts(products) -> { flexible, go, iog, fluxImport, fluxExport, outgoing }` — product codes or `null`, per the design §3.3 table (latest `available_from`; exclude `-FIX-`, business, and display names other than exactly "Flexible Octopus" / "Intelligent Octopus Go").
  - `tariffCode(productCode, region) -> 'E-1R-<code>-<region>'`.
  - `priceProfile(rates: {from, to, value}[], refDay: 'yyyy-MM-dd') -> number[48] | null` — the rate in force at each London clock half-hour of `refDay`; `null` if any slot has no rate.
  - `IOG_WINDOW = { startSlot: 47, endSlot: 11 }` (23:30–05:30 London, end exclusive, wraps midnight); `iogPriceProfile({ dayRate, nightRate }) -> number[48]`.
  - `buildTariff({ id, label, importPrices, exportPrices, standingPence }) -> Tariff` where `Tariff = { id, label, importPrices, exportPrices, standingPence, cheap: boolean[48], peak: boolean[48], gridCharge: boolean, peakExport: boolean, needsHardware: boolean }`; `cheap[i] = importPrices[i] === min && min < max`; `peak` likewise for max; `gridCharge = id !== 'flexible'`; `peakExport = needsHardware = id === 'flux'`.

- [ ] **Step 1: Write the failing tests**

- `solarPerKwp`: hour `'2026-06-01T13:00'` gti 600 → slots `12:00Z` and `12:30Z` each `0.255`; a `null` gti → `0`; totals contain no `NaN`.
- `pickSolarProducts(fixture)` → `{ flexible: 'VAR-22-11-01', go: 'GO-VAR-22-10-14', iog: 'IOG-SMB-VAR-26-11-04', fluxImport: 'FLUX-IMPORT-23-02-14', fluxExport: 'FLUX-EXPORT-23-02-14', outgoing: 'OUTGOING-VAR-24-10-26' }`; a list missing Flux → `fluxImport: null`.
- `priceProfile` with Go rates `{00:30–05:30Z: 9.4, else 34.5297}` on `'2026-11-26'` → slots 1–10 are 9.4, the rest 34.5297. The same rates on a BST day (`'2026-07-01'`, window in UTC shifts) → slots 3–12 are 9.4. Missing coverage → `null`.
- Flux import profile (`02:00–05:00` 16.1662, `16:00–19:00` 37.3843, else 26.7752, winter day) → `buildTariff` gives `cheap` true at 4–9 only and `peak` true at 32–37 only.
- `iogPriceProfile({ dayRate: 34.1553, nightRate: 9.9 })` → 9.9 at slots 47 and 0–10 (12 slots), 34.1553 elsewhere.
- Flat Flexible → `cheap` and `peak` all false.

- [ ] **Step 2: Run to see them fail** — `npx vitest run src/engine/solar.test.js src/engine/solar-tariffs.test.js`.
- [ ] **Step 3: Implement** in the files above.
- [ ] **Step 4: Run tests (normal and `TZ=Europe/London`)** — PASS.
- [ ] **Step 5: Commit** — "Solar engine: solar model and tariff price profiles".

---

### Task 3: Engine — the slot simulation

**Files:**
- Modify: `src/engine/solar.js`
- Test: `src/engine/solar.test.js`

**Interfaces:**
- Consumes: `SplitSlot` (Task 1), `Tariff` (Task 2), solar `Float64Array` (Task 2).
- Produces: `simulate({ slots: SplitSlot[], solar: Float64Array, kwp: number, batteryKwh: number, tariff: Tariff, carHomeDays: number[] }) -> ScenarioResult`

```
ScenarioResult = {
  costPence: int,              // import − export + standing, rounded once
  importKWh, exportKWh, clippedKWh, solarKWh,
  solarToHouseKWh, solarToBatteryKWh, solarToCarKWh,
  importPence: int, exportPence: int, standingPence: int,
  yieldKWhPerKwp: number|null, // solarKWh / kwp
  selfSufficiency: number,     // 1 − import/(house+car)
  months: [{ month, importKWh, exportKWh, solarKWh, selfUseKWh, costPence: int }]
}
```

Algorithm (design §6.3–§6.5) — the part the signature doesn't determine:

```
pre-pass: per month, avgDailySurplus = mean over days of Σ max(0, solar·kwp − house)
          per month, eveningReserve  = mean over days of Σ house at slotOfDay 38..47 and 0..3
standing = tariff.standingPence × number of distinct days
for each week (by weekKey), in slot order:
  pool = Σ car in the week
  for each slot s:
    S = solar[s]·kwp ; H = house
    use = min(S, H); S −= use; H −= use                          // 1 solar → house
    charge = min(S, batteryPower, (cap − soc)/0.9); soc += charge·0.9; S −= charge   // 2
    if carHomeDays includes weekday: toCar = min(S, chargerSlot, pool); pool −= toCar; S −= toCar  // 3
    exp = min(S, exportSlot); clipped += S − exp                  // 4
    if tariff.gridCharge and cheap[slotOfDay]:
      target = max(0, cap − avgDailySurplus[month])
      g = min(batteryPower, max(0, target − soc)/0.9) ; import += g ; soc += g·0.9
      import += H                                                 // no discharge in the cheap window
    else:
      d = min(H, soc, batteryPower); soc −= d; import += H − d
      if tariff.peakExport and peak[slotOfDay]:
        e = min(max(0, soc − eveningReserve[month]), batteryPower, exportSlot − exp)
        soc −= e; exp += e
    export += exp
  // car from the grid, after the week's solar pass
  if tariff.gridCharge: spread the remaining pool evenly over the week's cheap slots,
     ≤ chargerSlot each (overflow → next cheap slot, then next non-cheap slot); priced per slot
  else: take the solar-covered kWh off the week's latest car slots; price what's left where it happened
```

`batteryPower` = 2.5 kWh/slot, `exportSlot` = 1.84, `chargerSlot` = 3.5. The battery starts empty and never feeds the car.

- [ ] **Step 1: Write the failing tests** (single synthetic days unless stated; Flexible = flat 25p import, 15p export, 50p/day standing)
  - `no hardware, flat`: 48 slots × 0.5 kWh house → `importKWh` 24, `costPence` 650.
  - `export cap`: kwp 10, one slot solar 0.3/kWp, house 0 → `exportKWh` 1.84, `clippedKWh` 1.16.
  - `battery stores solar`: Flexible, 5 kWh; slot A solar 2 / house 0, slot B house 1 / solar 0 → slot B imports 0; `solarToBatteryKWh` 2.
  - `flexible never grid-charges`: kwp 0, battery 10 → same `costPence` as battery 0.
  - `go grid-charges to target`: kwp 0, battery 10, Go profile → grid import in the cheap window ≈ 11.111 kWh (10 / 0.9), peak-time house load served from the battery.
  - `car on go`: a week whose only car energy is 7 kWh, no solar → that 7 kWh is imported in cheap slots at 9.4p.
  - `solar to car only on home days`: Saturday (weekday 5) in `carHomeDays`, battery full, surplus 2 → `solarToCarKWh` 2; same day not in `carHomeDays` → exported.
  - `battery never feeds the car`: Flexible, soc > 0, a car slot → the battery's discharge equals the house part only.
  - `flux peak export`: Flux, battery 10 full at 16:00, evening reserve 3 → exports down to 3 during 16:00–19:00, within the export cap.
  - `clock-change week`: a week containing 25 Oct runs without error and counts 7 standing-charge days.
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement `simulate`.**
- [ ] **Step 4: Run tests (normal and TZ)** — PASS.
- [ ] **Step 5: Commit** — "Solar engine: half-hour simulation".

---

### Task 4: Engine — sizes, costs, payback, NPV, the whole model

**Files:**
- Create: `src/engine/solar-finance.js`
- Test: `src/engine/solar-finance.test.js`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `TYPICAL_PRICES_PENCE` (Global Constraints), `BATTERY_SIZES = [0, 5, 10, 15]`.
  - `panelSizes(maxKwp: number) -> number[]` — `[0]` plus up to five sizes evenly spaced from 2 to `maxKwp`, rounded to 0.5 (half up), deduplicated, sizes ≤ 0 dropped; if `maxKwp < 2`, `[0, maxKwp floored to 0.5]` when that is above 0 (never more than the roof takes).
  - `typicalCostPence(kwp, batteryKwh) -> int`; `replacementPence(kwp, batteryKwh) -> int` (0 when both are 0).
  - `financials({ costPence, replacementPence, annualSavingPence, savingsRatePct, degradation = 0.005 }) -> { paybackYears: number|null, npvPence: int }` — per design §7 (payback = first year from which the running total stays ≥ 0 through year 25; `null` = "over 25 years").
  - `runSolarModel({ slots: SplitSlot[], solar: Float64Array, tariffs: { flexible?, go?, iog?, flux? }: Tariff|null, currentTariffId: string|null, maxKwp, batterySizes?, carHomeDays, savingsRatePct, quotes: {kwp, batteryKwh, pricePence, label}[] }) -> SolarModel`

```
SolarModel = {
  freeSwitch: { tariffId, costPence, todayCostPence|null, savingVsTodayPence|null },
  panelSizes, batterySizes,
  grid: { [tariffId]: Cell[][] | 'unavailable' },   // [panelIdx][batteryIdx]
  quotes: { label, kwp, batteryKwh, pricePence, cells: { [tariffId]: Cell|'unavailable' } }[],
  best: { tariffId, kwp, batteryKwh, source: 'grid'|'quote', label? } | null,
  carKWhPerYear, carShare, yieldKWhPerKwp           // yield from a 1 kWp run
}
Cell = { eligible: boolean, isReference: boolean, costPence, replacementPence,
         annualSavingPence, paybackYears, npvPence, result: ScenarioResult }
```

- Reference = cheapest 0/0 among available `flexible`, `go`, `iog`; ties → `currentTariffId`. `todayCostPence` = 0/0 on `currentTariffId` (null if that tariff is unavailable).
- `annualSavingPence = freeSwitch.costPence − cell.result.costPence` for every cell on every tariff.
- Flux 0 kWp row and 0 kWh column → `eligible: false`. 0/0 cells are never `best`.
- `best` = the eligible non-0/0 cell or quote cell with the highest `npvPence`.

- [ ] **Step 1: Write the failing tests**
  - `panelSizes(6)` → `[0,2,3,4,5,6]`; `(4.5)` → `[0,2,2.5,3.5,4,4.5]`; `(10)` → `[0,2,4,6,8,10]`; `(1.5)` → `[0,1.5]`; `(0.4)` → `[0]`.
  - `typicalCostPence(4,0)` 700000; `(4,10)` 1150000; `(0,10)` 450000; `(0,0)` 0. `replacementPence(4,10)` 450000; `(4,0)` 100000; `(0,0)` 0.
  - `financials` (degradation 0, rate 0): cost 700000, saving 70000, replacement 100000 → payback 10, npv 950000. Dip: cost 700000, saving 80000, replacement 400000 → payback 14 (not 9). Saving 10000 → payback `null`. Rate 4%: `npvPence` equals the closed form computed in the test.
  - `runSolarModel` on a synthetic year (365 days; house 0.3 kWh/slot; a 7 kWh car charge every Sunday at 18:00 on top; a bell-shaped `solar` per kWp; Flexible 25p/15p, Go 9.4/34.53 + Outgoing 12p, Flux and IOG fixtures; current = flexible): reference is `go` or `iog` (not flexible), `freeSwitch.savingVsTodayPence > 0`; every cell's `annualSavingPence === freeSwitch.costPence − result.costPence`; flux row 0 is `eligible: false`; `best` has the max `npvPence` and isn't 0/0; a quote `{kwp: 4.3, batteryKwh: 9.5}` appears in `quotes` with its own cells; with `tariffs.iog = null`, `grid.iog === 'unavailable'` and the reference picks among the rest.
  - `runSolarModel` with `tariffs.flexible = null` and `currentTariffId 'flexible'` → `todayCostPence` and `savingVsTodayPence` are `null`.
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement.** Simulate each (kwp, battery, tariff) once; reuse results across quote cells only when sizes match exactly.
- [ ] **Step 4: Run tests (normal and TZ)** — PASS.
- [ ] **Step 5: Commit** — "Solar engine: sizes, costs, payback and model".

---

### Task 5: API — Open-Meteo client and Octopus public tariff calls

**Files:**
- Create: `src/api/openMeteo.js`, `src/api/openMeteo.test.js`
- Modify: `src/api/octopus.js`, `src/api/octopus.test.js`

**Interfaces:**
- Produces:
  - `createOpenMeteoClient({ fetch }) -> { getHourly({ latitude, longitude, tilt, azimuth, startDate, endDate }, signal) -> Promise<{ time: string[], gti: (number|null)[], temperature: (number|null)[] }> }` — URL `https://archive-api.open-meteo.com/v1/archive` with `hourly=global_tilted_irradiance,temperature_2m&timezone=GMT`; `time` returned as given (`yyyy-MM-ddTHH:mm`, GMT).
  - `OpenMeteoError` with `code: 'network'|'http'`; `openMeteoErrorMessage(err)` → "Couldn't fetch sunlight data" for both.
  - Octopus client additions: `getProducts(signal) -> product[]` (all pages of `/products/?brand=OCTOPUS_ENERGY&is_business=false`), `getProductDetail(code, signal) -> object`, `getTariffRates(tariffCode, kind: 'standard-unit-rates'|'standing-charges', fromIso, toIso, signal) -> {from, to, value}[]` (electricity; reuse the existing private `getRates`).

- [ ] **Step 1: Write the failing tests** — Open-Meteo: request URL has every parameter (`tilt=35`, `azimuth=0`, dates); parses `hourly.time/global_tilted_irradiance/temperature_2m`; fetch rejection → `code 'network'`; HTTP 400 → `code 'http'`. Octopus: `getProducts` follows `next`; `getTariffRates` filters non-DD payment methods and clamps windows (mirror the existing `getRates` tests).
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — `npx vitest run src/api` — PASS.
- [ ] **Step 5: Commit** — "Open-Meteo client; Octopus public product and rate calls".

---

### Task 6: Settings — the `solarPlan` key

**Files:**
- Modify: `src/db/settings.js`, `src/db/settings.test.js`

**Interfaces:**
- Produces: `SETTINGS_DEFAULTS.solarPlan = null`; `normaliseSolarPlan(plan) -> SolarPlan|null` (exported); `settings.getSolarPlan()`, `settings.setSolarPlan(plan)`.

```
SolarPlan = { latitude: number|null, longitude: number|null, facing: 'S'|'SE'|'SW'|'E'|'W',
  pitchDeg: number, maxKwp: number|null, carHomeDays: number[], savingsRatePct: number,
  quotes: { kwp: number, batteryKwh: number, pricePence: int, label: string }[] }
```

Defaults when a field is missing or invalid: `facing 'S'`, `pitchDeg 35`, `carHomeDays [0,2,4,5,6]`, `savingsRatePct 4`, `quotes []`, lat/long/maxKwp `null`. Ranges: lat −90..90, long −180..180, pitch 0..90, maxKwp >0..50, savings 0..20, carHomeDays unique sorted ints 0–6, quote `kwp ≥ 0`, `batteryKwh ≥ 0`, not both 0, `pricePence` positive integer, `label` trimmed ≤ 60 chars (quotes failing these are dropped).

- [ ] **Step 1: Write the failing tests** — default `null`; round-trip of a valid plan; lat 200 → `null`; facing 'N' → 'S'; duplicate/unsorted days normalised; quote with `pricePence: 0` dropped; `pricePence: 650000.4` → 650000.
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement** next to the Energy settings block.
- [ ] **Step 4: Run** — `npx vitest run src/db/settings.test.js` — PASS.
- [ ] **Step 5: Commit** — "Settings: solarPlan".

---

### Task 7: `useSolarData` hook with the shared session cache

**Files:**
- Create: `src/ui/energy/energyCache.js`, `src/ui/energy/useSolarData.js`, `src/ui/energy/useSolarData.test.jsx`, `src/ui/energy/fakeOpenMeteo.js`
- Modify: `src/ui/energy/useEnergyData.js` (import the cache from `energyCache.js`; keep exporting `clearEnergyCache`), `src/ui/energy/fakeOctopus.js` (serve `/products/` list, product detail, and Go/IOG/Flux/Outgoing rates by tariff code)

**Interfaces:**
- Produces:
  - `energyCache.js`: `cached(key, load)`, `clearEnergyCache()`, `toInstants({from, to}) -> [fromIso, toIso]`, `readingsKey(prefix, fuel, range) -> string` — `useEnergyData` switches to `readingsKey` so both hooks hit the same entry for the DD range.
  - `useSolarData({ now?: Date }) -> { status: 'unconfigured'|'needs-plan'|'loading'|'insufficient'|'ready'|'error', error, model: SolarModel|null, monthsWithReadings, range: {from, to}|null, plan: SolarPlan|null, savePlan(plan) -> Promise, refresh() }`.
- Flow: config (`gatherEnergyConfig`) + `settings.getSolarPlan()` via `useLiveData` → account (cached) → electricity readings for the DD range `{ last12.from, tomorrow }` (cached, same key) → `prepareLoad` sliced to `last12` → `splitCar`; Open-Meteo for `last12` (cache key `lat|long|pitch|azimuth|from|to`); products + today's rates per role for the region (cache key `region|today`; IOG falls back to `getProductDetail` `four_rate_ev_electricity_tariffs._<region>.direct_debit_monthly` day/night/standing when `standard-unit-rates` is empty) → `useMemo(runSolarModel)` keyed on data + plan, so editing quotes or savings rate re-runs without refetching. `monthsWithReadings < 12` → `insufficient`. A role that fails to price → that tariff `null` (not an error).

- [ ] **Step 1: Write the failing tests** — unconfigured; `needs-plan` while lat/long/maxKwp missing; ready with a model whose `grid.flux` exists; readings fetched **once** when the Energy usage hook already loaded the DD range (count fetch calls to `/electricity-meter-points/`); `insufficient` with readings starting 5 months ago; Open-Meteo 500 → `error` with code `http`; fake with no IOG rates and no product detail → `model.grid.iog === 'unavailable'`, status `ready`; changing `savingsRatePct` via `savePlan` doesn't refetch weather.
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement** (AbortController + run counter, as in `useEnergyData`).
- [ ] **Step 4: Run** — `npx vitest run src/ui/energy` — PASS (existing Energy tests still green).
- [ ] **Step 5: Commit** — "Solar data hook sharing the Energy session cache".

---

### Task 8: Solar view UI

**Files:**
- Modify: `src/ui/Energy.jsx` (a `PeriodSelector` with options Usage/Solar in the header; when Solar: hide the month/year navigation, render `SolarView`)
- Create: `src/ui/energy/SolarView.jsx`, `SolarPlanForm.jsx`, `SolarGrid.jsx`, `SolarDetail.jsx`, `solarRender.test.jsx`
- Modify: the Energy stylesheet section for the grid (follow existing `energy__*` class naming)

**Interfaces:**
- Consumes: `useSolarData`, `SolarModel`, `Money`, `EmptyState`, `PeriodSelector`.

Exact copy fixed by the design:
- Free-switch line: `Free first: switching to {label} saves {£}/yr with nothing to buy. Savings below are on top of that.` — hidden when `savingVsTodayPence` is null or ≤ 0 (then: `You're already on the cheapest tariff without buying anything.`).
- Best line: `Best: {kWp} kW + {kWh} kWh on {tariff} — adds {£}/yr, pays back in {n} yrs, {±£} vs savings over 25 yrs`.
- Context line: `Based on {Mon yyyy} – {Mon yyyy} · car charging {n} kWh/yr ({p}%) · modelled yield {n} kWh per kW`.
- Cells: line 1 `{n} yrs` / `Over 25 yrs`; line 2 `+£X vs savings` / `−£X vs savings`; 0/0 reference cell `free switch (reference)`; ineligible `—` with title "Flux needs panels and a battery"; unavailable tariff tab `Prices unavailable`.
- Insufficient: `Needs 12 months of electricity readings (have {N})`.
- Assumptions (detail panel footer): `Energy prices held at today's rates. Savings rate {r}% a year, as entered. Typical prices are UK guide prices from late 2026 — replace them with quotes.`
- Credit: `Weather data: Open-Meteo`.

Behaviour: cells are `<button>`s with an `aria-label` that includes the annual saving; ★ on `model.best`; the tariff selector opens on `best.tariffId`; selecting a cell or quote row opens `SolarDetail` (annual figures from `ScenarioResult`, a monthly table, cost and its source "typical price" / "your quote: {label}"). The plan form collapses to the one-line summary once complete; quotes entered in pounds, stored in pence via `toPence`.

- [ ] **Step 1: Write the failing tests** (render with a fixture `SolarModel` and a mocked hook) — switch shows the Solar view and hides period navigation; free-switch line text; ★ on the best cell; a quote row renders with its label; clicking a cell shows its detail with the monthly table; `insufficient` message; a tariff marked unavailable; Flux 0/0 shows `—`; plan form saves a quote in pence.
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — `npm test -- --run` — all PASS.
- [ ] **Step 5: Commit** — "Energy tab: Solar view".

---

### Task 9: Spec amendment and verification with real data

**Files:**
- Modify: `specs/REFACTOR-SPEC.md` (add "⚠ Amendment 2026-11-28 (m) — Solar & battery sizing" above amendment (l), in the same style: summary, link to the design, Open-Meteo is a second read-only external source and not sync (§8), the Energy tab's "no tariff comparison" / "no solar/battery" non-goals lifted for the Solar view only).

- [ ] **Step 1: Write the amendment.**
- [ ] **Step 2: Full checks** — `npm test -- --run && npm run test:tz && npm run build` — all pass.
- [ ] **Step 3: Verify in the browser** (use the `verify` skill's recipe): with the owner's real account, enter a roof, and check — (a) modelled yield 800–1,000 kWh per kW for a south roof; (b) car kWh/yr plausible against the car's own app; (c) the free-switch line's tariff and saving are plausible; (d) adding a 4.3 kW + 9.5 kWh quote adds a row; (e) Usage view unchanged; (f) screenshot for the PR.
- [ ] **Step 4: Commit** — "Spec amendment (m): Solar view".
