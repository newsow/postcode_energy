from collections import Counter, defaultdict
from random import Random
import unittest

from ds.national.analytics import VERSION, analyze, calibrate, collect_metrics, diagnostic, fit, unavailable
from ds.national.handoff import payload
from ds.national.heat import envelope_coefficient, monthly_heat, seasonal_heat_kwh, temperature_factor
from ds.national.hypotheses import detect
from ds.national.simulate import profile_for, simulate_office


class HeatTests(unittest.TestCase):
    def test_sp_attachment_k(self):
        components = [
            (3406, 3.16, 1), (503, 3.16, .913), (608, 3.34, 1), (336, 3.34, .913),
            (1783, 3.19, 1), (55, 3.19, .913), (447, 3.42, 1), (130, 3.42, .913),
            (1296, 5.55, .913), (339, 4.48, .913), (1550, 1.32, .519), (85, 4.86, 1),
            (1383, .56, 1), (430, .56, .913), (64, .83, .913),
        ]
        fragments = [{"name": str(index), "area_m2": area, "resistance_m2_c_w": resistance,
                      "temperature_factor": factor} for index, (area, resistance, factor) in enumerate(components)]
        profile = {"closed_envelope": True, "heated_volume_m3": 34229, "fragments": fragments}
        coefficient, contributions = envelope_coefficient(profile)
        self.assertAlmostEqual(coefficient, 0.187, places=3)
        self.assertAlmostEqual(sum(contributions.values()), 6387, delta=2)
        fragments[10]["resistance_m2_c_w"] = 1.88
        fragments[12]["resistance_m2_c_w"] = fragments[13]["resistance_m2_c_w"] = .65
        self.assertAlmostEqual(envelope_coefficient(profile)[0], .168, places=3)
        profile["closed_envelope"] = False
        with self.assertRaises(ValueError):
            envelope_coefficient(profile)

    def test_temperature_and_seasonal_conversion(self):
        self.assertAlmostEqual(temperature_factor(18, -3.1, 20, -3.1), .9134, places=4)
        self.assertEqual(seasonal_heat_kwh(.5, 100, 1000), 1200)
        profile = profile_for({"office_id": "test", "postal_code": "100001"}, Random(5))
        coefficient, _ = envelope_coefficient(profile)
        self.assertEqual(monthly_heat(profile, coefficient, [(25, 15)] * 31, 20), 0)
        self.assertGreater(monthly_heat(profile, coefficient, [(-10, 1)] * 31, 20),
                           monthly_heat(profile, coefficient, [(0, 1)] * 31, 20))


class HypothesisTests(unittest.TestCase):
    def setUp(self):
        self.row = {"observations": {key: {"evidence": {}} for key in ("heat", "water", "electricity")},
                    "features": {"days": 30, "heating_degree_days": 150, "cooling_degree_days": 0,
                                 "electric_heating": False, "cooling": True, "k_envelope": 0.4}}
        self.result = {"reason": None, "status": "above_expected_range", "expected": 10, "upper": 12,
                       "actual": 15, "unit": "м³", "usage_indicators": {"m3_per_workday": 0.75},
                       "scenario_wall_insulation_gcal": 8}
        self.prior = {"month": "2025-01-01", "status": "above_expected_range", "event": None}

    def codes(self, resource, **context):
        return [item["type"] for item in detect(self.row, resource, self.result, **context)]

    def test_quality_blocks_consumption_hypotheses(self):
        for reason in ("negative_delta", "meter_event", "missing_month_boundary", "non_office_meter"):
            self.result["reason"] = reason
            self.assertEqual(self.codes("heat", previous=self.prior), ["reading_review"])
        self.result["reason"] = "unknown_equipment_flags"
        self.assertEqual(self.codes("electricity"), [])

    def test_water_distinguishes_repeat_and_logged_work(self):
        self.assertEqual(self.codes("water"), ["water_usage_review"])
        self.assertEqual(self.codes("water", previous=self.prior), ["water_persistent_excess_review"])
        self.row["observations"]["water"]["evidence"]["maintenance_log_event"] = "cleaning_works"
        self.assertEqual(self.codes("water", previous=self.prior), ["water_usage_review"])
        self.assertEqual(self.codes("water", previous=self.prior | {"status": "within_expected_range"}),
                         ["usage_change_review"])

    def test_heat_operation_and_envelope_are_independent(self):
        profile = {"closed_envelope": True, "k_envelope": 0.4, "insulated_walls_k_envelope": 0.35,
                   "heated_volume_m3": 250, "envelope_contributions_w_c": {"external_walls": 40, "windows": 34, "doors": 26}}
        self.assertEqual(self.codes("heat", previous=self.prior, profile=profile),
                         ["heating_schedule_review", "envelope_fragment_review"])
        self.result["status"] = "within_expected_range"
        self.assertEqual(self.codes("heat", profile=profile), ["envelope_fragment_review"])
        self.row["features"]["k_envelope"] = 0.35
        evidence = detect(self.row, "heat", self.result, profile=profile)[0]["evidence"]
        self.assertIn("Окна", evidence[0])
        self.row["features"]["k_envelope"] = 0.25
        self.assertEqual(self.codes("heat", profile=profile), [])

    def test_electricity_seasonal_checks_require_overuse(self):
        self.assertEqual(self.codes("electricity"), ["electric_heating_review"])
        self.row["features"].update(electric_heating=True, heating_degree_days=0, cooling_degree_days=30)
        self.assertEqual(self.codes("electricity"), ["electric_cooling_review"])
        self.row["features"]["cooling_degree_days"] = 29
        self.assertEqual(self.codes("electricity"), ["electricity_usage_review"])
        self.result["status"] = "within_expected_range"
        self.assertEqual(self.codes("electricity"), [])


class SimulationTests(unittest.TestCase):
    def office(self, code):
        return {"office_id": f"pilot-{code}", "postal_code": code, "timezone": "Europe/Moscow",
                "timezone_source": "fixture", "region": "TEST", "weather_source": "unavailable",
                "latitude": 55.5, "longitude": 37.5}

    def months(self, code):
        return list(simulate_office(self.office(code), {}, 7)[2])

    def test_reading_boundaries_and_data_quality(self):
        for code, resource, quality in (
            ("420021", "heat", "missing_month_boundary"), ("692760", "heat", "meter_event"),
            ("633010", "heat", "meter_event"), ("354208", "heat", "not_applicable"),
        ):
            with self.subTest(code=code):
                months = self.months(code)
                self.assertEqual(len(months), 24)
                affected = [row["observations"][resource] for row, _, _, _ in months
                            if row["observations"][resource]["quality"] == quality]
                self.assertTrue(affected)
                self.assertTrue(all(item["actual"] is None for item in affected))
        july = next(row for row, _, _, _ in self.months("678380") if row["period_start"] == "2025-08-01")
        self.assertEqual(july["observations"]["water"]["actual"], 0)
        self.assertIsNone(unavailable(july["observations"]["water"]))
        fixed = self.months("354000")[0][0]
        self.assertEqual(fixed["observations"]["heat"]["payment_type"], "fixed")

    def test_fit_calibrate_and_detect_cases(self):
        pairs = [item[:2] for index in range(150) for item in self.months(f"{110000 + index:06}")]
        model = fit(row for row, _ in pairs)
        model["bounds"] = calibrate((row for row, _ in pairs), model)
        scores = defaultdict(Counter)
        for row, truth in pairs:
            collect_metrics(scores, row, truth, analyze(row, model), model)
        self.assertGreater(scores["new_offices", "water"]["compared"], 0)
        self.assertGreater(scores["later_months", "electricity"]["compared"], 0)
        heat = [analyze(row, model)["heat"] for row, _, _, _ in self.months("183038")]
        self.assertEqual(diagnostic("heat", {}, "above_expected_range", None)[0], "heat_usage_review")
        self.assertEqual(diagnostic("water", {}, "above_expected_range", None)[0], "water_usage_review")
        self.assertEqual(diagnostic("electricity", {}, "above_expected_range", None)[0], "electricity_usage_review")
        self.assertTrue(all(result["lower"] <= result["expected"] <= result["upper"] for result in heat
                            if result["expected"] is not None))
        self.assertEqual(set(model["coefficients"]["electricity"]), {
            "daily_intercept", "area_m2", "area_open_hours_per_day",
            "area_cdd_per_day_div20", "electric_heat_kwh_per_day_div100",
        })
        row = next(row for row, _ in pairs if not unavailable(row["observations"]["electricity"]))
        row["features"]["cooling"] = None
        result = analyze(row, model)["electricity"]
        self.assertIsNone(result["expected"])
        self.assertEqual(result["reason"], "unknown_equipment_flags")

    def test_generated_data_omit_retired_features(self):
        retired = {"standby_kw", "equipment_kw", "indoor_c", "closed_hours_increment",
                   "closed_hours_reference", "closed_hours_sample_duration_h"}
        for code in ("183038", "184635", "422540"):
            profile, _, months = simulate_office(self.office(code), {}, 7)
            self.assertTrue(retired.isdisjoint(profile))
            for row, _, _, _ in months:
                self.assertTrue(retired.isdisjoint(row["features"]))
                for observation in row["observations"].values():
                    self.assertTrue(retired.isdisjoint(observation["evidence"]))

    def test_handoff_preserves_backend_snapshot_and_fact(self):
        item = {"office_id": "pilot-183038", "period_start": "2025-02-01", "period_end_exclusive": "2025-03-01",
                "timezone": "Europe/Moscow", "model_version": VERSION}
        result = {"unit": "Gcal", "actual": 12.8, "expected": 10.5, "lower": 8, "upper": 12,
                  "status": "above_expected_range", "deviation_pct": 21.9,
                  "hypothesis": {"type": "heat_usage_review", "status": "pending", "action": "Проверить отопление",
                                 "evidence": {}}}
        exported = {"consumption": "12.800000", "input_version": "f" * 64}
        mapped = payload(item, "heat", result, exported, "2026-11-27T00:00:00+00:00")
        self.assertEqual(mapped["input_version"], exported["input_version"])
        self.assertEqual(mapped["deviation_consumption"], "2.300000")
        self.assertEqual(mapped["analysis_status"], "review_required")
        self.assertEqual(mapped["hypotheses"][0]["type"], "heat_usage_review")
        self.assertEqual(len(mapped["hypotheses"][0]["evidence"]), 1)
        rich = [{**mapped["hypotheses"][0], "type": "heating_schedule_review", "evidence": ["Два месяца подряд."]}]
        self.assertEqual(payload(item, "heat", result | {"hypotheses": rich},
                                 exported, "2026-11-27T00:00:00+00:00")["hypotheses"], rich)
        with self.assertRaises(ValueError):
            payload(item, "heat", result, {**exported, "consumption": "12.700000"}, "2026-11-27T00:00:00+00:00")


if __name__ == "__main__":
    unittest.main()
