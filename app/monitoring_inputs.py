from collections import defaultdict
from decimal import Decimal, localcontext
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import String, TIMESTAMP, any_, bindparam, column, select, true, tuple_, values
from sqlalchemy.dialects.postgresql import ARRAY

from app.accounting import (
    bill_for_interval, billing_periods, intervals_from_readings, summarize_billing, tariff_periods,
)
from app.analytics_input import fingerprint, interval_input
from app.analytics_snapshot import SNAPSHOT_METER_FIELDS, period_bounds, snapshot_version
from app.records import reading_revision_query
from app.tables import analytics_results, contracts, meter_resets, meters, readings, tariffs


def meter_data(db, scope, bounds, snapshot_services):
    zone_bounds = values(column("zone", String), column("left_at", TIMESTAMP(timezone=True)),
                         column("right_at", TIMESTAMP(timezone=True)), name="bounds").data(
        [(zone, left, right) for zone, (left, right) in bounds.items()],
    )
    windows = select(
        *(meters.c[field] for field in SNAPSHOT_METER_FIELDS), meters.c.office_resource_id,
        zone_bounds.c.left_at, zone_bounds.c.right_at,
    ).join(scope, scope.c.service_id == meters.c.office_resource_id).join(
        zone_bounds, zone_bounds.c.zone == scope.c.timezone,
    ).where(
        meters.c.active_from < zone_bounds.c.right_at,
        meters.c.active_to.is_(None) | (meters.c.active_to > zone_bounds.c.left_at),
    ).cte("meter_windows")
    meter_rows, revisions, resets, observations = (defaultdict(list) for _ in range(4))
    snapshot_windows = []
    for meter in db.execute(select(windows).order_by(windows.c.id)).mappings():
        meter_rows[meter["office_resource_id"]].append(meter)
        if meter["office_resource_id"] in snapshot_services:
            snapshot_windows.append(meter)

    window_readings = select(readings.c.id, readings.c.meter_id).where(
        readings.c.meter_id == windows.c.id, ~readings.c.voided,
        readings.c.observed_at >= windows.c.left_at, readings.c.observed_at <= windows.c.right_at,
    ).offset(0).correlate(windows).lateral()
    # Filter the base readings before finding their latest revisions. Joining the
    # windows after the lateral lookup performs millions of unnecessary lookups.
    selected = select(window_readings).select_from(windows.join(window_readings, true())).cte(
        "selected_readings",
    ).prefix_with("MATERIALIZED")
    query = reading_revision_query(selected)
    fields = query.selected_columns
    observed = query.with_only_columns(fields.id, fields.meter_id, fields.revision_id, fields.observed_at,
                                       fields.quality, fields.value, fields.source).order_by(
        fields.meter_id, fields.observed_at, fields.id,
    )
    for row in db.execute(observed).mappings():
        revisions[row["meter_id"]].append(row)
        if row["quality"] == "observed":
            observations[row["meter_id"]].append(row)

    # A snapshot also covers intervals that cross either edge. Only fetch the
    # nearest observed reading when an edge is absent from the in-period rows.
    query = reading_revision_query(readings)
    fields = query.selected_columns
    source = query.with_only_columns(fields.id, fields.meter_id, fields.revision_id, fields.observed_at,
                                     fields.quality, fields.value, fields.source).where(~readings.c.voided)
    for before, edge in ((True, "left_at"), (False, "right_at")):
        missing = []
        for meter in snapshot_windows:
            seen = observations[meter["id"]]
            if not seen or seen[0 if before else -1]["observed_at"] != meter[edge]:
                missing.append(meter["id"])
        if not missing:
            continue
        moment = readings.c.observed_at
        boundary = windows.c[edge]
        closest = source.where(
            readings.c.meter_id == windows.c.id, fields.quality == "observed",
            moment < boundary if before else moment > boundary,
        ).order_by(moment.desc() if before else moment, readings.c.id).limit(1).correlate(windows).lateral()
        query = select(closest).select_from(windows.join(closest, true())).where(
            windows.c.id == any_(bindparam("boundary_meter_ids", missing, type_=ARRAY(String))),
        )
        for row in db.execute(query).mappings():
            observations[row["meter_id"]].append(row)
        for meter_id in missing:
            observations[meter_id].sort(key=lambda row: (row["observed_at"], row["id"]))

    reset_rows = select(meter_resets.c.id, meter_resets.c.meter_id, meter_resets.c.reset_at).join(
        windows, windows.c.id == meter_resets.c.meter_id,
    ).order_by(meter_resets.c.reset_at)
    for row in db.execute(reset_rows).mappings():
        resets[row["meter_id"]].append(row)
    return meter_rows, revisions, observations, resets


def grouped_rows(db, query, key):
    grouped = defaultdict(list)
    for row in db.execute(query).mappings():
        grouped[row[key]].append(row)
    return grouped


def monitoring_inputs(db, scope, periods):
    results = analytics_results
    payload = results.c.payload
    result_rows = defaultdict(list)
    snapshot_services = set()
    result_query = select(
        results.c.office_resource_id, results.c.backend_snapshot, results.c.input_version,
        results.c.period_start, results.c.period_end_exclusive,
        *(payload[field].astext.label(field) for field in (
            "analysis_status", "data_status", "actual_consumption", "expected_consumption", "expected_consumption_lower",
        )),
        payload["peer_comparison"]["status"].astext.label("peer_status"),
    ).join(scope, scope.c.service_id == results.c.office_resource_id).where(
        tuple_(results.c.period_start, results.c.period_end_exclusive).in_(periods),
    ).order_by(results.c.calculated_at.desc(), results.c.id)
    for row in db.execute(result_query).mappings():
        result_rows[(row["office_resource_id"], row["period_start"], row["period_end_exclusive"])].append(row)
        if row["backend_snapshot"] is not None:
            snapshot_services.add(row["office_resource_id"])
    earliest, latest = min(start for start, _ in periods), max(end for _, end in periods)
    matching_contracts = select(contracts).join(scope, scope.c.service_id == contracts.c.office_resource_id).where(
        contracts.c.valid_from < latest, contracts.c.valid_to.is_(None) | (contracts.c.valid_to > earliest),
    ).cte("period_contracts")
    contract_rows = grouped_rows(db, select(matching_contracts), "office_resource_id")
    tariff_rows = grouped_rows(db, select(tariffs, matching_contracts.c.office_resource_id).join(
        matching_contracts, matching_contracts.c.id == tariffs.c.contract_id,
    ).where(tariffs.c.valid_from < latest, tariffs.c.valid_to.is_(None) | (tariffs.c.valid_to > earliest)), "office_resource_id")
    offices = db.execute(select(scope)).mappings().all()
    timezones = {office["timezone"] for office in offices if office["service_id"] is not None}
    bounds = {zone: period_bounds(earliest, latest, zone) for zone in timezones}
    period_windows = {(zone, start, end): period_bounds(start, end, zone)
                      for zone in timezones for start, end in periods}
    if bounds:
        meter_rows, revisions, observations, resets = meter_data(db, scope, bounds, snapshot_services)
    for office in offices:
        service_id = office["service_id"]
        if service_id is None:
            for start, end in periods:
                yield office, None, None, None, False, start, end
            continue
        all_meters = meter_rows[service_id]
        reset_times = {meter["id"]: [row["reset_at"] for row in resets[meter["id"]]] for meter in all_meters}
        intervals = intervals_from_readings(all_meters, observations, reset_times)
        zone = ZoneInfo(office["timezone"])
        service_contracts = billing_periods(contract_rows[service_id], zone)
        rates = tariff_periods(tariff_rows[service_id], zone)
        for start, end in periods:
            left, right = period_windows[office["timezone"], start, end]
            active = [meter for meter in all_meters if meter["active_from"] < right
                      and (meter["active_to"] is None or meter["active_to"] > left)]
            selected = current_result(office, start, end, left, right, active, intervals,
                                      revisions, resets, result_rows.get((service_id, start, end), ()))
            period_contracts = [(row, opening, closing) for row, opening, closing in service_contracts
                                if opening < right and (closing is None or closing > left)]
            if not period_contracts:
                yield office, selected, None, None, False, start, end
                continue
            if left >= right:
                raise HTTPException(422, "Period is empty in the office timezone")
            included = [row.model_copy(deep=True) for row in intervals if row.include_in_total and
                        left <= row.period_start and row.period_end_exclusive <= right]
            with localcontext() as decimal_context:
                decimal_context.prec = 50
                for interval in included:
                    bill_for_interval(interval, period_contracts, rates)
                charges, complete, _ = summarize_billing(active, included, period_contracts, left, right, zone, set())
            savings_rate = None
            for contract, opening, closing in period_contracts:
                if opening <= left and (closing is None or closing >= right):
                    if contract["payment_type"] == "fixed":
                        savings_rate = Decimal(0)
                    else:
                        savings_rate = next((row["rate_rub_per_unit"] for row, first, last in rates[contract["id"]]
                                             if first <= left and (last is None or last >= right)), None)
            yield office, selected, savings_rate, charges, complete, start, end


def current_result(office, start, end, left, right, active, intervals, revisions, resets, candidates):
    if not candidates:
        return None
    office_versions = set()
    if any(row["backend_snapshot"] is None for row in candidates):
        office_versions = {fingerprint(interval_input(office, interval)) for interval in intervals
                           if interval.consumption is not None and interval.measurement_scope == "office"
                           and interval.period_start == left and interval.period_end_exclusive == right}
    snapshot = None
    if any(row["backend_snapshot"] is not None for row in candidates):
        measured = sorted((row for meter in active for row in revisions[meter["id"]]
                           if left <= row["observed_at"] <= right), key=lambda row: row["id"])
        reset_ids = sorted(row["id"] for meter in active for row in resets[meter["id"]] if left <= row["reset_at"] <= right)
        snapshot = snapshot_version(
            office["service_id"], office, start, end, left, right,
            [{key: meter[key] for key in SNAPSHOT_METER_FIELDS} for meter in active],
            [row["revision_id"] for row in measured], reset_ids, intervals,
        )
    return next((row for row in candidates if (
        row["backend_snapshot"] == snapshot if row["backend_snapshot"] is not None
        else row["input_version"] in office_versions
    )), None)
