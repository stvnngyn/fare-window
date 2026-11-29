#!/usr/bin/env python3
"""Daily fare check for Fare Window.

For each route in site/data/watchlist.json:
  1. Ask Google Flights (through SerpApi) for return economy fares.
  2. Save today's snapshot to site/data/latest.json and add today's lowest fare to site/data/history/<ID>.json.
  3. Send a phone notification through ntfy when a fare drops below the route's target.

Standard library only, so it runs anywhere Python 3.10+ is installed.

Environment variables:
  SERPAPI_KEY   SerpApi key (not needed with --mock)
  NTFY_TOPIC    ntfy topic your phone subscribes to (alerts are skipped if unset)
  NTFY_SERVER   defaults to https://ntfy.sh

Usage:
  python3 scripts/check_prices.py            # live run
  python3 scripts/check_prices.py --mock     # fake fares from the fixture, no API calls
  python3 scripts/check_prices.py --only HND # one route
  python3 scripts/check_prices.py --no-alerts
"""
from __future__ import annotations

import argparse
import json
import os
import random
import sys
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "site" / "data"
FIXTURE = Path(__file__).resolve().parent / "fixtures" / "serpapi_sample.json"
SERPAPI_URL = "https://serpapi.com/search.json"
MONTHLY_LIMIT = 240          # SerpApi free plan is 250 searches a month; keep a margin for manual tests
MAX_OPTIONS = 8              # flight options kept per route
FURTHER_DROP_AUD = 50        # alert again if a fare already below target falls by at least this much more
DAY_DROP_PCT = 10            # alert on any one-day fall of this size, even above target


# ---------- small file helpers ----------
def load_dotenv(path: Path) -> None:
    """Read KEY=value lines from a local .env without overriding real environment variables."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            if v.strip():
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def read_json(path: Path, default):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")


# ---------- fetching ----------
def fetch_serpapi(route: dict, origin: str, currency: str, key: str) -> dict:
    params = {
        "engine": "google_flights",
        "departure_id": origin,
        "arrival_id": route["id"],
        "outbound_date": route["outbound"],
        "return_date": route["return"],
        "type": "1",              # round trip
        "travel_class": "1",      # economy
        "adults": "1",
        "currency": currency,
        "hl": "en",
        "gl": "au",
        "api_key": key,
    }
    url = SERPAPI_URL + "?" + urllib.parse.urlencode(params)
    with urllib.request.urlopen(url, timeout=90) as res:
        body = json.loads(res.read().decode("utf-8"))
    if "error" in body:
        raise RuntimeError(body["error"])
    return body


def fetch_mock(route: dict, rng: random.Random) -> dict:
    """Fixture response with prices scaled to the route's distance and some daily noise."""
    body = json.loads(FIXTURE.read_text())
    scale = (route.get("miles", 4860) / 4860) ** 0.55 * rng.uniform(0.92, 1.08)
    for group in ("best_flights", "other_flights"):
        for opt in body.get(group, []):
            opt["price"] = int(round(opt["price"] * scale / 5) * 5)
            for f in opt["flights"][-1:]:
                f["arrival_airport"]["id"] = route["id"]
    pi = body.get("price_insights", {})
    if pi:
        pi["lowest_price"] = min(o["price"] for g in ("best_flights", "other_flights") for o in body.get(g, []))
        pi["typical_price_range"] = [int(v * scale) for v in pi["typical_price_range"]]
        # shift the fixture's history so it ends today
        shift = int(datetime.now(timezone.utc).timestamp()) - pi["price_history"][-1][0] - 86400
        pi["price_history"] = [[ts + shift, int(p * scale * rng.uniform(.97, 1.03))] for ts, p in pi["price_history"]]
    return body


# ---------- parsing ----------
def airline_code(flight_number: str) -> str:
    # SerpApi gives flight numbers like "NH 962"
    return (flight_number or "").split(" ")[0].strip().upper()


OVERNIGHT_MIN_MINUTES = 6 * 60   # a layover that crosses midnight and lasts this long counts as a night stop


def is_overnight(layover: dict, arrived: str | None, departs: str | None) -> bool:
    """SerpApi's layover "overnight" flag is often missing (a real 23h Singapore stop had none),
    so also call it overnight when the layover crosses midnight and is long enough to sleep.
    Both times are local to the layover airport, e.g. "2027-02-12 18:40"."""
    if layover.get("overnight"):
        return True
    if not arrived or not departs:
        return False
    return arrived[:10] != departs[:10] and int(layover.get("duration", 0)) >= OVERNIGHT_MIN_MINUTES


def parse_layovers(opt: dict, flights: list) -> list:
    out = []
    for i, l in enumerate(opt.get("layovers") or []):
        before = flights[i] if i < len(flights) else {}
        after = flights[i + 1] if i + 1 < len(flights) else {}
        arr_ap, dep_ap = before.get("arrival_airport", {}), after.get("departure_airport", {})
        change = None
        if arr_ap.get("id") and dep_ap.get("id") and arr_ap["id"] != dep_ap["id"]:
            change = {"from": arr_ap["id"], "to": dep_ap["id"], "to_name": dep_ap.get("name", "")}
        out.append({
            "id": l.get("id", ""), "name": l.get("name", ""), "minutes": int(l.get("duration", 0)),
            "overnight": is_overnight(l, arr_ap.get("time"), dep_ap.get("time")),
            "airport_change": change,
        })
    return out


def parse_segments(flights: list) -> list:
    """One entry per flight. operated_by is set when another airline flies the plane (a codeshare)."""
    return [{
        "airline": f.get("airline", ""),
        "code": airline_code(f.get("flight_number", "")),
        "flight_number": f.get("flight_number", ""),
        "from": f.get("departure_airport", {}).get("id", ""),
        "to": f.get("arrival_airport", {}).get("id", ""),
        "minutes": int(f.get("duration", 0) or 0),
        "operated_by": f.get("plane_and_crew_by") or None,
    } for f in flights]


def parse_response(body: dict) -> dict:
    """Turn a SerpApi Google Flights response into the snapshot the site reads."""
    options, seen = [], set()
    for group in ("best_flights", "other_flights"):
        for opt in body.get(group, []) or []:
            flights = opt.get("flights") or []
            if not flights or opt.get("price") is None:
                continue
            numbers = [f.get("flight_number", "") for f in flights]
            sig = tuple(numbers)
            if sig in seen:
                continue
            seen.add(sig)
            options.append({
                "price": int(opt["price"]),
                "airline": flights[0].get("airline", ""),
                "airline_code": airline_code(numbers[0]),
                "airlines": sorted({f.get("airline", "") for f in flights}),
                "flight_numbers": numbers,
                "segments": parse_segments(flights),
                "layovers": parse_layovers(opt, flights),
                "total_minutes": int(opt.get("total_duration") or sum(f.get("duration", 0) for f in flights)),
                "departs": flights[0].get("departure_airport", {}).get("time"),
                "arrives": flights[-1].get("arrival_airport", {}).get("time"),
            })
    options.sort(key=lambda o: o["price"])
    options = options[:MAX_OPTIONS]

    pi = body.get("price_insights") or {}
    lowest = pi.get("lowest_price") or (options[0]["price"] if options else None)
    typical = pi.get("typical_price_range")
    return {
        "lowest": lowest,
        "price_level": (pi.get("price_level") or "").lower() or None,
        "typical_range": typical if isinstance(typical, list) and len(typical) == 2 else None,
        "price_history": pi.get("price_history") or [],
        "options": options,
    }


# ---------- history ----------
def update_history(path: Path, today: str, lowest: int, seed: list) -> list:
    """One point per day. Google's own price_history fills in days we have not recorded yet."""
    by_date = {p["date"]: p for p in read_json(path, [])}
    for ts, price in seed:
        d = datetime.fromtimestamp(int(ts), tz=timezone.utc).date().isoformat()
        by_date.setdefault(d, {"date": d, "lowest": int(price), "source": "google"})
    by_date[today] = {"date": today, "lowest": int(lowest), "source": "check"}
    history = sorted(by_date.values(), key=lambda p: p["date"])[-365:]
    write_json(path, history)
    return history


# ---------- alerts ----------
def decide_alert(route: dict, lowest: int, history: list, state: dict) -> str | None:
    """Return the alert message to send, or None. Updates state in place."""
    target = route.get("target")
    rid = route["id"]
    s = state.setdefault(rid, {"below": False, "last_alert_price": None})
    msg = None

    if target and lowest <= target:
        if not s["below"]:
            msg = f"{rid} is ${lowest:,} return, under your ${target:,} target."
        elif s["last_alert_price"] and lowest <= s["last_alert_price"] - FURTHER_DROP_AUD:
            msg = f"{rid} dropped again to ${lowest:,} (was ${s['last_alert_price']:,} at the last alert)."
        s["below"] = True
    else:
        s["below"] = False

    if msg is None and len(history) >= 2:
        prev = history[-2]["lowest"]
        if prev and lowest <= prev * (1 - DAY_DROP_PCT / 100):
            msg = f"{rid} fell {round((1 - lowest / prev) * 100)}% overnight to ${lowest:,}."

    if msg:
        s["last_alert_price"] = lowest
    return msg


def flights_link(origin: str, route: dict) -> str:
    q = f"Flights from {origin} to {route['id']} on {route['outbound']} through {route['return']}"
    return "https://www.google.com/travel/flights?" + urllib.parse.urlencode({"q": q, "curr": "AUD"})


def send_ntfy(title: str, message: str, click: str) -> None:
    topic = os.environ.get("NTFY_TOPIC")
    if not topic:
        print("  (NTFY_TOPIC not set, alert not sent)")
        return
    server = os.environ.get("NTFY_SERVER", "https://ntfy.sh").rstrip("/")
    req = urllib.request.Request(
        f"{server}/{topic}",
        data=message.encode("utf-8"),
        method="POST",
        headers={"Title": title, "Tags": "airplane", "Priority": "high", "Click": click},  # header values must be ASCII
    )
    with urllib.request.urlopen(req, timeout=30) as res:
        res.read()


# ---------- usage guard ----------
def can_search(usage: dict, month: str) -> bool:
    return usage.get(month, 0) < MONTHLY_LIMIT


# ---------- main ----------
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--mock", action="store_true", help="use the fixture instead of calling SerpApi")
    ap.add_argument("--only", help="check a single route id, e.g. HND")
    ap.add_argument("--no-alerts", action="store_true", help="do not send phone notifications")
    ap.add_argument("--test-alert", action="store_true", help="send one test notification and exit")
    ap.add_argument("--save-raw", metavar="DIR", help="also save each raw response to DIR/serpapi_real_<id>.json (api key removed)")
    args = ap.parse_args(argv)
    load_dotenv(ROOT / ".env")

    if args.test_alert:
        send_ntfy("Fare Window test", "Phone alerts are working.", "https://www.google.com/travel/flights")
        print("Test notification sent.")
        return 0

    key = os.environ.get("SERPAPI_KEY")
    if not args.mock and not key:
        print("SERPAPI_KEY is not set. Use --mock to try the pipeline without it.", file=sys.stderr)
        return 2

    watch = read_json(DATA / "watchlist.json", None)
    if not watch:
        print("site/data/watchlist.json is missing or invalid.", file=sys.stderr)
        return 2
    origin, currency = watch.get("origin", "SYD"), watch.get("currency", "AUD")

    latest = read_json(DATA / "latest.json", {"routes": {}})
    # A live run replaces anything a mock run left behind.
    if not args.mock and latest.get("source") == "mock":
        for f in (DATA / "history").glob("*.json"):
            f.unlink()
        latest = {"routes": {}}
        write_json(DATA / "alerts.json", {})

    alerts_state = read_json(DATA / "alerts.json", {})
    usage = read_json(DATA / "usage.json", {})
    today = date.today().isoformat()
    month = today[:7]
    rng = random.Random(today)
    checked = failed = 0

    for route in watch["routes"]:
        rid = route["id"]
        if args.only and rid != args.only.upper():
            continue
        if route["outbound"] < today:
            print(f"{rid}: departure date has passed, skipping")
            continue
        if not args.mock and not can_search(usage, month):
            print(f"{rid}: monthly search limit ({MONTHLY_LIMIT}) reached, skipping")
            continue
        try:
            body = fetch_mock(route, rng) if args.mock else fetch_serpapi(route, origin, currency, key)
            if args.save_raw:
                raw = json.loads(json.dumps(body))
                (raw.get("search_parameters") or {}).pop("api_key", None)
                raw.get("search_metadata", {}).pop("json_endpoint", None)  # may embed account details
                write_json(Path(args.save_raw) / f"serpapi_real_{rid.lower()}.json", raw)
            if not args.mock:
                usage[month] = usage.get(month, 0) + 1
            snap = parse_response(body)
            if snap["lowest"] is None:
                raise RuntimeError("no fares returned")
        except Exception as exc:  # keep going with the other routes
            failed += 1
            print(f"{rid}: FAILED {exc}", file=sys.stderr)
            prev = latest["routes"].get(rid, {})
            prev["error"] = str(exc)
            prev["failed_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
            latest["routes"][rid] = prev
            continue

        history = update_history(DATA / "history" / f"{rid}.json", today, snap["lowest"], snap.pop("price_history"))
        snap["checked_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        latest["routes"][rid] = snap
        checked += 1
        print(f"{rid}: lowest ${snap['lowest']:,} ({snap['price_level'] or 'no level'}), {len(snap['options'])} options")

        msg = decide_alert(route, snap["lowest"], history, alerts_state)
        if msg:
            print(f"  alert: {msg}")
            if not args.no_alerts:
                try:
                    send_ntfy(f"Fare drop: {origin} to {rid}", msg, flights_link(origin, route))
                except Exception as exc:
                    print(f"  alert failed: {exc}", file=sys.stderr)

    latest["source"] = "mock" if args.mock else "live"
    latest["updated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    write_json(DATA / "latest.json", latest)
    write_json(DATA / "alerts.json", alerts_state)
    if not args.mock:
        write_json(DATA / "usage.json", usage)

    print(f"Done: {checked} checked, {failed} failed. Searches this month: {usage.get(month, 0)}/{MONTHLY_LIMIT}")
    return 1 if failed and not checked else 0


if __name__ == "__main__":
    sys.exit(main())
