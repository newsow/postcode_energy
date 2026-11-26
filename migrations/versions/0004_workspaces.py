"""Extend role scopes and store work instructions and office fields."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0004_workspaces"
down_revision = "0003_analytics_snapshot"
branch_labels = None
depends_on = None

OLD_SCOPE = (
    "(role = 'admin' AND office_id IS NULL AND region_id IS NULL) OR "
    "(role = 'regional_manager' AND office_id IS NULL AND region_id IS NOT NULL) OR "
    "(role IN ('operator', 'office_manager', 'engineer') AND office_id IS NOT NULL AND region_id IS NULL)"
)


def upgrade():
    op.drop_constraint("user_role_scope", "users", type_="check")
    op.create_check_constraint(
        "user_role_scope", "users", OLD_SCOPE +
        " OR (role = 'network_manager' AND office_id IS NULL AND region_id IS NULL)"
        " OR (role = 'engineer' AND office_id IS NULL AND region_id IS NOT NULL)",
    )
    op.add_column("maintenance_tasks", sa.Column("title", sa.String(200)))
    op.add_column("maintenance_tasks", sa.Column("reason", sa.Text()))
    op.add_column("maintenance_tasks", sa.Column("instructions", sa.Text()))
    op.create_table(
        "office_fields", sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False, unique=True),
        sa.Column("kind", sa.String(24), nullable=False),
    )
    op.create_table(
        "office_field_values",
        sa.Column("office_id", sa.String(64), sa.ForeignKey("offices.id"), primary_key=True),
        sa.Column("values", JSONB(), nullable=False),
    )


def downgrade():
    op.create_check_constraint("user_role_scope_legacy", "users", OLD_SCOPE)
    op.drop_constraint("user_role_scope", "users", type_="check")
    op.execute("ALTER TABLE users RENAME CONSTRAINT user_role_scope_legacy TO user_role_scope")
    op.drop_table("office_field_values")
    op.drop_table("office_fields")
    for column in ("instructions", "reason", "title"):
        op.drop_column("maintenance_tasks", column)
