"""Index analytics by the reporting period used across the network."""
from alembic import op

revision = "0006_monitoring_periods"
down_revision = "0005_heat_supply"
branch_labels = None
depends_on = None


def upgrade():
    op.create_index("ix_analytics_results_period", "analytics_results",
                    ["period_start", "period_end_exclusive", "office_resource_id"])
    op.execute("CREATE STATISTICS analytics_period_bounds (dependencies) "
               "ON period_start, period_end_exclusive FROM analytics_results")


def downgrade():
    op.execute("DROP STATISTICS analytics_period_bounds")
    op.drop_index("ix_analytics_results_period", table_name="analytics_results")
