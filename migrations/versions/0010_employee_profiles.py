"""Add optional work contact details to existing employee accounts."""
import sqlalchemy as sa
from alembic import op

revision = "0010_employee_profiles"
down_revision = "0009_reports"
branch_labels = None
depends_on = None


def upgrade():
    for name, length in (("full_name", 200), ("job_title", 200), ("email", 254), ("phone", 32)):
        op.add_column("users", sa.Column(name, sa.String(length), nullable=True))


def downgrade():
    for name in ("phone", "email", "job_title", "full_name"):
        op.drop_column("users", name)
