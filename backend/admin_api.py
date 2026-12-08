from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Request, Response

from .auth import AdminSessions
from .errors import ServiceError, provider_explanation
from .guide import Guide
from .model_profiles import CAPABILITIES, Capability, ModelDraft, ModelProfiles, ModelUpdate
from .models import DocumentInput, DocumentUpdate, Login, NarrationInput, PointInput, PointUpdate, ResourceId
from .providers import ProviderError
from .settings import Settings


VOICE_PROBE = Path(__file__).with_name("data") / "voice-probe.wav"


def _allow_key_input(request: Request, draft: ModelDraft | None) -> None:
    if draft is not None and draft.api_key and draft.api_key.get_secret_value().strip():
        if request.url.scheme != "https" and request.url.hostname not in {"localhost", "127.0.0.1", "::1"}:
            raise ServiceError(403, "PROVIDER_SECURE_TRANSPORT_REQUIRED", "输入新的 API Key 时，请打开本机管理地址或使用 HTTPS。")


def _provider_error(error: ProviderError) -> ServiceError:
    if error.kind == "models_unavailable":
        return ServiceError(502, "MODEL_LIST_UNAVAILABLE", "该服务未提供模型列表，请手动输入模型 ID 后测试连接。")
    return ServiceError(503, "PROVIDER_UNAVAILABLE", provider_explanation(error.kind))


def admin_router(settings: Settings, guide: Guide, models: ModelProfiles) -> APIRouter:
    router = APIRouter(prefix="/api/v1/admin", tags=["admin"])
    sessions = AdminSessions(settings.admin_username, settings.admin_password)

    def require_admin(authorization: Annotated[str | None, Header()] = None) -> bytes:
        return sessions.require(authorization)

    protected = APIRouter(dependencies=[Depends(require_admin)])

    @router.post("/auth/login")
    def login(credentials: Login) -> dict:
        return sessions.login(credentials.username, credentials.password)

    @protected.delete("/auth/session", status_code=204)
    def logout(session: Annotated[bytes, Depends(require_admin)]) -> Response:
        sessions.revoke(session)
        return Response(status_code=204)

    @protected.get("/points")
    def list_points() -> dict:
        return {"items": guide.admin_points()}

    @protected.post("/points", status_code=201)
    def create_point(point: PointInput) -> dict:
        return guide.create_point(point)

    @protected.get("/points/{point_id}")
    def point_details(point_id: ResourceId) -> dict:
        return guide.admin_point(point_id)

    @protected.put("/points/{point_id}")
    def update_point(point_id: ResourceId, point: PointUpdate) -> dict:
        return guide.update_point(point_id, point)

    @protected.put("/points/{point_id}/narration")
    def save_narration(point_id: ResourceId, narration: NarrationInput) -> dict:
        return guide.save_narration(point_id, narration)

    @protected.get("/knowledge/documents")
    def list_documents() -> dict:
        return {"items": models.current().knowledge.list_documents()}

    @protected.post("/knowledge/documents", status_code=201)
    def create_document(document: DocumentInput) -> dict:
        return models.current().knowledge.save(document)

    @protected.get("/knowledge/documents/{document_id}")
    def document_details(document_id: ResourceId) -> dict:
        return models.current().knowledge.get_document(document_id)

    @protected.put("/knowledge/documents/{document_id}")
    def update_document(document_id: ResourceId, document: DocumentUpdate) -> dict:
        return models.current().knowledge.save(document, document_id)

    @protected.delete("/knowledge/documents/{document_id}", status_code=204)
    def delete_document(document_id: ResourceId) -> Response:
        models.current().knowledge.delete(document_id)
        return Response(status_code=204)

    @protected.post("/knowledge/reindex")
    def reindex_knowledge() -> dict[str, int]:
        return {"indexed": models.current().knowledge.reindex()}

    @protected.get("/providers")
    def providers() -> dict:
        active = models.current()
        return {
            "providers": [active.describe(capability) for capability in CAPABILITIES],
            "index": active.knowledge.index_status(),
        }

    @protected.put("/providers/{capability}")
    def save_provider(request: Request, capability: Capability, draft: ModelUpdate) -> dict:
        _allow_key_input(request, draft)
        return models.save(capability, draft)

    @protected.post("/providers/{capability}/models")
    def provider_models(request: Request, capability: Capability, draft: ModelDraft | None = None) -> dict:
        _allow_key_input(request, draft)
        try:
            items = models.preview(capability, draft, require_model=False).list_models(capability)
        except ProviderError as error:
            raise _provider_error(error) from None
        return {"items": [{"id": model} for model in items]}

    @protected.post("/providers/{capability}/check")
    def check_provider(request: Request, capability: Capability, draft: ModelDraft | None = None) -> dict:
        _allow_key_input(request, draft)
        catalog_only = draft is not None and not (draft.model or "").strip()
        cloud = models.preview(capability, draft, require_model=not catalog_only)
        try:
            if catalog_only:
                cloud.list_models(capability)
                return {"capability": capability, "ok": True, "mode": "catalog"}
            if capability == "chat":
                if cloud.complete('用 JSON 回复 {"ok":true}。', "检查连接").get("ok") is not True:
                    raise ProviderError("chat", "invalid_response")
            elif capability == "embedding":
                cloud.embed(["示例景区"])
            elif capability == "asr":
                cloud.transcribe(VOICE_PROBE.read_bytes())
            else:
                cloud.synthesize("欢迎使用旅游助手。")
        except ProviderError as error:
            raise _provider_error(error) from None
        return {"capability": capability, "ok": True}

    router.include_router(protected)
    return router
