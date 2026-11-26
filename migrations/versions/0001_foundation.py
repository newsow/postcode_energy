"""Create the backend foundation schema."""

import sqlalchemy as sa
from alembic import op

revision = "0001_foundation"
down_revision = None
branch_labels = None
depends_on = None


def upgrade():
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist")
    op.execute(sa.DDL("""
        CREATE TABLE office_types (
            id VARCHAR(64) NOT NULL,
            name VARCHAR(200) NOT NULL,
            PRIMARY KEY (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE regions (
            id VARCHAR(64) NOT NULL,
            name VARCHAR(200) NOT NULL,
            PRIMARY KEY (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE resources (
            id VARCHAR(64) NOT NULL,
            name VARCHAR(200) NOT NULL,
            unit VARCHAR(32) NOT NULL,
            PRIMARY KEY (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE offices (
            id VARCHAR(64) NOT NULL,
            region_id VARCHAR(64) NOT NULL,
            office_type_id VARCHAR(64) NOT NULL,
            name VARCHAR(200) NOT NULL,
            address VARCHAR(500) NOT NULL,
            postal_code VARCHAR(32),
            timezone VARCHAR(80) NOT NULL,
            latitude NUMERIC(9, 6),
            longitude NUMERIC(9, 6),
            area_m2 NUMERIC(20, 6),
            floors INTEGER,
            work_schedule TEXT,
            heated_area_m2 NUMERIC(20, 6),
            heated_area_source VARCHAR(20),
            placement_type VARCHAR(80),
            weather_series_id VARCHAR(120),
            archived BOOLEAN DEFAULT false NOT NULL,
            PRIMARY KEY (id),
            FOREIGN KEY(region_id) REFERENCES regions (id),
            FOREIGN KEY(office_type_id) REFERENCES office_types (id),
            UNIQUE (postal_code)
        )
    """))
    op.execute(sa.DDL("""
        CREATE INDEX ix_offices_region_type ON offices (region_id, office_type_id)
    """))
    op.execute(sa.DDL("""
        CREATE TABLE office_resources (
            id VARCHAR(64) NOT NULL,
            office_id VARCHAR(64) NOT NULL,
            resource_id VARCHAR(64) NOT NULL,
            PRIMARY KEY (id),
            UNIQUE (office_id, resource_id),
            FOREIGN KEY(office_id) REFERENCES offices (id),
            FOREIGN KEY(resource_id) REFERENCES resources (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE users (
            id VARCHAR(64) NOT NULL,
            login VARCHAR(80) NOT NULL,
            password_hash TEXT NOT NULL,
            role VARCHAR(24) NOT NULL,
            office_id VARCHAR(64),
            region_id VARCHAR(64),
            PRIMARY KEY (id),
            CONSTRAINT user_role_scope CHECK ((role = 'admin' AND office_id IS NULL AND region_id IS NULL) OR (role = 'regional_manager' AND office_id IS NULL AND region_id IS NOT NULL) OR (role IN ('operator', 'office_manager', 'engineer') AND office_id IS NOT NULL AND region_id IS NULL)),
            UNIQUE (login),
            FOREIGN KEY(office_id) REFERENCES offices (id),
            FOREIGN KEY(region_id) REFERENCES regions (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE contracts (
            id VARCHAR(64) NOT NULL,
            office_resource_id VARCHAR(64) NOT NULL,
            valid_from DATE NOT NULL,
            valid_to DATE,
            payment_type VARCHAR(12) NOT NULL,
            monthly_amount_rub NUMERIC(20, 6),
            author_id VARCHAR(64) NOT NULL,
            PRIMARY KEY (id),
            CONSTRAINT contract_period CHECK (valid_to IS NULL OR valid_to > valid_from),
            CONSTRAINT contract_amount CHECK ((payment_type = 'fixed' AND monthly_amount_rub IS NOT NULL AND monthly_amount_rub >= 0) OR (payment_type = 'metered' AND monthly_amount_rub IS NULL)),
            CONSTRAINT fixed_month_bounds CHECK (payment_type <> 'fixed' OR (EXTRACT(DAY FROM valid_from) = 1 AND (valid_to IS NULL OR EXTRACT(DAY FROM valid_to) = 1))),
            CONSTRAINT no_overlapping_contracts EXCLUDE USING gist (office_resource_id WITH =, daterange(valid_from, valid_to, '[)') WITH &&),
            FOREIGN KEY(office_resource_id) REFERENCES office_resources (id),
            FOREIGN KEY(author_id) REFERENCES users (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE equipment (
            id VARCHAR(64) NOT NULL,
            office_id VARCHAR(64) NOT NULL,
            resource_id VARCHAR(64),
            name VARCHAR(200) NOT NULL,
            kind VARCHAR(80) NOT NULL,
            rated_power_kw NUMERIC(20, 6),
            responsible_user_id VARCHAR(64),
            PRIMARY KEY (id),
            FOREIGN KEY(office_id) REFERENCES offices (id),
            FOREIGN KEY(resource_id) REFERENCES resources (id),
            FOREIGN KEY(responsible_user_id) REFERENCES users (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE meters (
            id VARCHAR(64) NOT NULL,
            office_resource_id VARCHAR(64) NOT NULL,
            serial_number VARCHAR(100) NOT NULL,
            active_from TIMESTAMP WITH TIME ZONE NOT NULL,
            active_to TIMESTAMP WITH TIME ZONE,
            replaces_meter_id VARCHAR(64),
            measurement_scope VARCHAR(24) NOT NULL,
            heat_load_type VARCHAR(24) NOT NULL,
            include_in_total BOOLEAN NOT NULL,
            PRIMARY KEY (id),
            CONSTRAINT meter_period CHECK (active_to IS NULL OR active_to > active_from),
            CONSTRAINT office_total_scope CHECK (NOT include_in_total OR measurement_scope = 'office'),
            UNIQUE (replaces_meter_id),
            FOREIGN KEY(office_resource_id) REFERENCES office_resources (id),
            FOREIGN KEY(replaces_meter_id) REFERENCES meters (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE INDEX ix_meters_connection ON meters (office_resource_id)
    """))
    op.execute(sa.DDL("""
        CREATE TABLE sessions (
            token_hash VARCHAR(64) NOT NULL,
            user_id VARCHAR(64) NOT NULL,
            expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
            PRIMARY KEY (token_hash),
            FOREIGN KEY(user_id) REFERENCES users (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE anomalies (
            id VARCHAR(64) NOT NULL,
            office_resource_id VARCHAR(64) NOT NULL,
            meter_id VARCHAR(64),
            period_start TIMESTAMP WITH TIME ZONE NOT NULL,
            period_end_exclusive TIMESTAMP WITH TIME ZONE NOT NULL,
            model_version VARCHAR(80) NOT NULL,
            input_version VARCHAR(80) NOT NULL,
            status VARCHAR(32) NOT NULL,
            details JSONB NOT NULL,
            PRIMARY KEY (id),
            CONSTRAINT anomaly_period CHECK (period_end_exclusive > period_start),
            FOREIGN KEY(office_resource_id) REFERENCES office_resources (id),
            FOREIGN KEY(meter_id) REFERENCES meters (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE meter_resets (
            id VARCHAR(64) NOT NULL,
            meter_id VARCHAR(64) NOT NULL,
            reset_at TIMESTAMP WITH TIME ZONE NOT NULL,
            reason TEXT NOT NULL,
            author_id VARCHAR(64) NOT NULL,
            PRIMARY KEY (id),
            UNIQUE (meter_id, reset_at),
            FOREIGN KEY(meter_id) REFERENCES meters (id),
            FOREIGN KEY(author_id) REFERENCES users (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE readings (
            id VARCHAR(64) NOT NULL,
            meter_id VARCHAR(64) NOT NULL,
            observed_at TIMESTAMP WITH TIME ZONE NOT NULL,
            voided BOOLEAN NOT NULL,
            PRIMARY KEY (id),
            FOREIGN KEY(meter_id) REFERENCES meters (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE UNIQUE INDEX uq_readings_active_timestamp ON readings (meter_id, observed_at) WHERE NOT voided
    """))
    op.execute(sa.DDL("""
        CREATE TABLE tariffs (
            id VARCHAR(64) NOT NULL,
            contract_id VARCHAR(64) NOT NULL,
            valid_from DATE NOT NULL,
            valid_to DATE,
            rate_rub_per_unit NUMERIC(20, 6) NOT NULL,
            author_id VARCHAR(64) NOT NULL,
            PRIMARY KEY (id),
            CONSTRAINT tariff_period CHECK (valid_to IS NULL OR valid_to > valid_from),
            CONSTRAINT tariff_rate CHECK (rate_rub_per_unit >= 0),
            CONSTRAINT no_overlapping_tariffs EXCLUDE USING gist (contract_id WITH =, daterange(valid_from, valid_to, '[)') WITH &&),
            FOREIGN KEY(contract_id) REFERENCES contracts (id),
            FOREIGN KEY(author_id) REFERENCES users (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE hypotheses (
            id VARCHAR(64) NOT NULL,
            anomaly_id VARCHAR(64) NOT NULL,
            kind VARCHAR(80) NOT NULL,
            description TEXT NOT NULL,
            evidence JSONB NOT NULL,
            recommended_action TEXT NOT NULL,
            status VARCHAR(32) NOT NULL,
            PRIMARY KEY (id),
            FOREIGN KEY(anomaly_id) REFERENCES anomalies (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE reading_revisions (
            id VARCHAR(64) NOT NULL,
            reading_id VARCHAR(64) NOT NULL,
            revision INTEGER NOT NULL,
            observed_at TIMESTAMP WITH TIME ZONE NOT NULL,
            value NUMERIC(20, 6),
            source VARCHAR(24) NOT NULL,
            quality VARCHAR(24) NOT NULL,
            reason TEXT,
            voided BOOLEAN NOT NULL,
            author_id VARCHAR(64) NOT NULL,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
            PRIMARY KEY (id),
            UNIQUE (reading_id, revision),
            CONSTRAINT reading_value_quality CHECK ((quality = 'missing' AND value IS NULL) OR (quality IN ('observed', 'imputed', 'rejected') AND value IS NOT NULL AND value >= 0)),
            FOREIGN KEY(reading_id) REFERENCES readings (id),
            FOREIGN KEY(author_id) REFERENCES users (id)
        )
    """))
    op.execute(sa.DDL("""
        CREATE TABLE maintenance_tasks (
            id VARCHAR(64) NOT NULL,
            office_id VARCHAR(64) NOT NULL,
            equipment_id VARCHAR(64),
            hypothesis_id VARCHAR(64),
            assignee_id VARCHAR(64),
            kind VARCHAR(80) NOT NULL,
            due_at TIMESTAMP WITH TIME ZONE NOT NULL,
            reminder_at TIMESTAMP WITH TIME ZONE,
            status VARCHAR(32) NOT NULL,
            result TEXT,
            PRIMARY KEY (id),
            FOREIGN KEY(office_id) REFERENCES offices (id),
            FOREIGN KEY(equipment_id) REFERENCES equipment (id),
            FOREIGN KEY(hypothesis_id) REFERENCES hypotheses (id),
            FOREIGN KEY(assignee_id) REFERENCES users (id)
        )
    """))


def downgrade():
    op.drop_table("maintenance_tasks")
    op.drop_table("reading_revisions")
    op.drop_table("hypotheses")
    op.drop_table("tariffs")
    op.drop_table("readings")
    op.drop_table("meter_resets")
    op.drop_table("anomalies")
    op.drop_table("sessions")
    op.drop_table("meters")
    op.drop_table("equipment")
    op.drop_table("contracts")
    op.drop_table("users")
    op.drop_table("office_resources")
    op.drop_table("offices")
    op.drop_table("resources")
    op.drop_table("regions")
    op.drop_table("office_types")
