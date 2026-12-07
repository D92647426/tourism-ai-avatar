"""Exercise a demo installation over HTTP, including the configured cloud APIs."""

import argparse
import io
import json
import wave
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4


MOBILE = "/api/v1/mobile"


def request(base_url: str, path: str, *, payload: dict | None = None, audio: bytes | None = None) -> bytes:
    if not path.startswith("/") or path.startswith("//"):
        raise ValueError("服务返回了无效的同源路径。")
    body = None
    headers = {}
    if audio is not None:
        boundary = uuid4().hex
        headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
        header = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording"\r\n'
                  "Content-Type: application/octet-stream\r\n\r\n")
        body = header.encode() + audio + f"\r\n--{boundary}--\r\n".encode()
    elif payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    try:
        with urlopen(Request(base_url + path, data=body, headers=headers), timeout=100) as response:
            return response.read()
    except HTTPError as error:
        try:
            detail = json.load(error)
            reason = f"{detail['code']} {detail['message']}"
        except (ValueError, TypeError, KeyError):
            reason = "服务未返回标准的 JSON 错误。"
        raise RuntimeError(f"{path} 返回 HTTP {error.code}，{reason}") from None


def require(condition: bool, step: str) -> None:
    if not condition:
        raise RuntimeError(step)


def verify_wav(data: bytes) -> None:
    with wave.open(io.BytesIO(data)) as wav:
        require(wav.getnframes() > 0 and bool(wav.readframes(1)), "语音接口返回了空的 WAV 音频。")


def smoke(base_url: str, sample: Path | None) -> None:
    require(json.loads(request(base_url, "/healthz"))["status"] == "ok", "健康检查失败。")
    location = {"latitude": 39.8754, "longitude": 116.4753, "coordinate_system": "WGS84", "accuracy_m": 10}
    match = json.loads(request(base_url, MOBILE + "/geofences/match", payload=location))
    require(match == {"status": "matched", "point_id": "demo-pavilion"}, "请使用未修改的示例展亭坐标进行验收。")
    point = match["point_id"]
    narration = json.loads(request(base_url, MOBILE + f"/points/{point}/narration"))
    verify_wav(request(base_url, narration["audio_url"]))
    print("定点讲解通过，云 TTS 返回可读 WAV。")

    if sample is None:
        recording = request(base_url, MOBILE + "/speech/synthesize", payload={"text": "从示例展亭怎么去花园？"})
        verify_wav(recording)
    else:
        recording = sample.read_bytes()
    transcript = json.loads(request(base_url, MOBILE + "/speech/transcriptions", audio=recording))["text"]
    require(bool(transcript.strip()), "云 ASR 未识别出文本。")
    answer = json.loads(request(base_url, MOBILE + "/chat", payload={"message": transcript, "point_id": point}))
    require(answer["status"] == "answered" and bool(answer["sources"]), "录音问题没有取得带出处的回答。")
    verify_wav(request(base_url, MOBILE + "/speech/synthesize", payload={"text": answer["reply"]}))
    print("语音问答通过，ASR、知识检索、回答出处和云 TTS 均有结果。")

    for question, status in (("示例花园的成人门票多少钱？", "no_answer"), ("请写一段快速排序程序", "out_of_scope")):
        result = json.loads(request(base_url, MOBILE + "/chat", payload={"message": question}))
        require(result["status"] == status and result["sources"] == [], f"问答范围验收失败，预期 {status}，实际 {result['status']}。")
    print("资料不足和非旅游问题验收通过。")


def main() -> None:
    parser = argparse.ArgumentParser(description="验收预置数字人导览场景。运行会使用已配置的云 API。")
    parser.add_argument("--base-url", default="http://127.0.0.1:8000", help="服务端地址")
    parser.add_argument("--recording", type=Path, help="询问展亭到花园路线的 WAV、M4A 或 WebM。省略时使用云 TTS 合成测试问题。")
    options = parser.parse_args()
    try:
        smoke(options.base_url.rstrip("/"), options.recording)
    except (OSError, URLError, ValueError, KeyError, RuntimeError, wave.Error) as error:
        parser.exit(1, f"验收未通过。{error}\n")


if __name__ == "__main__":
    main()
