"""Store contract temperature schedules and monthly supply statements."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import ExcludeConstraint, JSONB

revision = "0005_heat_supply"
down_revision = "0004_workspaces"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "temperature_schedules",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("contract_id", sa.String(64), sa.ForeignKey("contracts.id"), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=False),
        sa.Column("valid_to", sa.Date()),
        sa.Column("delivery_point_id", sa.String(64), nullable=False),
        sa.Column("delivery_point_name", sa.String(200), nullable=False),
        sa.Column("weather_source", sa.String(200), nullable=False),
        sa.Column("document_ref", sa.String(1000)),
        sa.Column("tolerance_c", sa.Numeric(20, 6), nullable=False),
        sa.Column("points", JSONB(), nullable=False),
        sa.Column("author_id", sa.String(64), sa.ForeignKey("users.id"), nullable=False),
        sa.CheckConstraint("valid_to IS NULL OR valid_to > valid_from", name="temperature_schedule_period"),
        sa.CheckConstraint("tolerance_c >= 0", name="temperature_schedule_tolerance"),
        ExcludeConstraint(
            ("contract_id", "="), (sa.text("daterange(valid_from, valid_to, '[)')"), "&&"),
            name="no_overlapping_temperature_schedules",
        ),
    )
    op.create_table(
        "temperature_statements",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("contract_id", sa.String(64), sa.ForeignKey("contracts.id"), nullable=False),
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column("delivery_point_id", sa.String(64), nullable=False),
        sa.Column("weather_source", sa.String(200), nullable=False),
        sa.Column("supply_source", sa.String(200), nullable=False),
        sa.Column("document_ref", sa.String(1000)),
        sa.Column("rows", JSONB(), nullable=False),
        sa.Column("author_id", sa.String(64), sa.ForeignKey("users.id"), nullable=False),
        sa.UniqueConstraint("contract_id", "month", "delivery_point_id"),
        sa.CheckConstraint("EXTRACT(DAY FROM month) = 1", name="temperature_statement_month"),
    )


def downgrade():
    op.drop_table("temperature_statements")
    op.drop_table("temperature_schedules")
