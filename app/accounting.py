from bisect import bisect_right
from collections import defaultdict
from datetime import UTC, date, datetime, time
from decimal import Decimal, ROUND_HALF_UP, localcontext
from itertools import pairwise
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from app.auth import Snapshot, SnapshotUser
from app.records import get_row, office_row, readings_query
from app.schemas import Consumption, Id, Interval
from app.tables import contracts, meter_resets, meters, office_resources, readings, resources, tariffs

router = APIRouter(tags=["accounting"])


def utc(moment):
    return moment.astimezone(UTC)


def local_midnight(day, zone):
    return datetime.combine(day, time.min, zone).astimezone(UTC)


def measured_intervals(db, service_id):
    meter_rows = db.execute(select(meters).where(meters.c.office_resource_id == service_id).order_by(
        meters.c.id,
    )).mappings().all()
    resets = defaultdict(list)
    reset_query = select(meter_resets).join(meters).where(meters.c.office_resource_id == service_id).order_by(
        meter_resets.c.reset_at,
    )
    for reset in db.execute(reset_query).mappings():
        resets[reset["meter_id"]].append(utc(reset["reset_at"]))
    observations = defaultdict(list)
    observation_query = readings_query().where(
        meters.c.office_resource_id == service_id, ~readings.c.voided,
    ).order_by(readings.c.observed_at, readings.c.id)
    for row in db.execute(observation_query).mappings():
        if row["quality"] == "observed":
            observations[row["meter_id"]].append(row)

    return meter_rows, intervals_from_readings(meter_rows, observations, resets)


def intervals_from_readings(meter_rows, observations, resets):
    intervals = []
    for meter in meter_rows:
        meter_id = meter["id"]
        reset_times = resets.get(meter_id, ())
        for first, last in pairwise(observations.get(meter_id, ())):
            start, end = utc(first["observed_at"]), utc(last["observed_at"])
            reset_index = bisect_right(reset_times, start)
            reasons = []
            if reset_index < len(reset_times) and reset_times[reset_index] <= end:
                reasons.append("meter_reset")
            if last["value"] < first["value"]:
                reasons.append("reading_decreased")
            intervals.append(Interval(
                meter_id=meter_id, period_start=start, period_end_exclusive=end,
                consumption=None if reasons else last["value"] - first["value"],
                reading_revision_ids=[first["revision_id"], last["revision_id"]],
                reading_sources=[first["source"], last["source"]],
                measurement_scope=meter["measurement_scope"], heat_load_type=meter["heat_load_type"],
                include_in_total=meter["include_in_total"], contained_in_request=False,
                charge_rub=None, status_reasons=reasons,
            ))
    return intervals


def span(start, end, window_start, window_end):
    return max(start, window_start), min(end or window_end, window_end)


def covers(ranges, start, end):
    cursor = start
    for left, right in sorted(ranges):
        if left > cursor:
            return False
        cursor = max(cursor, right)
        if cursor >= end:
            return True
    return cursor >= end


def covered_by_meters(meter_rows, intervals, start, end):
    expected = []
    for meter in meter_rows:
        if not meter["include_in_total"]:
            continue
        left, right = span(utc(meter["active_from"]), meter["active_to"], start, end)
        if left >= right:
            continue
        expected.append((left, right))
        ranges = [
            (interval.period_start, interval.period_end_exclusive) for interval in intervals
            if interval.meter_id == meter["id"]
        ]
        if not covers(ranges, left, right):
            return False
    return covers(expected, start, end)


def bill_for_interval(interval, contract_periods, rates):
    if interval.consumption is None:
        return
    start, end = interval.period_start, interval.period_end_exclusive
    for contract, left, right in contract_periods:
        if left <= start and (right is None or end <= right):
            if contract["payment_type"] == "fixed":
                return
            for tariff, tariff_start, tariff_end in rates[contract["id"]]:
                if tariff_start <= start and (tariff_end is None or end <= tariff_end):
                    interval.charge_rub = interval.consumption * tariff["rate_rub_per_unit"]
                    return
            interval.status_reasons.append("tariff_unresolved")
            return
    interval.status_reasons.append("contract_unresolved")


def following_month(day):
    if day.month == 12:
        return date(day.year + 1, 1, 1)
    return date(day.year, day.month + 1, 1)


def fixed_charges(contract, start, end, zone):
    first = start.astimezone(zone).date()
    last = end.astimezone(zone).date()
    left = first.replace(day=1)
    amounts = []
    while left < last:
        right = following_month(left)
        if start <= local_midnight(left, zone) and local_midnight(right, zone) <= end:
            amounts.append(contract["monthly_amount_rub"])
        left = right
    return amounts, first.day == last.day == 1


def summarize_billing(meter_rows, intervals, contract_periods, start, end, zone, reasons):
    payment_types = set()
    covered_periods = []
    amounts = []
    complete = True
    for contract, left, right in contract_periods:
        left, right = span(left, right, start, end)
        if left >= right:
            continue
        covered_periods.append((left, right))
        payment_types.add(contract["payment_type"])
        if contract["payment_type"] == "fixed":
            charges, full_months = fixed_charges(contract, left, right, zone)
            amounts.extend(charges)
            if not full_months:
                reasons.add("incomplete_fixed_month")
                complete = False
        else:
            priced = [
                interval for interval in intervals
                if interval.charge_rub is not None and left <= interval.period_start
                and interval.period_end_exclusive <= right
            ]
            amounts.extend(interval.charge_rub for interval in priced)
            if not covered_by_meters(meter_rows, priced, left, right):
                reasons.add("incomplete_metered_charge")
                complete = False
    if not covers(covered_periods, start, end):
        reasons.add("missing_contract_coverage")
        complete = False
    payment_type = "mixed" if len(payment_types) > 1 else next(iter(payment_types), None)
    total = sum(amounts).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if amounts else None
    return total, complete, payment_type


def status(complete, known):
    if complete:
        return "complete"
    return "partial" if known is not None else "unavailable"


def reduction_amount(reduction, rate):
    return None if rate is None else (reduction * rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def payment_reduction(db, service_id, start, end, reduction):
    contract = db.execute(select(contracts.c.id, contracts.c.payment_type).where(
        contracts.c.office_resource_id == service_id, contracts.c.valid_from <= start,
        contracts.c.valid_to.is_(None) | (contracts.c.valid_to >= end),
    )).one_or_none()
    if contract is None:
        return None
    if contract.payment_type == "fixed":
        return Decimal("0.00")
    rate = db.scalar(select(tariffs.c.rate_rub_per_unit).where(
        tariffs.c.contract_id == contract.id, tariffs.c.valid_from <= start,
        tariffs.c.valid_to.is_(None) | (tariffs.c.valid_to >= end),
    ))
    return reduction_amount(reduction, rate)


def billing_periods(rows, zone):
    return [(row, local_midnight(row["valid_from"], zone),
             local_midnight(row["valid_to"], zone) if row["valid_to"] else None) for row in rows]


def tariff_periods(rows, zone):
    rates = defaultdict(list)
    for row, left, right in billing_periods(rows, zone):
        rates[row["contract_id"]].append((row, left, right))
    return rates


@router.get("/offices/{office_id}/consumption")
def report(office_id: Id, resource: Id, start: date, end: date, db: Snapshot,
           user: SnapshotUser) -> Consumption:
    if end <= start or start.year < 2 or end.year > 9998:
        raise HTTPException(422, "Expected a valid period with end after start")
    office = office_row(db, user, office_id)
    resource_row = get_row(db, select(resources).where(resources.c.id == resource))
    zone = ZoneInfo(office["timezone"])
    start_utc, end_utc = local_midnight(start, zone), local_midnight(end, zone)
    if end_utc <= start_utc:
        raise HTTPException(422, "Period is empty in the office timezone")
    result = dict(
        office_id=office_id, resource=resource, unit=resource_row["unit"], timezone=office["timezone"],
        period_start=start, period_end_exclusive=end, consumption=None, charge_rub=None,
        known_consumption=None, known_charge_rub=None, payment_type=None,
        data_status="not_applicable", billing_status="not_applicable", status_reasons=["resource_absent"],
        intervals=[],
    )
    service_id = db.scalar(select(office_resources.c.id).where(
        office_resources.c.office_id == office_id, office_resources.c.resource_id == resource,
    ))
    if service_id is None:
        return Consumption(**result)

    meter_rows, all_intervals = measured_intervals(db, service_id)
    contract_periods = billing_periods(db.execute(select(contracts).where(
        contracts.c.office_resource_id == service_id,
    )).mappings(), zone)
    tariff_rows = db.execute(select(tariffs).join(contracts).where(
        contracts.c.office_resource_id == service_id,
    )).mappings()
    rates = tariff_periods(tariff_rows, zone)

    intervals = []
    reasons = set()
    with localcontext() as decimal_context:
        decimal_context.prec = 50
        for interval in all_intervals:
            if interval.period_start >= end_utc or interval.period_end_exclusive <= start_utc:
                continue
            interval.contained_in_request = start_utc <= interval.period_start and interval.period_end_exclusive <= end_utc
            if not interval.contained_in_request:
                interval.status_reasons.append("crosses_period_boundary")
            if interval.include_in_total:
                bill_for_interval(interval, contract_periods, rates)
                reasons.update(interval.status_reasons)
            intervals.append(interval)
        included = [interval for interval in intervals if interval.include_in_total and interval.contained_in_request]
        measured = [interval for interval in included if interval.consumption is not None]
        consumption = sum(interval.consumption for interval in measured) if measured else None
        complete = covered_by_meters(meter_rows, measured, start_utc, end_utc)
        if not complete:
            reasons.add("incomplete_consumption_coverage")
        charge, billing_complete, payment_type = summarize_billing(
            meter_rows, included, contract_periods, start_utc, end_utc, zone, reasons,
        )
        for interval in intervals:
            if interval.charge_rub is not None:
                interval.charge_rub = interval.charge_rub.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    result.update(
        consumption=consumption if complete else None, known_consumption=consumption,
        charge_rub=charge if billing_complete else None, known_charge_rub=charge,
        data_status=status(complete, consumption), billing_status=status(billing_complete, charge),
        payment_type=payment_type, status_reasons=sorted(reasons),
        intervals=sorted(intervals, key=lambda interval: (interval.period_start, interval.meter_id)),
    )
    return Consumption(**result)
