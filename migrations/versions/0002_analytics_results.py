"""Store versioned DS calculations for an office and resource."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0002_analytics_results"
down_revision = "0001_foundation"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "analytics_results",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("office_resource_id", sa.String(64), sa.ForeignKey("office_resources.id"), nullable=False),
        sa.Column("period_start", sa.Date(), nullable=False),
        sa.Column("period_end_exclusive", sa.Date(), nullable=False),
        sa.Column("input_version", sa.String(64), nullable=False),
        sa.Column("model_type", sa.String(80), nullable=False),
        sa.Column("model_version", sa.String(80), nullable=False),
        sa.Column("calculated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("payload", JSONB(), nullable=False),
        sa.CheckConstraint("period_end_exclusive > period_start", name="analytics_period"),
        sa.UniqueConstraint(
            "office_resource_id", "period_start", "period_end_exclusive",
            "input_version", "model_type", "model_version", name="uq_analytics_result_version",
        ),
    )


def downgrade():
    op.drop_table("analytics_results")
