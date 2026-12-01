import os

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError, SQLAlchemyError

from app import accounting, analytics, auth, heat_supply, management_orders, monitoring, reference, registry, reports, workspaces
from app.db import engine

app = FastAPI(title="Postcode Energy API", version="0.1.0")
origins = os.getenv("CORS_ORIGINS", "http://localhost:3000,http://localhost:5173")
app.add_middleware(
    CORSMiddleware, allow_origins=[origin.strip() for origin in origins.split(",") if origin.strip()],
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE"], allow_headers=["Authorization", "Content-Type"],
)
for router in (
    auth.router, registry.router, reference.router, accounting.router, analytics.router, monitoring.router,
    workspaces.router, heat_supply.router, reports.router, management_orders.router,
):
    dependencies = [] if router is auth.router else [Depends(auth.require_credentials)]
    app.include_router(router, prefix="/api/v1", dependencies=dependencies, responses={
        401: {"description": "A valid bearer token is required"},
        403: {"description": "The role cannot perform this operation"},
        404: {"description": "The record is missing or outside the caller's scope"},
        409: {"description": "The request conflicts with stored data"},
    })


@app.exception_handler(DBAPIError)
async def database_error(request: Request, error: DBAPIError):
    state = getattr(error.orig, "sqlstate", None)
    if isinstance(error, IntegrityError) or state in {"40001", "40P01"}:
        return JSONResponse(status_code=409, content={"detail": "Conflicting or invalid related record"})
    raise error


@app.get("/healthz")
def health():
    try:
        with engine.connect() as db:
            db.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
    except SQLAlchemyError:
        raise HTTPException(503, "Database or migrations unavailable") from None
    return {"status": "ok"}
