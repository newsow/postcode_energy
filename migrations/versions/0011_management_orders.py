"""Track instructions between network, regional and office managers."""
import sqlalchemy as sa
from alembic import op

revision = "0011_management_orders"
down_revision = "0010_employee_profiles"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "management_orders",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("issuer_id", sa.String(64), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("assignee_id", sa.String(64), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("region_id", sa.String(64), sa.ForeignKey("regions.id"), nullable=False),
        sa.Column("office_id", sa.String(64), sa.ForeignKey("offices.id")),
        sa.Column("parent_id", sa.String(64), sa.ForeignKey("management_orders.id")),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("instruction", sa.Text(), nullable=False),
        sa.Column("due_on", sa.Date(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="assigned"),
        sa.Column("reply", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.Column("reminded_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('assigned', 'in_progress', 'completed')", name="management_order_status"),
    )
    for field in ("region_id", "office_id", "assignee_id", "parent_id"):
        op.create_index("ix_management_orders_" + field, "management_orders", [field])


def downgrade():
    op.drop_table("management_orders")
