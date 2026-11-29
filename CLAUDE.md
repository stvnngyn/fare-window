# Fare Window

A personal flight price tracker for Steven, a Sydney-based traveller. It watches a handful of return economy routes from Sydney, records the lowest fare each day, sends a phone notification when a fare drops below a target, and adds the context Google Flights and Skyscanner don't give: points earn, airline ratings, and stopover guides (food, sights, and whether a night or two is worth adding).

This is a personal tool, not a product. Prefer simple, cheap and reliable over clever. No accounts, no database server, no paid hosting.

## How it works

```
GitHub Actions (daily, 7:17am Sydney)
  └─ scripts/check_prices.py
       ├─ SerpApi google_flights engine, one search per route
       ├─ writes site/data/latest.json         today's snapshot per route
       ├─ appends site/data/history/<ID>.json  one lowest fare per day
       ├─ site/data/alerts.json                alert state, stops repeat alerts
       ├─ site/data/usage.json                 SerpApi searches used per month
       └─ ntfy.sh push to Steven's phone when a fare beats its target
  └─ commits site/data, then deploys site/ to GitHub Pages
```

- `site/data/watchlist.json`: the routes, dates, targets (AUD) and approximate one-way miles. **This is the main thing Steven edits.**
- `site/index.html`, `styles.css`, `app.js`: static front end, no build step. Loads `data/*.json`; if that fails (opened as a local file, or before the first check) it falls back to `sample.js`.
- `site/content.js`: editorial content (airline ratings, points programmes and earn rates, stopover guides). Keyed by IATA airline code and airport code.
- `scripts/fixtures/serpapi_sample.json`: a **synthetic** response shaped like SerpApi's docs. Used by tests and `--mock`.

## Commands

```bash
python3 -m unittest discover scripts             # tests (stdlib only)
python3 scripts/check_prices.py --mock           # full pipeline with fake fares, no API calls
python3 scripts/check_prices.py --only HND       # one live search (uses 1 of the monthly quota)
python3 scripts/check_prices.py --test-alert     # sends a test phone notification
python3 -m http.server 8000 -d site              # preview at http://localhost:8000
```

A live run deletes any mock history first, so mock runs can't pollute real data.

## Hard constraints

- **SerpApi quota.** The free plan is 250 searches a month. 6 routes × 31 days = 186. `MONTHLY_LIMIT` in the script is 240. Before adding routes or a second daily run, do the maths and tell Steven if it needs the paid plan (Starter, US$25/mo for 1,000).
- **Never commit secrets.** `SERPAPI_KEY` and `NTFY_TOPIC` live in GitHub repository secrets and in a local `.env` that is gitignored.
- **Label what isn't real.** The page must always say whether it shows live, mock or sample data. Points figures are estimates and must say so. Ratings stay labelled as placeholders until stage 3 replaces them.
- **Python standard library only** in `scripts/` unless there's a strong reason. No framework or bundler for the site.
- Australian English, AUD, dates like "12 Feb 2027".

## Stages

Work through these in order. Finish and check each one with Steven before starting the next.

### Stage 1: live pipeline (do this first)
1. Help Steven create the GitHub repo, add the two secrets, and turn on Pages (Settings → Pages → Source: GitHub Actions). He is not a developer; give him click-by-click steps and do anything you can from the terminal (`gh` CLI) yourself.
2. Run one real search: `python3 scripts/check_prices.py --only HND`. Save the raw response as `scripts/fixtures/serpapi_real_hnd.json` (strip the api key from `search_parameters`) and check the parser against it. **Open questions to settle from the real response:**
   - Is `price` on a round-trip search the full return fare? (The docs don't say outright. Compare with Google Flights in a browser.)
   - Is `price_insights` present for these routes, and is `price_history` daily?
   - Does `airline_code` from `flight_number` work for codeshares and low-cost carriers?
3. Add a test that runs the parser over the real fixture.
4. Run the workflow from the Actions tab, confirm data commits, the Pages site shows "Live fares", and `--test-alert` reaches Steven's phone.

### Stage 2: make the page honest about live data
- Show when each route was last checked, and an error state per route if its last check failed (`latest.json` keeps an `error` field).
- Options with mixed airlines (e.g. a codeshare): show all carriers, credit points to the operating airline.
- Overnight layovers (`overnight: true`) get a tag; they're natural stopovers.
- Mobile pass: Steven mostly checks this on his phone.

### Stage 3: content Steven can trust
- Points: replace the flat `rate` per programme with real earn tables for discount economy (Qantas, Velocity, KrisFlyer, Avios first). Cite where each number came from in a comment.
- Stopover programmes: verify each one in `STOPS[*].programme` is still running and link to the official page.
- Ratings: pick one real source, or switch to Steven's own notes. Don't invent scores.
- Add guides for any layover airport that shows up in live results without one (the page says "No guide for XXX yet").
- Layover practicalities, per airport (Steven's main decision aid; the guides are a personal comparison tool, not a product):
  - Why transit here: stopover programme, free transit tour, visa-free entry for Steven's passport.
  - Time tiers: stay airside / quick trip into town / overnight, with the hours each needs (exit, travel, security back in).
  - Requirements: transit visa or eTA, whether bags are checked through, re-screening, terminal changes and how long they take.
  - Per itinerary, from the data: flag airport changes (the real HND fixture has a MU option arriving PVG and leaving SHA), and short connections.
  - Visa rules change: cite the official source and date-check each entry.

### Stage 4: nice to have (ask before starting)
- Flexible dates: SerpApi's Google Flights calendar API to find the cheapest departure within ±3 days. Check quota first.
- Add or edit routes from the phone (e.g. a GitHub issue form that updates watchlist.json).
- Weekly summary notification on Sunday evenings.
- Premium economy or business for some routes.

## Working with Steven
- He's on his phone a lot and not a developer. Explain choices in plain language, briefly.
- Be direct. If an idea costs money, burns quota or adds upkeep, say so before building it.
