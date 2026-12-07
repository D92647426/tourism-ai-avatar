class ServiceError(Exception):
    """A public API failure with a stable code and a display-ready message."""

    def __init__(self, status: int, code: str, message: str):
        self.status = status
        self.code = code
        self.message = message
        super().__init__(code)


def provider_explanation(kind: str) -> str:
    return {
        "auth": "请检查 API Key、工作空间和模型权限。",
        "rate_limit": "云服务已限流或额度暂不可用。",
        "timeout": "云服务响应超时，请稍后重试。",
        "configuration": "请检查 Base URL、模型和接口协议。",
        "invalid_response": "云服务返回的格式或内容不符合接口约定。",
    }.get(kind, "云服务暂不可用，请稍后重试。")
