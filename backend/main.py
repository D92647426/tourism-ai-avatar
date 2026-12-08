import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from time import perf_counter
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from .admin_api import admin_router
from .audio import AudioError
from .db import Database
from .errors import ServiceError
from .guide import Guide
from .mobile_api import mobile_router
from .model_profiles import ActiveModels, ModelProfiles
from .providers import CloudProviders
from .settings import Settings


LOGGER = logging.getLogger("uvicorn.error")


def create_app(settings: Settings | None = None, providers: CloudProviders | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    database = Database(settings.data_dir)
    cloud = providers or CloudProviders(settings.chat, settings.embedding, settings.asr, settings.tts)
    guide = Guide(database)
    models = ModelProfiles(database, settings, cloud)

    async def index_demo_material(active: ActiveModels) -> None:
        try:
            await run_in_threadpool(active.knowledge.reindex, pending_only=True)
        except ServiceError as error:
            LOGGER.warning("Initial knowledge indexing incomplete: %s", error.code)

    @asynccontextmanager
    async def lifespan(_application: FastAPI):
        initialization = None
        try:
            await run_in_threadpool(database.initialize, settings.demo_data)
            active = await run_in_threadpool(models.initialize)
            if active.settings.embedding.configured:
                initialization = asyncio.create_task(index_demo_material(active))
            yield
        finally:
            if initialization is not None:
                await initialization
            if providers is None:
                await run_in_threadpool(cloud.close)

    application = FastAPI(title="数字人旅游助手", version="0.2.0", lifespan=lifespan)

    @application.middleware("http")
    async def trace_request(request: Request, call_next) -> Response:
        request_id = uuid4().hex
        start = perf_counter()
        response = await call_next(request)
        response.headers["X-Request-ID"] = request_id
        if request.url.path.startswith("/api/v1/admin/"):
            response.headers["Cache-Control"] = "no-store"
        if request.url.path.startswith("/api/v1/"):
            LOGGER.info(
                "request_id=%s method=%s status=%d duration_ms=%.0f code=%s",
                request_id, request.method, response.status_code, (perf_counter() - start) * 1000,
                getattr(request.state, "error_code", "-"),
            )
        return response

    @application.exception_handler(ServiceError)
    @application.exception_handler(AudioError)
    async def service_error(request: Request, error: ServiceError | AudioError) -> JSONResponse:
        request.state.error_code = error.code
        return JSONResponse(status_code=error.status, content={"code": error.code, "message": error.message})

    @application.exception_handler(RequestValidationError)
    async def validation_error(request: Request, _error: RequestValidationError) -> JSONResponse:
        error = ServiceError(422, "INVALID_REQUEST", "请求参数不符合接口约定，请检查必填字段、格式或长度。")
        return await service_error(request, error)

    @application.get("/healthz", tags=["ops"], operation_id="getHealth")
    def get_health() -> dict[str, str]:
        """Report process liveness for local and mobile connectivity checks."""
        return {"status": "ok"}

    @application.get("/", include_in_schema=False)
    def redirect_to_admin() -> RedirectResponse:
        return RedirectResponse("/admin/")

    application.include_router(admin_router(settings, guide, models))
    application.include_router(mobile_router(guide, models))
    application.mount("/admin", StaticFiles(directory=Path(__file__).with_name("admin_web"), html=True), name="admin")
    return application


app = create_app()
