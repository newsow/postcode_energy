FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.13.9 /uv /usr/local/bin/uv
WORKDIR /srv
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev
COPY alembic.ini ./
COPY migrations migrations
COPY app app
COPY ds/card-handoff ds/card-handoff
COPY ds/expanded/handoff ds/expanded/handoff
COPY ds/expanded/offices.json ds/expanded/offices.json
COPY frontend/public/examples frontend/public/examples
ENV PATH="/srv/.venv/bin:$PATH"
