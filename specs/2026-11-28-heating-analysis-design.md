# Heating analysis — design

Status: approved by the owner ("just build it, all of those"), 2026-11-28.
Branch `heating-analysis`, stacked on `solar-sizing` (reuses its Open-Meteo
client, session cache and saved location).

## 1. Intent

The owner asked to "compare gas with the temperature registered and calculate the
efficiency of the boiler". True boiler efficiency (heat out ÷ gas in) can't be
measured from a gas meter and outdoor temperature: nothing records the heat
delivered. What the data does support, and what this builds, is the home's
**energy signature**:

1. **Gas per degree of cold** — kWh of gas per heating degree-day (the slope).
   It rising means the house or boiler got worse; falling shows an improvement.
2. **Baseline** — gas used regardless of weather (hot water, cooking), kWh/day,
   and its share of the year.
3. **Heating comes on below** — the balance-point outdoor temperature.
4. **Weather-adjusted year-on-year** — each year's use replayed in a typical
   year, so a mild winter doesn't look like an improvement.
5. **Heat-pump size** — peak heat loss on a cold design day, and a typical
   year's heat demand and the electricity a heat pump would use.

Non-goals: costs in £ (kWh only — Intelligent Go publishes no simple unit rate,
and the spec's "simpler option" rule applies), indoor temperature, per-room
heat loss, boiler settings advice, anything persisted beyond the location.

## 2. Approaches

- **Daily change-point regression (chosen).** Daily gas kWh vs daily mean
  outdoor temperature; fit `gas = base + slope × max(0, Tb − T)` by grid search
  over Tb. Standard (PRISM / "energy signature"), robust to meter gaps, cheap.
- Half-hourly model with heating schedules: needs indoor temperature and
  thermostat schedule we don't have; noisy. Rejected.
- Monthly degree-day tables (degreedays.net style): too few points to find the
  balance point reliably from one year. Rejected.

## 3. Data

- **Gas readings**: the last 24 complete months via the existing
  `getFuelData('gas', …)` and session cache (`readingsKey`). A **valid day** is
  a London day with every half-hour present (`slotsInLondonDay`); its gas is
  the sum. Gaps are dropped, not filled.
- **Temperature**: Open-Meteo archive `daily=temperature_2m_mean`,
  `timezone=Europe/London` (so days are London days), one request from 10 years
  before the 24-month window to its end. New client method
  `getDailyTemperature({ latitude, longitude, startDate, endDate })` →
  `{ time: string[], meanC: (number|null)[] }`. Null days are dropped. Errors
  say "Couldn't fetch temperature data".
- **Location**: the solar plan's latitude/longitude. If unset, the Heating view
  shows a two-field form that saves them into the solar plan (the Solar view then
  starts with them filled).

## 4. Model (`src/engine/heating.js`)

Constants (`HEATING_CONSTANTS`):
- boiler efficiency **0.85** (typical in-use condensing boiler; stated in the UI)
- design outdoor temperature **−3 °C** (England-wide approximation of MCS values)
  and indoor **21 °C** (MCS living-room value)
- heat-pump seasonal COP **3.0**
- balance-point search **10–20 °C in 0.5 °C steps**
- a year is analysable with **≥ 180 valid days**, of which **≥ 30 below 10 °C**

`fitSignature(points)` — `points: {kWh, tempC}[]`. For each Tb, ordinary least
squares of kWh on `hdd = max(0, Tb − T)`; skip a Tb whose slope ≤ 0, intercept
< 0 or hdd has no variance; keep the lowest residual sum of squares. Returns
`{ baseKWhPerDay, kWhPerDegreeDay, balanceC, r2, n }` or null.

`analyseHeating({ gasDays, temps, years })`:
- `current` = last 12 complete months, `previous` = the 12 before.
- Per year with enough data: the fit, `daysUsed`, `baseShare` =
  base × days ÷ total gas over valid days, and the **typical-year gas** =
  `base × 365 + slope × typicalHdd(Tb)`, where `typicalHdd(Tb)` = mean daily
  `max(0, Tb − T)` over the 10 years before the 24-month window × 365.
- `changePct` = current typical-year gas vs previous (each at its own fit, same
  10-year weather), rounded; null without a previous year.
- `colderPct` = the current year's degree-days at Tb vs the typical, as a %.
- Heat loss `W/°C = slope × 0.85 × 1000 / 24`.
- Heat pump: `peakKw = slope × 0.85 × (21 − (−3)) / 24` — heat loss across the
  installer's design difference, no credit for internal gains (sizing from Tb
  would credit them and undersize); typical heat demand
  `= (base × 365 + slope × typicalHdd) × 0.85` kWh; electricity = demand ÷ 3.
- Points for the chart: `{ day, tempC, kWh }` for the current year, and the fitted
  line at Tb.

Insufficient data (no gas meter, or the current year below the thresholds)
gives a status, not a model.

## 5. Screen

Energy tab switch becomes **Usage | Solar | Heating** (always opens on Usage).
Heating view, top to bottom:

1. Summary: "Your heating comes on below about **15.5 °C** outside and uses
   **2.4 kWh of gas for each degree colder** a day." / "Hot water and cooking:
   about **8 kWh a day** (22% of your gas); heating the other 78%." / "Heat loss:
   about **110 W per °C** (assuming an 85%-efficient boiler)." / model fit R².
2. Year on year: "In a typical year you'd use **11,200 kWh** of gas at last
   year's rate — 6% less than the year before (11,900 kWh)." plus "Last winter
   was 8% milder than the 10-year average." Without a previous year: "Needs
   another year of readings to compare years."
3. Heat pump: "**About 6.2 kW** to keep the house at 21 °C when it's −3 °C outside. A
   typical year needs about 9,500 kWh of heat — about 3,200 kWh of electricity
   for a heat pump (seasonal efficiency 3)."
4. Chart: daily gas vs daily mean temperature (scatter) with the fitted line;
   "View as table" shows per-month mean temperature, gas kWh and valid days.
5. Footnote: why boiler efficiency itself can't be measured; "Weather data:
   Open-Meteo".

Refresh control portals into the header like Solar. States: unconfigured,
needs-location, loading, error (Retry), no-gas, insufficient ("Needs at least
180 days of complete gas readings in the last 12 months, including 30 cold
days (have N)").

## 6. Left to the builder

Formatting, chart styling (reuse `useChartTokens`), test fixtures.
