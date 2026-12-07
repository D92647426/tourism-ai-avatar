import hashlib
import secrets
from threading import Lock
from time import monotonic

from .errors import ServiceError


SESSION_TTL_SECONDS = 3600


class AdminSessions:
    def __init__(self, username: str, password: str):
        self._username = username.encode()
        self._password = password.encode()
        self._sessions: dict[bytes, float] = {}
        self._lock = Lock()

    def login(self, username: str, password: str) -> dict[str, str | int]:
        if not self._username or not self._password:
            raise ServiceError(503, "ADMIN_UNCONFIGURED", "请先在电脑上配置管理员账号和密码。")
        valid_user = secrets.compare_digest(self._username, username.encode())
        valid_password = secrets.compare_digest(self._password, password.encode())
        if not (valid_user and valid_password):
            raise ServiceError(401, "UNAUTHORIZED", "账号或密码不正确。")
        token = secrets.token_urlsafe(32)
        now = monotonic()
        with self._lock:
            self._sessions = {key: ends_at for key, ends_at in self._sessions.items() if ends_at > now}
            self._sessions[_digest(token)] = now + SESSION_TTL_SECONDS
        return {"access_token": token, "expires_in_s": SESSION_TTL_SECONDS}

    def require(self, authorization: str | None) -> bytes:
        fields = authorization.split() if authorization else []
        if len(fields) == 2 and fields[0].lower() == "bearer" and len(fields[1]) <= 128:
            digest = _digest(fields[1])
            with self._lock:
                if self._sessions.get(digest, 0) > monotonic():
                    return digest
        raise ServiceError(401, "UNAUTHORIZED", "请登录管理端。")

    def revoke(self, digest: bytes) -> None:
        with self._lock:
            self._sessions.pop(digest, None)


def _digest(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()
