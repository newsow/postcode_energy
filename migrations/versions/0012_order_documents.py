"""Connect management instructions with assigned work and archived documents."""
import sqlalchemy as sa
from alembic import op

revision = "0012_order_documents"
down_revision = "0011_management_orders"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("management_orders", sa.Column("requires_document", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("maintenance_tasks", sa.Column("order_id", sa.String(64), sa.ForeignKey("management_orders.id")))
    op.create_index("ix_maintenance_tasks_order", "maintenance_tasks", ["order_id"])
    op.create_table(
        "management_order_reports",
        sa.Column("order_id", sa.String(64), sa.ForeignKey("management_orders.id"), primary_key=True),
        sa.Column("report_id", sa.String(64), sa.ForeignKey("reports.id"), primary_key=True),
    )


def downgrade():
    op.drop_table("management_order_reports")
    op.drop_index("ix_maintenance_tasks_order", table_name="maintenance_tasks")
    op.drop_column("maintenance_tasks", "order_id")
    op.drop_column("management_orders", "requires_document")
