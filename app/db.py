import os
from collections.abc import Iterator

from sqlalchemy import URL, Connection, create_engine


def database_url() -> URL | str:
    return os.environ.get("DATABASE_URL") or URL.create(
        "postgresql+psycopg",
        username=os.getenv("PGUSER", "postcode_energy"),
        password=os.getenv("PGPASSWORD", "local-development-only"),
        host=os.getenv("PGHOST", "localhost"),
        port=int(os.getenv("PGPORT", "5432")),
        database=os.getenv("PGDATABASE", "postcode_energy"),
    )


engine = create_engine(database_url(), pool_pre_ping=True, connect_args={"options": "-ctimezone=UTC"})


def transaction() -> Iterator[Connection]:
    with engine.begin() as connection:
        yield connection


def snapshot() -> Iterator[Connection]:
    with engine.connect().execution_options(isolation_level="REPEATABLE READ") as connection:
        with connection.begin():
            yield connection
