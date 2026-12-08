from collections.abc import AsyncGenerator

from fastapi import APIRouter, Request, Response
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from .audio import MAX_UPLOAD_BYTES, AudioError, normalize_audio
from .errors import ServiceError, provider_explanation
from .guide import Guide
from .model_profiles import ModelProfiles
from .models import ChatInput, Location, ResourceId, SynthesisInput
from .providers import CloudProviders, ProviderError
from .rag import ask


MAX_MULTIPART_BYTES = MAX_UPLOAD_BYTES + 16 * 1024
TRANSCRIPTION_BODY = {
    "requestBody": {
        "required": True,
        "content": {"multipart/form-data": {"schema": {
            "type": "object", "required": ["file"], "properties": {"file": {"type": "string", "format": "binary"}},
        }}},
    },
}
WAV_RESPONSE = {200: {"content": {"audio/wav": {"schema": {"type": "string", "format": "binary"}}}}}


def _speech_failure(error: ProviderError) -> ServiceError:
    return ServiceError(503, "SPEECH_UNAVAILABLE", provider_explanation(error.kind))


def _wav(cloud: CloudProviders, text: str) -> Response:
    try:
        data = cloud.synthesize(text)
    except ProviderError as error:
        raise _speech_failure(error) from None
    return Response(data, media_type="audio/wav", headers={"Cache-Control": "no-store"})


async def _bounded_body(request: Request) -> AsyncGenerator[bytes, None]:
    received = 0
    async for chunk in request.stream():
        received += len(chunk)
        if received > MAX_MULTIPART_BYTES:
            raise AudioError("AUDIO_TOO_LARGE", "录音大小超过 10 MiB。", 413)
        yield chunk


async def _audio_from_upload(request: Request) -> bytes:
    if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "multipart/form-data":
        raise ServiceError(415, "UNSUPPORTED_MEDIA_TYPE", "请使用 multipart/form-data 上传录音文件。")
    parser = MultiPartParser(request.headers, _bounded_body(request), max_files=1, max_fields=0)
    try:
        form = await parser.parse()
    except MultiPartException:
        raise ServiceError(422, "INVALID_REQUEST", "请在 file 字段提交一条录音。") from None
    try:
        upload = form.get("file")
        if not isinstance(upload, UploadFile):
            raise ServiceError(422, "INVALID_REQUEST", "请在 file 字段提交一条录音。")
        return await upload.read(MAX_UPLOAD_BYTES + 1)
    finally:
        await form.close()


def mobile_router(guide: Guide, models: ModelProfiles) -> APIRouter:
    router = APIRouter(prefix="/api/v1/mobile", tags=["mobile"])

    @router.get("/points", operation_id="listPoints")
    def list_points() -> dict:
        return {"items": guide.public_points()}

    @router.post("/geofences/match", operation_id="matchGeofence")
    def match_geofence(location: Location) -> dict:
        return guide.match(location)

    @router.get("/points/{point_id}/narration", operation_id="getNarration")
    def get_narration(point_id: ResourceId) -> dict:
        return guide.public_narration(point_id)

    @router.get(
        "/points/{point_id}/narration/audio", operation_id="getNarrationAudio",
        response_class=Response, responses=WAV_RESPONSE,
    )
    def get_narration_audio(point_id: ResourceId) -> Response:
        return _wav(models.current().cloud, guide.public_narration(point_id)["text"])

    @router.post("/speech/transcriptions", operation_id="transcribeSpeech", openapi_extra=TRANSCRIPTION_BODY)
    async def transcribe(request: Request) -> dict[str, str]:
        cloud = models.current().cloud
        data = await _audio_from_upload(request)
        wav = await run_in_threadpool(normalize_audio, data)
        try:
            text = await run_in_threadpool(cloud.transcribe, wav)
        except ProviderError as error:
            raise _speech_failure(error) from None
        return {"text": text}

    @router.post("/speech/synthesize", operation_id="synthesizeSpeech", response_class=Response, responses=WAV_RESPONSE)
    def synthesize(request: SynthesisInput) -> Response:
        return _wav(models.current().cloud, request.text)

    @router.post("/chat", operation_id="askGuide")
    def chat(question: ChatInput) -> dict:
        active = models.current()
        point_name = guide.public_point_name(question.point_id) if question.point_id else None
        return ask(active.cloud, active.knowledge, question.message, question.point_id, point_name)

    return router
