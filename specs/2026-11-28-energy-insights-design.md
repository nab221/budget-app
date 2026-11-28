# Energy insights — design

Status: approved by the owner ("Build these"), 2026-11-28. Branch
`energy-insights`, stacked on `heating-analysis` (reuses its gas signature).

## 1. Intent

The owner asked for "smart analysis" of their Octopus data. Five insights, each
in kWh and £ at the prices actually paid, in a new **Insights** view (Energy
switch: Usage | Insights | Solar | Heating):

1. **This month so far** — cost to the last complete day, projected to the
   month's end, against the same month last year; gas against what this month's
   weather predicts.
2. **Where the money went** — the last 12 complete months split into always-on
   electricity, car charging, other electricity, heating, hot water and cooking,
   and standing charges.
3. **Always-on electricity** — the floor the home never drops below, as watts,
   and its yearly kWh and £.
4. **Car charging** — kWh and £ per month and in total, and the average p/kWh
   paid for charging against the rest of the house.
5. **Unusual days** — the last 90 days' days well above their usual: electricity
   against the same weekday, gas against the weather.

Non-goals: tariff comparison (the Solar view does it), dashboard cards (energy
data is fetched live; the dashboard's insight engine reads only stored data),
anything persisted, notifications.

## 2. Approaches

- **Rules over the existing readings (chosen).** Transparent thresholds the page
  can explain in one sentence; reuses the Usage view's cached data and the
  heating fit.
- Statistical anomaly detection (e.g. seasonal decomposition): harder to explain
  and to trust for one household's year of data. Rejected.
- Appliance disaggregation: not feasible from half-hourly data. Rejected.

## 3. Data

- Both fuels' FuelData for the Usage view's Direct Debit range (last 12 complete
  months to today) — same request and cache key, so nothing new is fetched after
  Usage has loaded.
- Daily mean temperature from the last 12 months' start to yesterday, at the
  solar plan's location, when one is saved. A failed fetch only drops the gas
  split, gas anomalies and gas-versus-weather; the page says why.

## 4. Model (`src/engine/energy-insights.js`)

- Electricity half-hours are the real readings (no gap filling) with their unit
  rate. Car vs house uses the Solar engine's split (a half-hour over 2.5 kWh is
  car; its car share is the excess over the house's median for that month and
  half-hour).
- **Always-on** = median over complete days of the day's lowest half-hour, × 2
  as kW. Yearly cost = kWh × the period's mean half-hourly rate (what a constant
  load pays). "Every 10 W saves…" scales that.
- **Split**: always-on = Σ min(base, house) × rate per half-hour; car = Σ car ×
  rate; other electricity = the rest of the electricity energy cost. Gas with the
  heating fit (`fitYear`, same gates as the Heating view): hot water and cooking
  = Σ min(day's gas, base) at the day's price; heating = the rest. Without a fit,
  one "Gas" row. Standing charges for both fuels. Rounded per category; rows at
  £0 dropped.
- **Unusual electricity day** (complete days in the last 90): house kWh (car
  out) ≥ the median of the same weekday ±6 weeks (≥ 4 such days) by at least
  3 kWh **and** 50%.
- **Unusual gas day**: gas ≥ the fit's prediction at that day's temperature by
  at least 5 kWh **and** 2.5 × the fit's residual SD.
- Top 5 by extra £.
- **This month**: up to the earliest of the fuels' last complete day; needs ≥ 3
  days. Projection = so far ÷ days × days in month. Last year's month needs ≥ 25
  days with readings for every fuel. Gas vs weather = actual ÷ predicted over the
  month's complete days with a temperature. Within ±3% reads "in line" /
  "about the same".

## 5. Screen

Panels in order: This month so far · Where the money went (bar per category
with £, %, kWh) · Always on · Car charging (by-month table on request) ·
Unusual days (with a line saying how each fuel is compared). Refresh control in
the header like Solar and Heating. States: unconfigured, loading, error (Retry),
no meters, ready. Notes for no location / temperature failure.

## 6. Left to the builder

Copy details, styling, fixtures.
