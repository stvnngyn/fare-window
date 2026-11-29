# Fare Window

My flight price tracker for trips out of Sydney. It checks fares once a day, sends a phone notification when a route drops below my target, and shows points earn, airline ratings and stopover ideas for each option.

## Setup (about an hour, once)

1. **Phone alerts.** Install the free **ntfy** app (iOS or Android). Tap + and subscribe to a topic with a long random name, e.g. `fare-window-7f3k9q2x`. Anyone who knows the name can read it, so don't use something guessable.
2. **Fare data.** Sign up at serpapi.com (free plan: 250 searches a month) and copy your API key.
3. **GitHub.** Create a repo and push this folder. Then:
   - Settings → Secrets and variables → Actions → add `SERPAPI_KEY` and `NTFY_TOPIC`.
   - Settings → Pages → Source: **GitHub Actions**.
   - Actions tab → "Check fares and publish" → **Run workflow**.
4. Open the Pages link. The banner should say **Live fares**.

Claude Code can do most of step 3 for you. Open this folder in Claude Code and say "do stage 1".

## Everyday use

- Change routes, dates or targets in `site/data/watchlist.json`. Six routes fit the free plan; more needs a paid one.
- Stopover guides, ratings and points rules are in `site/content.js`.

## Privacy

On a free GitHub account, Pages only works with a **public** repo, so the watchlist and prices are visible to anyone who finds it. Nothing personal is in there, and the keys stay in secrets. If you'd rather keep it private, use GitHub Pro or skip Pages and rely on the phone alerts.
