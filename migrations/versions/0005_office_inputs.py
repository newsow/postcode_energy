"""Store revision history for building passports and monthly activity."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0005_office_inputs"
down_revision = "0004_workspaces"
branch_labels = None
depends_on = None


def upgrade():
    for table, period in (("thermal_passport_revisions", []),
                          ("office_activity_revisions", [sa.Column("month", sa.Date, primary_key=True)])):
        op.create_table(
            table, sa.Column("office_id", sa.String(64), sa.ForeignKey("offices.id"), primary_key=True),
            *period, sa.Column("version", sa.Integer, primary_key=True),
            sa.Column("payload", JSONB, nullable=False),
            sa.Column("author_id", sa.String(64), sa.ForeignKey("users.id"), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        )


def downgrade():
    op.drop_table("office_activity_revisions")
    op.drop_table("thermal_passport_revisions")
