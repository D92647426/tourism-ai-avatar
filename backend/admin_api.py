from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Response

from .auth import AdminSessions
from .errors import ServiceError, provider_explanation
from .guide import Guide
from .knowledge import Knowledge
from .models import DocumentInput, DocumentUpdate, Login, NarrationInput, PointInput, PointUpdate, ResourceId
from .providers import CloudProviders, ProviderError
from .settings import Settings


VOICE_PROBE = Path(__file__).with_name("data") / "voice-probe.wav"
Capability = Literal["chat", "embedding", "asr", "tts"]


def admin_router(settings: Settings, guide: Guide, knowledge: Knowledge, cloud: CloudProviders) -> APIRouter:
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
        return {"items": knowledge.list_documents()}

    @protected.post("/knowledge/documents", status_code=201)
    def create_document(document: DocumentInput) -> dict:
        return knowledge.save(document)

    @protected.get("/knowledge/documents/{document_id}")
    def document_details(document_id: ResourceId) -> dict:
        return knowledge.get_document(document_id)

    @protected.put("/knowledge/documents/{document_id}")
    def update_document(document_id: ResourceId, document: DocumentUpdate) -> dict:
        return knowledge.save(document, document_id)

    @protected.delete("/knowledge/documents/{document_id}", status_code=204)
    def delete_document(document_id: ResourceId) -> Response:
        knowledge.delete(document_id)
        return Response(status_code=204)

    @protected.post("/knowledge/reindex")
    def reindex_knowledge() -> dict[str, int]:
        return {"indexed": knowledge.reindex()}

    @protected.get("/providers")
    def providers() -> dict:
        return {
            "providers": [
                {"name": name, "configured": config.configured, "model": config.model}
                for name, config in (("chat", settings.chat), ("embedding", settings.embedding), ("asr", settings.asr), ("tts", settings.tts))
            ],
            "index": knowledge.index_status(),
        }

    @protected.post("/providers/{capability}/check")
    def check_provider(capability: Capability) -> dict:
        try:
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
            raise ServiceError(503, "PROVIDER_UNAVAILABLE", provider_explanation(error.kind)) from None
        return {"capability": capability, "ok": True}

    router.include_router(protected)
    return router
