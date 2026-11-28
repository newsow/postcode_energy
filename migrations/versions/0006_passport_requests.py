"""Store the active passport completion request for each office."""

import sqlalchemy as sa
from alembic import op

revision = "0006_passport_requests"
down_revision = "0005_office_inputs"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "passport_completion_requests",
        sa.Column("office_id", sa.String(64), sa.ForeignKey("offices.id"), primary_key=True),
        sa.Column("assignee_id", sa.String(64), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("requested_by", sa.String(64), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("requested_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
    )


def downgrade():
    op.drop_table("passport_completion_requests")
