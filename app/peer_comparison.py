from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, model_validator

from app.schemas import Input

DecimalText = Annotated[str, StringConstraints(pattern=r"^[+-]?[0-9]+(?:\.[0-9]+)?$")]
MonthCount = Annotated[int, Field(strict=True, ge=0, le=3)]
AvailablePeerStatus = Literal["within_peer_limit", "above_peers", "persistently_above_peers"]


class LegacyElectricityPeers(Input):
    unit: Annotated[str, StringConstraints(min_length=1, max_length=80)]
    median_expected_consumption: DecimalText
    peer_count: Annotated[int, Field(strict=True, ge=0)]
    deviation_pct: DecimalText
    status: AvailablePeerStatus


class ElectricityPeerComparison(LegacyElectricityPeers):
    median_expected_consumption: DecimalText | None
    deviation_pct: DecimalText | None
    upper_deviation_threshold_pct: DecimalText | None
    above_threshold_months_last_3: MonthCount
    comparable_months_last_3: MonthCount
    status: AvailablePeerStatus | Literal["unavailable"]
    reason_code: Literal["insufficient_peers", "nonpositive_peer_reference"] | None

    @model_validator(mode="after")
    def validate_comparison(self):
        hits = self.above_threshold_months_last_3
        comparable = self.comparable_months_last_3
        if hits > comparable:
            raise ValueError("Exceedance months cannot outnumber comparable months")

        median = Decimal(self.median_expected_consumption) if self.median_expected_consumption is not None else None
        if self.status == "unavailable":
            if self.reason_code is None:
                raise ValueError("An unavailable peer comparison requires a reason_code")
            if self.deviation_pct is not None or self.upper_deviation_threshold_pct is not None:
                raise ValueError("Peer deviation and threshold must be null for an unavailable comparison")
            if self.reason_code == "insufficient_peers" and median is not None:
                raise ValueError("Peer reference must be null for insufficient_peers")
            if self.reason_code == "nonpositive_peer_reference" and median != 0:
                raise ValueError("Peer reference must be zero for nonpositive_peer_reference")
            if comparable == 3:
                raise ValueError("An unavailable current month cannot count as comparable")
            return self

        if (
            self.reason_code is not None or median is None or median <= 0 or self.peer_count == 0
            or self.deviation_pct is None or self.upper_deviation_threshold_pct is None
        ):
            raise ValueError("An available peer comparison requires peers, a positive reference, deviation and threshold")
        if self.status == "persistently_above_peers" and hits < 2:
            raise ValueError("Persistent peer exceedance requires at least two exceedance months")
        if self.status == "above_peers" and hits != 1:
            raise ValueError("above_peers requires one exceedance month")
        if self.status == "within_peer_limit" and hits == comparable:
            raise ValueError("within_peer_limit requires a comparable month without exceedance")
        return self

    def check_current_month_status(self):
        if self.status == "unavailable":
            return
        month_within_limit = Decimal(self.deviation_pct) <= Decimal(self.upper_deviation_threshold_pct)
        if month_within_limit != (self.status == "within_peer_limit"):
            raise ValueError("Peer status does not match the current month deviation and threshold")
