"""Store a complete network response for the current input revisions."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0008_network_monitoring"
down_revision = "0007_monitoring_cache"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "network_monitoring_cache",
        sa.Column("resource", sa.String(64), primary_key=True),
        sa.Column("period_start", sa.Date(), primary_key=True),
        sa.Column("period_end", sa.Date(), primary_key=True),
        sa.Column("revision", sa.Numeric(), nullable=False),
        sa.Column("payload", JSONB, nullable=False),
    )


def downgrade():
    op.drop_table("network_monitoring_cache")
