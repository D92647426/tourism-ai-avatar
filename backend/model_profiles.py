import os
import sqlite3
from dataclasses import dataclass, replace
from ipaddress import ip_address
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from typing import Annotated, Literal
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints

from .db import Database
from .errors import ServiceError
from .knowledge import EMBEDDING_SIGNATURE_KEY, Knowledge
from .providers import CloudProviders, ModelConfig, normalize_base_url
from .settings import Settings


Capability = Literal["chat", "embedding", "asr", "tts"]
CAPABILITIES: tuple[Capability, ...] = ("chat", "embedding", "asr", "tts")
_SPEECH_PROTOCOLS = {"asr": "dashscope_chat", "tts": "dashscope_tts"}


class ModelDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_url: Annotated[str, StringConstraints(max_length=2048)] | None = None
    api_key: Annotated[SecretStr, Field(max_length=4096)] | None = None
    model: Annotated[str, StringConstraints(max_length=255)] | None = None
    protocol: Annotated[str, StringConstraints(max_length=64)] | None = None
    voice: Annotated[str, StringConstraints(max_length=120)] | None = None


class ModelUpdate(ModelDraft):
    revision: Annotated[int, Field(ge=0, strict=True)]


@dataclass(frozen=True)
class ActiveModels:
    settings: Settings
    cloud: CloudProviders
    knowledge: Knowledge
    revisions: dict[str, int]

    def describe(self, capability: Capability) -> dict:
        item = getattr(self.settings, capability)
        return {
            "name": capability,
            "base_url": item.base_url,
            "model": item.model,
            "protocol": item.protocol,
            "voice": item.voice,
            "has_key": bool(item.api_key),
            "configured": item.configured,
            "revision": self.revisions.get(capability, 0),
        }


def _resolved_config(capability: Capability, current: ModelConfig, draft: ModelDraft, *, require_model: bool) -> ModelConfig:
    try:
        base_url = normalize_base_url(current.base_url if draft.base_url is None else draft.base_url)
    except ValueError:
        raise ServiceError(422, "INVALID_PROVIDER_URL", "请填写合法的 HTTP(S) Base URL。") from None
    try:
        same_address = base_url == normalize_base_url(current.base_url)
    except ValueError:
        same_address = False
    new_key = draft.api_key.get_secret_value().strip() if draft.api_key is not None else ""
    key = new_key or (current.api_key if same_address else "")
    if not key:
        raise ServiceError(422, "PROVIDER_KEY_REQUIRED", "请为当前 Base URL 填写 API Key。")
    if not key.isascii() or any(ord(character) <= 32 or ord(character) == 127 for character in key):
        raise ServiceError(422, "INVALID_PROVIDER_KEY", "API Key 包含空白或无效字符。")
    url = urlsplit(base_url)
    if url.scheme == "http" and (new_key or not same_address) and not _local_provider(url.hostname or ""):
        raise ServiceError(422, "PROVIDER_HTTPS_REQUIRED", "远端模型服务的 Base URL 请使用 HTTPS。")

    model = current.model if draft.model is None else draft.model.strip()
    if require_model and not model:
        raise ServiceError(422, "PROVIDER_MODEL_REQUIRED", "请选择或填写模型 ID。")
    protocol = current.protocol if draft.protocol is None else draft.protocol.strip()
    voice = current.voice if draft.voice is None else draft.voice.strip()
    if default_protocol := _SPEECH_PROTOCOLS.get(capability):
        protocol = protocol or default_protocol
        if protocol not in (default_protocol, "openai_audio"):
            raise ServiceError(422, "INVALID_PROVIDER_PROTOCOL", "请选择该语音服务支持的接口协议。")
    return ModelConfig(base_url=base_url, api_key=key, model=model, protocol=protocol, voice=voice)


def _local_provider(hostname: str) -> bool:
    if hostname in {"localhost", "host.docker.internal"}:
        return True
    try:
        return ip_address(hostname).is_loopback
    except ValueError:
        return False


def _record_embedding_signature(connection: sqlite3.Connection, settings: Settings) -> None:
    connection.execute(
        "INSERT INTO metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (EMBEDDING_SIGNATURE_KEY, settings.embedding_signature),
    )


class ModelProfiles:
    """Persist administrator overrides and publish one configuration per request."""

    def __init__(self, database: Database, defaults: Settings, transport: CloudProviders):
        self.database = database
        self.defaults = defaults
        self.transport = transport
        self._key_file = database.path.with_name("model-profiles.key")
        self._lock = Lock()
        self._reindex_lock = Lock()
        self._active = self._runtime(defaults, {})

    def _client(self, settings: Settings) -> CloudProviders:
        if not isinstance(self.transport, CloudProviders):
            return self.transport
        return CloudProviders(settings.chat, settings.embedding, settings.asr, settings.tts, client=self.transport.client)

    def _runtime(self, settings: Settings, revisions: dict[str, int]) -> ActiveModels:
        cloud = self._client(settings)
        knowledge = Knowledge(
            self.database, cloud, settings.embedding_signature, settings.rag_min_score,
            reindex_lock=self._reindex_lock,
        )
        return ActiveModels(settings, cloud, knowledge, revisions)

    def _cipher(self, *, create: bool = False) -> Fernet:
        try:
            if create and not self._key_file.exists():
                temporary = NamedTemporaryFile(dir=self._key_file.parent, delete=False, prefix="model-key-", suffix=".key")
                path = Path(temporary.name)
                try:
                    with temporary:
                        temporary.write(Fernet.generate_key())
                        temporary.flush()
                        os.fsync(temporary.fileno())
                    path.replace(self._key_file)
                finally:
                    path.unlink(missing_ok=True)
            return Fernet(self._key_file.read_bytes())
        except (OSError, ValueError):
            raise ServiceError(503, "MODEL_SETTINGS_KEY_UNAVAILABLE", "本机模型配置加密文件不可用，请检查数据目录。") from None

    def initialize(self) -> ActiveModels:
        with self._lock:
            profiles = {}
            revisions = {}
            with self.database.write() as connection:
                rows = connection.execute("SELECT * FROM model_profiles").fetchall()
                if rows:
                    cipher = self._cipher()
                    for row in rows:
                        try:
                            key = cipher.decrypt(row["encrypted_key"]).decode()
                        except (InvalidToken, UnicodeError):
                            raise ServiceError(503, "MODEL_SETTINGS_KEY_UNAVAILABLE", "本机模型配置解密失败，请检查数据目录中的加密文件。") from None
                        capability = row["capability"]
                        profiles[capability] = ModelConfig(row["base_url"], key, row["model"], row["protocol"], row["voice"])
                        revisions[capability] = row["revision"]
                settings = replace(self.defaults, **profiles)
                _record_embedding_signature(connection, settings)
            self._active = self._runtime(settings, revisions)
            return self._active

    def current(self) -> ActiveModels:
        with self._lock:
            return self._active

    def preview(self, capability: Capability, draft: ModelDraft | None, *, require_model: bool) -> CloudProviders:
        active = self.current()
        if draft is None:
            return active.cloud
        configuration = _resolved_config(capability, getattr(active.settings, capability), draft, require_model=require_model)
        return self._client(replace(active.settings, **{capability: configuration}))

    def save(self, capability: Capability, draft: ModelUpdate) -> dict:
        with self._lock:
            active = self._active
            with self.database.write() as connection:
                row = connection.execute("SELECT revision FROM model_profiles WHERE capability = ?", (capability,)).fetchone()
                if (row["revision"] if row else 0) != draft.revision or active.revisions.get(capability, 0) != draft.revision:
                    raise ServiceError(409, "EDIT_CONFLICT", "模型配置已更新，请刷新后重新编辑。")
                configuration = _resolved_config(capability, getattr(active.settings, capability), draft, require_model=True)
                cipher = self._cipher(create=not connection.execute("SELECT 1 FROM model_profiles LIMIT 1").fetchone())
                revision = draft.revision + 1
                connection.execute(
                    """INSERT INTO model_profiles (capability,base_url,encrypted_key,model,protocol,voice,revision)
                       VALUES (?,?,?,?,?,?,?) ON CONFLICT(capability) DO UPDATE SET
                       base_url=excluded.base_url, encrypted_key=excluded.encrypted_key, model=excluded.model,
                       protocol=excluded.protocol, voice=excluded.voice, revision=excluded.revision""",
                    (capability, configuration.base_url, cipher.encrypt(configuration.api_key.encode()),
                     configuration.model, configuration.protocol, configuration.voice, revision),
                )
                settings = replace(active.settings, **{capability: configuration})
                if capability == "embedding":
                    _record_embedding_signature(connection, settings)
                updated = self._runtime(settings, active.revisions | {capability: revision})
            self._active = updated
            return updated.describe(capability)
