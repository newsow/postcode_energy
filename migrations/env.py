from alembic import context

from app.db import database_url, engine
from app.tables import metadata

version_schema = context.config.attributes.get("version_table_schema")

if context.is_offline_mode():
    url = database_url()
    context.configure(url=str(url) if isinstance(url, str) else url.render_as_string(hide_password=False),
                      target_metadata=metadata, literal_binds=True, version_table_schema=version_schema)
    with context.begin_transaction():
        context.run_migrations()
else:
    with engine.connect() as connection:
        context.configure(connection=connection, target_metadata=metadata, version_table_schema=version_schema)
        with context.begin_transaction():
            context.run_migrations()
