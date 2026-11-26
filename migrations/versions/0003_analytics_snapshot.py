"""Store the backend input snapshot for unavailable DS results."""

import sqlalchemy as sa
from alembic import op

revision = "0003_analytics_snapshot"
down_revision = "0002_analytics_results"
branch_labels = None
depends_on = None


identity = [
    "office_resource_id", "period_start", "period_end_exclusive", "input_version", "model_type", "model_version",
]
constraint = "uq_analytics_result_version"


def upgrade():
    op.add_column("analytics_results", sa.Column("backend_snapshot", sa.String(64)))
    op.drop_constraint(constraint, "analytics_results", type_="unique")
    op.create_unique_constraint(
        constraint, "analytics_results", [*identity, "backend_snapshot"], postgresql_nulls_not_distinct=True,
    )


def downgrade():
    op.drop_constraint(constraint, "analytics_results", type_="unique")
    op.create_unique_constraint(constraint, "analytics_results", identity)
    op.drop_column("analytics_results", "backend_snapshot")
