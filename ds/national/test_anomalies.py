import unittest

from ds.national.anomaly_evaluation import pr_curve
from ds.national.consumption_history import ConsumptionHistory
from ds.national.intervals import calibrate_samples, experiment_split, interval, season
from ds.national.operations import operational_result


POLICY = {"absolute": .05, "relative": .1, "off_season_absolute": .1,
          "action_factor": 2, "repeat_months": 2, "action_cost_rub": 500}


class AnomalyTests(unittest.TestCase):
    def evaluate(self, actual, expected=0, upper=0, lower=0, weather="off", streak=0, **observation):
        measured = {"actual": actual, "payment_type": "metered", **observation}
        return operational_result("heat", measured, expected, lower, upper, weather, POLICY, streak)

    def test_zero_prediction_and_off_season(self):
        self.assertEqual(self.evaluate(0)["operational_status"], "NORMAL")
        small = self.evaluate(.07)
        self.assertTrue(small["statistical_anomaly"])
        self.assertEqual(small["operational_status"], "MINOR_DEVIATION")
        self.assertIsNone(small["diagnostic_category"])
        strong = self.evaluate(.25)
        self.assertEqual(strong["operational_status"], "ACTION_REQUIRED")
        self.assertEqual(strong["diagnostic_category"], "off_season_heat_usage")
        self.assertIsNone(self.evaluate(.25, weather="unknown")["diagnostic_category"])
        self.assertEqual(self.evaluate(.25, meter_resolution=.5)["operational_status"], "MINOR_DEVIATION")

    def test_streak_and_equal_upper_bound(self):
        self.assertEqual(self.evaluate(.15)["operational_status"], "MONITORING")
        second = self.evaluate(.15, streak=1)
        self.assertEqual(second["operational_status"], "ACTION_REQUIRED")
        self.assertEqual(second["consecutive_excess_months"], 2)
        normal = self.evaluate(.12, upper=.12, streak=1)
        self.assertEqual(normal["operational_status"], "NORMAL")
        self.assertEqual(normal["consecutive_excess_months"], 0)
        self.assertEqual(self.evaluate(0, expected=1, upper=2, lower=.5)["operational_status"], "DATA_QUALITY_ISSUE")

    def test_verified_tariff_and_fixed_payment(self):
        metered = self.evaluate(.15, verified_tariff_rub_per_unit=4000)
        self.assertEqual(metered["estimated_excess_cost_rub"], 600)
        self.assertEqual(metered["operational_status"], "ACTION_REQUIRED")
        fixed = self.evaluate(.15, payment_type="fixed", verified_tariff_rub_per_unit=4000)
        self.assertEqual(fixed["estimated_excess_cost_rub"], 0)
        self.assertEqual(fixed["operational_status"], "MONITORING")
        self.assertIsNone(self.evaluate(.15)["estimated_excess_cost_rub"])

    def test_weather_and_calibration_fallback(self):
        settings = {"min_group_count": 3, "scale_bins": {"heat": [1]},
                    "off_season_hdd_per_day": .25, "heating_hdd_per_day": 5}
        self.assertEqual(season({"days": 30, "heating_degree_days": 1}, settings), "off")
        self.assertEqual(season({"days": 30, "heating_degree_days": 30}, settings), "transition")
        self.assertEqual(season({"days": 30, "heating_degree_days": 350}, settings), "heating")
        sample = [("heat", 0, 0, "off"), *[("heat", 2, value, "heating") for value in (1, 2, 3, 4)]]
        bands = calibrate_samples(sample, "conditional", [.25], settings)[.25]["heat"]
        self.assertNotIn("off", bands)
        self.assertEqual(interval("heat", 0, "off", "conditional", bands, settings)[0], 0)
        conformal = calibrate_samples(sample, "split_conformal", [.25], settings)[.25]["heat"]
        self.assertEqual(conformal["all"]["upper"], 1)

    def test_splits_and_ties_in_pr(self):
        part = [experiment_split({"office_id": "office", "period_start": date}) for date in
                ("2024-01-01", "2025-03-01", "2025-07-01")]
        self.assertTrue(part == ["new_offices"] * 3 or (
            part[0] == "training" and part[1] in {"calibration", "validation"} and part[2] == "later_months"
        ))
        self.assertEqual(pr_curve({(1, 2): 1, (0, 2): 1})["average_precision"], .5)
        self.assertIsNone(pr_curve({(1, 2): 0})["average_precision"])

    def test_history_uses_only_earlier_valid_months(self):
        history = ConsumptionHistory({"months": 12, "min_months": 2, "shrinkage_months": 2,
                                      "min_factor": .5, "max_factor": 1.5})
        self.assertEqual(history.forecast("water", "2025-01-01", 10, 15, "heating"), 10)
        self.assertEqual(history.forecast("water", "2025-02-01", 10, 15, "heating"), 10)
        self.assertEqual(history.forecast("water", "2025-03-01", 10, 30, "heating"), 12.5)
        self.assertEqual(history.forecast("heat", "2025-04-01", 0, 1, "off"), 0)
        with self.assertRaises(ValueError):
            history.forecast("water", "2025-02-01", 10, 15, "heating")
        self.assertEqual(history.forecast("water", "2026-04-01", 10, 15, "heating"), 10)


if __name__ == "__main__":
    unittest.main()
