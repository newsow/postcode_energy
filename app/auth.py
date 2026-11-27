from datetime import UTC, datetime, timedelta
from hashlib import sha256
from secrets import token_urlsafe
from typing import Annotated

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import APIRouter, Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import Connection, delete, insert, select

from app.db import snapshot, transaction
from app.schemas import Login, Token
from app.tables import offices, sessions, users

router = APIRouter(prefix="/auth", tags=["auth"])
Db = Annotated[Connection, Depends(transaction, scope="function")]
Snapshot = Annotated[Connection, Depends(snapshot, scope="function")]
bearer = HTTPBearer(auto_error=False)
hasher = PasswordHasher()
dummy_hash = hasher.hash(token_urlsafe(32))


def unauthorized():
    return HTTPException(401, "Authentication required", headers={"WWW-Authenticate": "Bearer"})


def token_hash(token):
    return sha256(token.encode()).hexdigest()


@router.post("/login")
def login(body: Login, db: Db) -> Token:
    user = db.execute(select(users).where(users.c.login == body.login)).mappings().one_or_none()
    try:
        hasher.verify(user["password_hash"] if user else dummy_hash, body.password)
    except VerificationError:
        raise unauthorized() from None
    if user is None:
        raise unauthorized()
    now = datetime.now(UTC)
    expires = now + timedelta(hours=8)
    token = token_urlsafe(32)
    db.execute(delete(sessions).where(sessions.c.user_id == user["id"], sessions.c.expires_at <= now))
    db.execute(insert(sessions).values(token_hash=token_hash(token), user_id=user["id"], expires_at=expires))
    return Token(access_token=token, expires_at=expires, role=user["role"],
                 office_id=user["office_id"], region_id=user["region_id"])


def require_credentials(credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]):
    if not credentials:
        raise unauthorized()
    return credentials


Credentials = Annotated[HTTPAuthorizationCredentials, Depends(require_credentials)]


def session_user(db, credentials):
    query = select(users.c.id, users.c.role, users.c.office_id, users.c.region_id).join(
        sessions, sessions.c.user_id == users.c.id,
    ).where(sessions.c.token_hash == token_hash(credentials.credentials), sessions.c.expires_at > datetime.now(UTC))
    user = db.execute(query).mappings().one_or_none()
    if not user:
        raise unauthorized()
    return user


def current_user(db: Db, credentials: Credentials):
    return session_user(db, credentials)


def snapshot_user(db: Snapshot, credentials: Credentials):
    return session_user(db, credentials)


User = Annotated[dict, Depends(current_user)]
SnapshotUser = Annotated[dict, Depends(snapshot_user)]


def admin_only(user: User):
    if user["role"] != "admin":
        raise HTTPException(403, "Administrator access required")
    return user


Admin = Annotated[dict, Depends(admin_only)]


def allow_reading_write(user):
    if user["role"] not in {"admin", "operator"}:
        raise HTTPException(403, "Reading write access required")


def office_scope(query, user):
    if user["role"] in {"admin", "network_manager"}:
        return query
    if user["role"] == "regional_manager":
        return query.where(offices.c.region_id == user["region_id"])
    return query.where(offices.c.id == user["office_id"])
