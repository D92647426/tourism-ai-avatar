import os
from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path

from .providers import ModelConfig


def _secret(name: str) -> str:
    if filename := os.environ.get(f"{name}_FILE"):
        try:
            value = Path(filename).read_text(encoding="utf-8-sig")
        except FileNotFoundError:
            return os.environ.get(name, "")
        except OSError:
            raise RuntimeError(f"无法加载 {name}_FILE 指定的运行时凭据。") from None
        return value.rstrip("\r\n")
    return os.environ.get(name, "")


def _model(prefix: str, model: str, protocol: str = "", voice: str = "") -> ModelConfig:
    return ModelConfig(
        base_url=os.environ.get(f"{prefix}_BASE_URL", "").strip().rstrip("/"),
        api_key=_secret(f"{prefix}_API_KEY").strip(),
        model=os.environ.get(f"{prefix}_MODEL", model).strip(),
        protocol=os.environ.get(f"{prefix}_PROTOCOL", protocol).strip(),
        voice=os.environ.get(f"{prefix}_VOICE", voice).strip(),
    )


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    admin_username: str = "admin"
    admin_password: str = field(default="", repr=False)
    chat: ModelConfig = field(default_factory=ModelConfig)
    embedding: ModelConfig = field(default_factory=ModelConfig)
    asr: ModelConfig = field(default_factory=ModelConfig)
    tts: ModelConfig = field(default_factory=ModelConfig)
    demo_data: bool = True
    rag_min_score: float = 0.42

    @classmethod
    def from_env(cls) -> "Settings":
        score = float(os.environ.get("RAG_MIN_SCORE", "0.42"))
        if not 0 <= score <= 1:
            raise ValueError("RAG_MIN_SCORE 必须在 0 和 1 之间。")
        return cls(
            data_dir=Path(os.environ.get("APP_DATA_DIR", ".local")),
            admin_username=os.environ.get("APP_ADMIN_USERNAME", "admin").strip(),
            admin_password=_secret("APP_ADMIN_PASSWORD"),
            chat=_model("CHAT", "qwen-plus"),
            embedding=_model("EMBEDDING", "text-embedding-v4"),
            asr=_model("ASR", "qwen3-asr-flash", "dashscope_chat"),
            tts=_model("TTS", "qwen-audio-3.1-tts-flash", "dashscope_tts", "longanhuan_v3.1"),
            demo_data=os.environ.get("APP_DEMO_DATA", "true").strip().lower() not in {"false", "0", "no"},
            rag_min_score=score,
        )

    @property
    def embedding_signature(self) -> str:
        identity = f"{self.embedding.base_url.rstrip('/')}\n{self.embedding.model}"
        return sha256(identity.encode()).hexdigest()
