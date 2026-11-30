"""Cache monitoring calculations until the source office changes."""
import sqlalchemy as sa
from alembic import op

revision = "0007_monitoring_cache"
down_revision = "0006_monitoring_periods"
branch_labels = None
depends_on = None
sources = ("offices", "office_resources", "meters", "meter_resets", "readings",
           "reading_revisions", "contracts", "tariffs", "analytics_results")


def upgrade():
    op.create_table(
        "monitoring_revisions", sa.Column("office_id", sa.String(64), primary_key=True),
        sa.Column("revision", sa.BigInteger(), nullable=False),
    )
    op.create_table(
        "monitoring_cache",
        sa.Column("resource", sa.String(64), primary_key=True),
        sa.Column("period_start", sa.Date(), primary_key=True),
        sa.Column("period_end", sa.Date(), primary_key=True),
        sa.Column("office_id", sa.String(64), sa.ForeignKey("offices.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("revision", sa.BigInteger(), nullable=False),
        sa.Column("analysis_status", sa.String(80)),
        sa.Column("peer_status", sa.String(80)),
        sa.Column("charge", sa.Numeric()),
        sa.Column("billed", sa.Boolean(), nullable=False),
        sa.Column("potential", sa.Numeric()),
        sa.Column("positive_deviation", sa.Numeric()),
    )
    op.execute("""
        CREATE FUNCTION invalidate_monitoring() RETURNS trigger LANGUAGE plpgsql AS $$
        DECLARE
            affected varchar(64);
            changed record;
        BEGIN
            IF TG_OP = 'DELETE' THEN changed := OLD; ELSE changed := NEW; END IF;
            CASE TG_TABLE_NAME
                WHEN 'offices' THEN affected := changed.id;
                WHEN 'office_resources' THEN affected := changed.office_id;
                WHEN 'meters', 'contracts', 'analytics_results' THEN
                    SELECT office_id INTO affected FROM office_resources WHERE id = changed.office_resource_id;
                WHEN 'meter_resets', 'readings' THEN
                    SELECT s.office_id INTO affected FROM meters m JOIN office_resources s ON s.id = m.office_resource_id
                    WHERE m.id = changed.meter_id;
                WHEN 'reading_revisions' THEN
                    SELECT s.office_id INTO affected FROM readings r JOIN meters m ON m.id = r.meter_id
                    JOIN office_resources s ON s.id = m.office_resource_id WHERE r.id = changed.reading_id;
                WHEN 'tariffs' THEN
                    SELECT s.office_id INTO affected FROM contracts c JOIN office_resources s ON s.id = c.office_resource_id
                    WHERE c.id = changed.contract_id;
            END CASE;
            IF affected IS NOT NULL THEN
                INSERT INTO monitoring_revisions (office_id, revision) VALUES (affected, 1)
                ON CONFLICT (office_id) DO UPDATE SET revision = monitoring_revisions.revision + 1;
            END IF;
            RETURN NULL;
        END;
        $$
    """)
    for name in sources:
        op.execute(f"CREATE TRIGGER invalidate_monitoring AFTER INSERT OR UPDATE OR DELETE ON {name} "
                   "FOR EACH ROW EXECUTE FUNCTION invalidate_monitoring()")


def downgrade():
    for name in sources:
        op.execute(f"DROP TRIGGER invalidate_monitoring ON {name}")
    op.execute("DROP FUNCTION invalidate_monitoring()")
    op.drop_table("monitoring_cache")
    op.drop_table("monitoring_revisions")
