from fastapi import FastAPI

app = FastAPI(title="数字人旅游助手", version="0.1.0")


@app.get("/healthz", tags=["ops"], operation_id="getHealth")
def get_health() -> dict[str, str]:
    """Report process liveness for local and mobile connectivity checks."""
    return {"status": "ok"}
