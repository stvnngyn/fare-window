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


REAL_HND = json.loads((cp.FIXTURE.parent / "serpapi_real_hnd.json").read_text())


class RealResponseTests(unittest.TestCase):
    """A real SYD-HND response from 29 Nov 2026 (12 Feb to 26 Feb 2027), checked against Google Flights."""

    def setUp(self):
        self.snap = cp.parse_response(REAL_HND)

    def test_no_api_key_in_fixture(self):
        self.assertNotIn("api_key", json.dumps(REAL_HND))

    def test_lowest_is_the_cheapest_return_fare(self):
        # Google Flights showed "From $1,138 round trip total" for the Scoot option.
        self.assertEqual(self.snap["lowest"], 1138)
        self.assertEqual(self.snap["options"][0]["price"], 1138)
        self.assertEqual(self.snap["price_level"], "typical")
        self.assertEqual(self.snap["typical_range"], [820, 1250])

    def test_keeps_cheapest_options_sorted_without_duplicates(self):
        prices = [o["price"] for o in self.snap["options"]]
        self.assertEqual(len(prices), cp.MAX_OPTIONS)
        self.assertEqual(prices, sorted(prices))
        self.assertEqual(len({tuple(o["flight_numbers"]) for o in self.snap["options"]}), len(prices))

    def test_price_history_is_daily(self):
        ph = REAL_HND["price_insights"]["price_history"]
        gaps = {b[0] - a[0] for a, b in zip(ph, ph[1:])}
        self.assertTrue(gaps <= {82800, 86400, 90000})  # one day, give or take a daylight-saving hour

    def test_airline_codes_for_low_cost_and_codeshare(self):
        codes = {o["flight_numbers"][0]: o["airline_code"] for o in self.snap["options"]}
        self.assertEqual(codes["TR 41"], "TR")   # Scoot, low-cost
        self.assertEqual(codes["NH 890"], "NH")  # ANA ticket, but flown by Air Japan (see plane_and_crew_by)

    def opt(self, first_flight):
        return next(o for o in self.snap["options"] if o["flight_numbers"][0] == first_flight)

    def test_overnight_worked_out_from_flight_times(self):
        # The Scoot option sits in Singapore for 22h 55m overnight, but SerpApi's layover has no "overnight" key.
        scoot = self.opt("TR 41")
        self.assertEqual(scoot["layovers"][0]["minutes"], 1375)
        self.assertTrue(scoot["layovers"][0]["overnight"])
        self.assertFalse(self.opt("KE 404")["layovers"][0]["overnight"])  # 2h 30m in Seoul, same day

    def test_airport_change(self):
        # China Eastern lands at Shanghai Pudong and leaves from Hongqiao.
        mu = self.opt("MU 736")["layovers"][0]
        self.assertEqual(mu["airport_change"], {"from": "PVG", "to": "SHA", "to_name": mu["airport_change"]["to_name"]})
        self.assertIsNone(self.opt("TR 41")["layovers"][0]["airport_change"])

    def test_codeshare_operator(self):
        nh = self.opt("NH 890")["segments"][0]
        self.assertEqual((nh["code"], nh["operated_by"]), ("NH", "Air Japan"))
        self.assertIsNone(self.opt("TR 41")["segments"][0]["operated_by"])


class OvernightTests(unittest.TestCase):
    def test_short_layover_across_midnight_is_not_a_night_stop(self):
        self.assertFalse(cp.is_overnight({"duration": 90}, "2027-02-12 23:30", "2027-02-13 01:00"))

    def test_long_layover_across_midnight(self):
        self.assertTrue(cp.is_overnight({"duration": 420}, "2027-02-12 23:00", "2027-02-13 06:00"))

    def test_long_daytime_layover(self):
        self.assertFalse(cp.is_overnight({"duration": 600}, "2027-02-12 08:00", "2027-02-12 18:00"))

    def test_serpapi_flag_wins(self):
        self.assertTrue(cp.is_overnight({"duration": 200, "overnight": True}, None, None))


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
