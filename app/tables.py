from sqlalchemy import (
    BigInteger, Boolean, CheckConstraint, Column, Date, DateTime, ForeignKey, Index, Integer,
    MetaData, Numeric, String, Table, Text, UniqueConstraint, text,
)
from sqlalchemy.dialects.postgresql import ExcludeConstraint, JSONB

metadata = MetaData()
timestamp = DateTime(timezone=True)
number = Numeric(20, 6)
money = Numeric(20, 6)


def identifier():
    return Column("id", String(64), primary_key=True)


def ref(name, target, *, nullable=False):
    return Column(name, String(64), ForeignKey(f"{target}.id"), nullable=nullable)


def named_table(name):
    return Table(name, metadata, identifier(), Column("name", String(200), nullable=False))


regions = named_table("regions")
office_types = named_table("office_types")
resources = Table(
    "resources", metadata, identifier(), Column("name", String(200), nullable=False),
    Column("unit", String(32), nullable=False),
)
offices = Table(
    "offices", metadata, identifier(), ref("region_id", "regions"), ref("office_type_id", "office_types"),
    Column("name", String(200), nullable=False), Column("address", String(500), nullable=False),
    Column("postal_code", String(32), unique=True), Column("timezone", String(80), nullable=False),
    Column("latitude", Numeric(9, 6)), Column("longitude", Numeric(9, 6)),
    Column("area_m2", number), Column("floors", Integer), Column("work_schedule", Text),
    Column("heated_area_m2", number), Column("heated_area_source", String(20)),
    Column("placement_type", String(80)), Column("weather_series_id", String(120)),
    Column("archived", Boolean, nullable=False, server_default=text("false")),
)
office_fields = Table(
    "office_fields", metadata, identifier(), Column("name", String(200), nullable=False, unique=True),
    Column("kind", String(24), nullable=False),
)
office_field_values = Table(
    "office_field_values", metadata,
    Column("office_id", String(64), ForeignKey("offices.id"), primary_key=True),
    Column("values", JSONB, nullable=False),
)
Index("ix_offices_region_type", offices.c.region_id, offices.c.office_type_id)
monitoring_revisions = Table(
    "monitoring_revisions", metadata, Column("office_id", String(64), primary_key=True),
    Column("revision", BigInteger, nullable=False),
)
monitoring_cache = Table(
    "monitoring_cache", metadata, Column("resource", String(64), primary_key=True),
    Column("period_start", Date, primary_key=True), Column("period_end", Date, primary_key=True),
    Column("office_id", String(64), ForeignKey("offices.id", ondelete="CASCADE"), primary_key=True),
    Column("revision", BigInteger, nullable=False), Column("analysis_status", String(80)),
    Column("peer_status", String(80)), Column("charge", Numeric), Column("billed", Boolean, nullable=False),
    Column("potential", Numeric), Column("positive_deviation", Numeric),
)
network_monitoring_cache = Table(
    "network_monitoring_cache", metadata, Column("resource", String(64), primary_key=True),
    Column("period_start", Date, primary_key=True), Column("period_end", Date, primary_key=True),
    Column("revision", Numeric, nullable=False), Column("payload", JSONB, nullable=False),
)
users = Table(
    "users", metadata, identifier(), Column("login", String(80), nullable=False, unique=True),
    Column("full_name", String(200)), Column("job_title", String(200)),
    Column("email", String(254)), Column("phone", String(32)),
    Column("password_hash", Text, nullable=False), Column("role", String(24), nullable=False),
    ref("office_id", "offices", nullable=True), ref("region_id", "regions", nullable=True),
    CheckConstraint(
        "(role IN ('admin', 'network_manager') AND office_id IS NULL AND region_id IS NULL) OR "
        "(role IN ('regional_manager', 'engineer') AND office_id IS NULL AND region_id IS NOT NULL) OR "
        "(role IN ('operator', 'office_manager', 'engineer') AND office_id IS NOT NULL AND region_id IS NULL)",
        name="user_role_scope",
    ),
)
sessions = Table(
    "sessions", metadata, Column("token_hash", String(64), primary_key=True),
    ref("user_id", "users"), Column("expires_at", timestamp, nullable=False),
)
office_resources = Table(
    "office_resources", metadata, identifier(), ref("office_id", "offices"),
    ref("resource_id", "resources"), UniqueConstraint("office_id", "resource_id"),
)
meters = Table(
    "meters", metadata, identifier(), ref("office_resource_id", "office_resources"),
    Column("serial_number", String(100), nullable=False),
    Column("active_from", timestamp, nullable=False), Column("active_to", timestamp),
    ref("replaces_meter_id", "meters", nullable=True),
    Column("measurement_scope", String(24), nullable=False),
    Column("heat_load_type", String(24), nullable=False),
    Column("include_in_total", Boolean, nullable=False),
    CheckConstraint("active_to IS NULL OR active_to > active_from", name="meter_period"),
    CheckConstraint("NOT include_in_total OR measurement_scope = 'office'", name="office_total_scope"),
    UniqueConstraint("replaces_meter_id"),
)
Index("ix_meters_connection", meters.c.office_resource_id)
meter_resets = Table(
    "meter_resets", metadata, identifier(), ref("meter_id", "meters"),
    Column("reset_at", timestamp, nullable=False), Column("reason", Text, nullable=False),
    ref("author_id", "users"), UniqueConstraint("meter_id", "reset_at"),
)
readings = Table(
    "readings", metadata, identifier(), ref("meter_id", "meters"),
    Column("observed_at", timestamp, nullable=False), Column("voided", Boolean, nullable=False),
)
Index(
    "uq_readings_active_timestamp", readings.c.meter_id, readings.c.observed_at,
    unique=True, postgresql_where=~readings.c.voided,
)
revisions = Table(
    "reading_revisions", metadata, identifier(), ref("reading_id", "readings"),
    Column("revision", Integer, nullable=False), Column("observed_at", timestamp, nullable=False),
    Column("value", number), Column("source", String(24), nullable=False),
    Column("quality", String(24), nullable=False), Column("reason", Text),
    Column("voided", Boolean, nullable=False), ref("author_id", "users"),
    Column("created_at", timestamp, nullable=False, server_default=text("now()")),
    UniqueConstraint("reading_id", "revision"),
    CheckConstraint(
        "(quality = 'missing' AND value IS NULL) OR "
        "(quality IN ('observed', 'imputed', 'rejected') AND value IS NOT NULL AND value >= 0)",
        name="reading_value_quality",
    ),
)
contracts = Table(
    "contracts", metadata, identifier(), ref("office_resource_id", "office_resources"),
    Column("valid_from", Date, nullable=False), Column("valid_to", Date),
    Column("payment_type", String(12), nullable=False), Column("monthly_amount_rub", money),
    ref("author_id", "users"),
    CheckConstraint("valid_to IS NULL OR valid_to > valid_from", name="contract_period"),
    CheckConstraint(
        "(payment_type = 'fixed' AND monthly_amount_rub IS NOT NULL AND monthly_amount_rub >= 0) OR "
        "(payment_type = 'metered' AND monthly_amount_rub IS NULL)", name="contract_amount",
    ),
    CheckConstraint(
        "payment_type <> 'fixed' OR (EXTRACT(DAY FROM valid_from) = 1 AND "
        "(valid_to IS NULL OR EXTRACT(DAY FROM valid_to) = 1))", name="fixed_month_bounds",
    ),
    ExcludeConstraint(
        ("office_resource_id", "="), (text("daterange(valid_from, valid_to, '[)')"), "&&"),
        name="no_overlapping_contracts",
    ),
)
tariffs = Table(
    "tariffs", metadata, identifier(), ref("contract_id", "contracts"),
    Column("valid_from", Date, nullable=False), Column("valid_to", Date),
    Column("rate_rub_per_unit", money, nullable=False), ref("author_id", "users"),
    CheckConstraint("valid_to IS NULL OR valid_to > valid_from", name="tariff_period"),
    CheckConstraint("rate_rub_per_unit >= 0", name="tariff_rate"),
    ExcludeConstraint(
        ("contract_id", "="), (text("daterange(valid_from, valid_to, '[)')"), "&&"),
        name="no_overlapping_tariffs",
    ),
)
temperature_schedules = Table(
    "temperature_schedules", metadata, identifier(), ref("contract_id", "contracts"),
    Column("valid_from", Date, nullable=False), Column("valid_to", Date),
    Column("delivery_point_id", String(64), nullable=False),
    Column("delivery_point_name", String(200), nullable=False),
    Column("weather_source", String(200), nullable=False),
    Column("document_ref", String(1000)), Column("tolerance_c", number, nullable=False),
    Column("points", JSONB, nullable=False), ref("author_id", "users"),
    CheckConstraint("valid_to IS NULL OR valid_to > valid_from", name="temperature_schedule_period"),
    CheckConstraint("tolerance_c >= 0", name="temperature_schedule_tolerance"),
    ExcludeConstraint(
        ("contract_id", "="), (text("daterange(valid_from, valid_to, '[)')"), "&&"),
        name="no_overlapping_temperature_schedules",
    ),
)
temperature_statements = Table(
    "temperature_statements", metadata, identifier(), ref("contract_id", "contracts"),
    Column("month", Date, nullable=False), Column("delivery_point_id", String(64), nullable=False),
    Column("weather_source", String(200), nullable=False), Column("supply_source", String(200), nullable=False),
    Column("document_ref", String(1000)), Column("rows", JSONB, nullable=False), ref("author_id", "users"),
    UniqueConstraint("contract_id", "month", "delivery_point_id"),
    CheckConstraint("EXTRACT(DAY FROM month) = 1", name="temperature_statement_month"),
)
equipment = Table(
    "equipment", metadata, identifier(), ref("office_id", "offices"), ref("resource_id", "resources", nullable=True),
    Column("name", String(200), nullable=False), Column("kind", String(80), nullable=False),
    Column("rated_power_kw", number), ref("responsible_user_id", "users", nullable=True),
)
anomalies = Table(
    "anomalies", metadata, identifier(), ref("office_resource_id", "office_resources"),
    ref("meter_id", "meters", nullable=True), Column("period_start", timestamp, nullable=False),
    Column("period_end_exclusive", timestamp, nullable=False), Column("model_version", String(80), nullable=False),
    Column("input_version", String(80), nullable=False), Column("status", String(32), nullable=False),
    Column("details", JSONB, nullable=False),
    CheckConstraint("period_end_exclusive > period_start", name="anomaly_period"),
)
hypotheses = Table(
    "hypotheses", metadata, identifier(), ref("anomaly_id", "anomalies"), Column("kind", String(80), nullable=False),
    Column("description", Text, nullable=False), Column("evidence", JSONB, nullable=False),
    Column("recommended_action", Text, nullable=False), Column("status", String(32), nullable=False),
)
maintenance_tasks = Table(
    "maintenance_tasks", metadata, identifier(), ref("office_id", "offices"),
    ref("equipment_id", "equipment", nullable=True), ref("hypothesis_id", "hypotheses", nullable=True),
    ref("order_id", "management_orders", nullable=True),
    ref("assignee_id", "users", nullable=True), Column("kind", String(80), nullable=False),
    Column("title", String(200)), Column("reason", Text), Column("instructions", Text),
    Column("due_at", timestamp, nullable=False), Column("reminder_at", timestamp),
    Column("status", String(32), nullable=False), Column("result", Text),
)

analytics_results = Table(
    "analytics_results", metadata, identifier(), ref("office_resource_id", "office_resources"),
    Column("period_start", Date, nullable=False), Column("period_end_exclusive", Date, nullable=False),
    Column("input_version", String(64), nullable=False), Column("backend_snapshot", String(64)),
    Column("model_type", String(80), nullable=False),
    Column("model_version", String(80), nullable=False), Column("calculated_at", timestamp, nullable=False),
    Column("payload", JSONB, nullable=False),
    CheckConstraint("period_end_exclusive > period_start", name="analytics_period"),
    UniqueConstraint(
        "office_resource_id", "period_start", "period_end_exclusive", "input_version", "model_type", "model_version",
        "backend_snapshot", name="uq_analytics_result_version", postgresql_nulls_not_distinct=True,
    ),
)

reports = Table(
    "reports", metadata, identifier(), ref("office_id", "offices"), ref("author_id", "users"),
    Column("kind", String(16), nullable=False), Column("title", Text, nullable=False),
    Column("fingerprint", String(64), nullable=False, unique=True),
    Column("created_at", timestamp, nullable=False, server_default=text("now()")),
    Column("payload", JSONB, nullable=False),
)
Index("ix_reports_office_created", reports.c.office_id, reports.c.created_at)

management_orders = Table(
    "management_orders", metadata, identifier(), ref("issuer_id", "users"), ref("assignee_id", "users"),
    ref("region_id", "regions"), ref("office_id", "offices", nullable=True), ref("parent_id", "management_orders", nullable=True),
    Column("title", String(200), nullable=False), Column("instruction", Text, nullable=False), Column("due_on", Date, nullable=False),
    Column("status", String(16), nullable=False, server_default="assigned"), Column("reply", Text),
    Column("created_at", timestamp, nullable=False, server_default=text("now()")),
    Column("completed_at", timestamp), Column("reminded_at", timestamp),
    Column("requires_document", Boolean, nullable=False, server_default=text("false")),
    CheckConstraint("status IN ('assigned', 'in_progress', 'completed')", name="management_order_status"),
)
for field in ("region_id", "office_id", "assignee_id", "parent_id"):
    Index("ix_management_orders_" + field, management_orders.c[field])

Index("ix_maintenance_tasks_order", maintenance_tasks.c.order_id)
order_reports = Table(
    "management_order_reports", metadata,
    Column("order_id", String(64), ForeignKey("management_orders.id"), primary_key=True),
    Column("report_id", String(64), ForeignKey("reports.id"), primary_key=True),
)
