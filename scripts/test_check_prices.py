"""Tests for check_prices.py. Run: python3 -m unittest discover scripts"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_prices as cp  # noqa: E402

FIXTURE = json.loads(cp.FIXTURE.read_text())
ROUTE = {"id": "HND", "outbound": "2027-02-12", "return": "2027-02-26", "target": 1200, "miles": 4860}


class ParseTests(unittest.TestCase):
    def test_parses_options_sorted_by_price(self):
        snap = cp.parse_response(FIXTURE)
        prices = [o["price"] for o in snap["options"]]
        self.assertEqual(prices, sorted(prices))
        self.assertEqual(snap["lowest"], 1190)
        self.assertEqual(snap["typical_range"], [1080, 1300])
        self.assertEqual(snap["price_level"], "typical")

    def test_option_fields(self):
        scoot = cp.parse_response(FIXTURE)["options"][0]
        self.assertEqual(scoot["airline_code"], "TR")
        self.assertEqual(scoot["flight_numbers"], ["TR 13", "TR 808"])
        self.assertEqual(scoot["layovers"][0]["id"], "SIN")
        self.assertEqual(scoot["layovers"][0]["minutes"], 390)

    def test_missing_price_insights_falls_back_to_cheapest_option(self):
        body = {k: v for k, v in FIXTURE.items() if k != "price_insights"}
        self.assertEqual(cp.parse_response(body)["lowest"], 1190)

    def test_empty_response(self):
        self.assertIsNone(cp.parse_response({})["lowest"])


class HistoryTests(unittest.TestCase):
    def test_one_point_per_day_and_seed_does_not_overwrite(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "HND.json"
            cp.update_history(p, "2026-11-25", 1200, [])
            h = cp.update_history(p, "2026-11-25", 1150, [[1764028800, 999]])  # seed for 2025-11-25
            dates = [x["date"] for x in h]
            self.assertEqual(len(dates), len(set(dates)))
            self.assertEqual(h[-1], {"date": "2026-11-25", "lowest": 1150, "source": "check"})


class AlertTests(unittest.TestCase):
    def hist(self, *prices):
        return [{"date": f"2026-11-{i+1:02d}", "lowest": p} for i, p in enumerate(prices)]

    def test_alerts_once_when_crossing_target(self):
        state = {}
        self.assertIsNotNone(cp.decide_alert(ROUTE, 1190, self.hist(1250, 1190), state))
        self.assertIsNone(cp.decide_alert(ROUTE, 1185, self.hist(1190, 1185), state))

    def test_alerts_again_on_further_drop(self):
        state = {}
        cp.decide_alert(ROUTE, 1190, self.hist(1250, 1190), state)
        self.assertIsNotNone(cp.decide_alert(ROUTE, 1130, self.hist(1190, 1130), state))

    def test_resets_after_going_back_above_target(self):
        state = {}
        cp.decide_alert(ROUTE, 1190, self.hist(1250, 1190), state)
        cp.decide_alert(ROUTE, 1260, self.hist(1190, 1260), state)
        self.assertIsNotNone(cp.decide_alert(ROUTE, 1195, self.hist(1260, 1195), state))

    def test_big_overnight_drop_above_target(self):
        state = {}
        self.assertIn("overnight", cp.decide_alert(ROUTE, 1300, self.hist(1500, 1300), state))

    def test_no_alert_for_small_move_above_target(self):
        self.assertIsNone(cp.decide_alert(ROUTE, 1290, self.hist(1300, 1290), {}))


if __name__ == "__main__":
    unittest.main()
