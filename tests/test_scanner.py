import datetime as dt
import io
import json
import os
import sys
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "python"))

from prediction_market_quant import cli, scanner  # noqa: E402

NOW = dt.datetime(2026, 12, 24, 0, 0, tzinfo=dt.timezone.utc)


def market(question, bid, ask, end, **kw):
    m = {
        "question": question, "bestBid": bid, "bestAsk": ask, "endDate": end,
        "active": True, "closed": False, "acceptingOrders": True, "liquidity": "5000",
        "outcomes": '["Yes", "No"]', "slug": question.lower().replace(" ", "-"),
        "feesEnabled": True, "feeSchedule": {"rate": 0.01, "exponent": 1},
    }
    m.update(kw)
    return m


EVENTS = [
    {"title": "Binary", "slug": "binary", "negRisk": False, "markets": [
        market("Near certain yes", 0.965, 0.97, "2026-12-27T00:00:00Z"),
        market("Near certain no", 0.02, 0.025, "2026-12-26T00:00:00Z"),
        market("Coin flip", 0.49, 0.51, "2026-12-26T00:00:00Z"),
        market("Too far out", 0.965, 0.97, "2027-03-01T00:00:00Z"),
        market("Illiquid", 0.965, 0.97, "2026-12-26T00:00:00Z", liquidity="10"),
        market("Already ended", 0.965, 0.97, "2026-12-20T00:00:00Z"),
    ]},
    {"title": "Gap event", "slug": "gap", "negRisk": True, "markets": [
        market("A", 0.29, 0.30, "2026-12-30T00:00:00Z"),
        market("B", 0.29, 0.30, "2026-12-30T00:00:00Z"),
        market("C", 0.33, 0.35, "2026-12-30T00:00:00Z"),
    ]},
    {"title": "Placeholder event", "slug": "ph", "negRisk": True, "markets": [
        market("A", 0.29, 0.30, "2026-12-30T00:00:00Z"),
        market("B", 0.29, 0.30, "2026-12-30T00:00:00Z"),
        market("Person C", 0.0, 0.01, "2026-12-30T00:00:00Z", active=False),
    ]},
    {"title": "Fair event", "slug": "fair", "negRisk": True, "markets": [
        market("A", 0.39, 0.40, "2026-12-30T00:00:00Z"),
        market("B", 0.34, 0.35, "2026-12-30T00:00:00Z"),
        market("C", 0.26, 0.27, "2026-12-30T00:00:00Z"),
        market("Old loser", None, None, "2026-12-30T00:00:00Z", closed=True),
    ]},
]


class ScannerTest(unittest.TestCase):
    def test_certainty_filters(self):
        rows = scanner.certainty_candidates(EVENTS, now=NOW)
        names = sorted((r["question"], r["side"]) for r in rows)
        self.assertEqual(names, [("Near certain no", "No"), ("Near certain yes", "Yes")])

    def test_certainty_values(self):
        row = next(r for r in scanner.certainty_candidates(EVENTS, now=NOW) if r["side"] == "Yes")
        self.assertEqual(row["ask"], 0.97)
        self.assertAlmostEqual(row["days_to_end"], 3.0)
        # fee per share = 0.01 * 0.97 * 0.03
        eff = 0.97 + 0.01 * 0.97 * 0.03
        self.assertAlmostEqual(row["effective_price"], eff, places=5)
        self.assertAlmostEqual(row["simple_apr"], (1 - eff) / eff * 365 / 3)
        no_fee = next(r for r in scanner.certainty_candidates(EVENTS, now=NOW, use_fees=False) if r["side"] == "Yes")
        self.assertGreater(no_fee["simple_apr"], row["simple_apr"])

    def test_no_side_uses_complement_of_yes_bid(self):
        row = next(r for r in scanner.certainty_candidates(EVENTS, now=NOW) if r["side"] == "No")
        self.assertAlmostEqual(row["ask"], 0.98)

    def test_mispricing(self):
        rows = scanner.mispricing_candidates(EVENTS)
        titles = [r["event"] for r in rows]
        self.assertIn("Gap event", titles)
        self.assertIn("Fair event", titles)
        self.assertNotIn("Placeholder event", titles)
        gap = next(r for r in rows if r["event"] == "Gap event")
        self.assertAlmostEqual(gap["sum_yes_asks"], 0.95)
        self.assertTrue(gap["buy_all_yes_arbitrage"])
        fair = next(r for r in rows if r["event"] == "Fair event")
        self.assertEqual(fair["outcomes"], 3)  # closed market excluded
        self.assertFalse(fair["buy_all_yes_arbitrage"])
        self.assertEqual(rows[0]["event"], "Gap event")

    def test_fee_params(self):
        self.assertEqual(scanner.fee_params({"feesEnabled": False, "feeSchedule": {"rate": 0.05}}), {"fee_rate": 0.0, "exponent": 1.0})
        self.assertEqual(scanner.fee_params({"feeSchedule": None}), {"fee_rate": 0.0, "exponent": 1.0})
        self.assertEqual(scanner.fee_params({"feesEnabled": True, "feeSchedule": {"rate": 0.05, "exponent": 1}})["fee_rate"], 0.05)


class CliTest(unittest.TestCase):
    def run_cli(self, *args):
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = cli.main(list(args))
        return code, buf.getvalue()

    def test_kelly_json(self):
        code, out = self.run_cli("kelly", "--price", "0.5", "--prob", "0.6", "--bankroll", "1000", "--json")
        self.assertEqual(code, 0)
        self.assertAlmostEqual(json.loads(out)["stake"], 200)

    def test_other_commands(self):
        for args in (
            ["kelly-multi", "--prices", "0.40,0.35,0.30", "--probs", "0.5,0.3,0.2"],
            ["margin", "--prices", "0.5,0.3,0.25"],
            ["arb", "--yes-ask", "0.47", "--no-ask", "0.50"],
            ["dutch", "--yes-asks", "0.3,0.3,0.35"],
            ["certainty", "--price", "0.97", "--days", "3"],
            ["ev", "--price", "0.5", "--prob", "0.55"],
            ["score", "--predictions", "0.8,0.3", "--outcomes", "1,0"],
        ):
            code, out = self.run_cli(*args, "--json")
            self.assertEqual(code, 0, args)
            json.loads(out)

    def test_scan_json(self):
        with patch.object(scanner, "fetch_events", return_value=EVENTS):
            code, out = self.run_cli("scan", "--json")
            self.assertEqual(code, 0)
            self.assertTrue(out.endswith("\n"))
            data = json.loads(out)
            self.assertEqual(data["events_fetched"], len(EVENTS))
            self.assertIsInstance(data["certainty"], list)
            self.assertIsInstance(data["mispricing"], list)
            self.assertEqual(data["mispricing"][0]["event"], "Gap event")
            self.assertTrue(data["mispricing"][0]["buy_all_yes_arbitrage"])

            code, out = self.run_cli("scan", "--mode", "certainty", "--json")
            self.assertEqual(code, 0)
            self.assertTrue(out.endswith("\n"))
            cert = json.loads(out)
            self.assertEqual(cert["events_fetched"], len(EVENTS))
            self.assertIn("certainty", cert)
            self.assertNotIn("mispricing", cert)

            code, out = self.run_cli("scan", "--mode", "mispricing", "--json")
            self.assertEqual(code, 0)
            self.assertTrue(out.endswith("\n"))
            misp = json.loads(out)
            self.assertEqual(misp["events_fetched"], len(EVENTS))
            self.assertIn("mispricing", misp)
            self.assertNotIn("certainty", misp)

    def test_bad_input_exit_code(self):
        err = io.StringIO()
        old = sys.stderr
        sys.stderr = err
        try:
            code = cli.main(["kelly", "--price", "1.5", "--prob", "0.6"])
        finally:
            sys.stderr = old
        self.assertEqual(code, 2)
        self.assertIn("error", err.getvalue())


if __name__ == "__main__":
    unittest.main()
