"""Decode short browser recordings into the provider's mono PCM WAV format."""

import io
import subprocess
import sys
import tempfile
import wave
from array import array
from pathlib import Path

MAX_UPLOAD_BYTES = 10 * 1024**2
SAMPLE_RATE = 16000
MAX_FRAMES = SAMPLE_RATE * 30


class AudioError(Exception):
    def __init__(self, code: str, message: str, status: int):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def normalize_audio(data: bytes) -> bytes:
    if len(data) > MAX_UPLOAD_BYTES:
        raise AudioError("AUDIO_TOO_LARGE", "录音大小超过 10 MiB。", 413)
    if data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        demuxer = "wav"
    elif data[4:8] == b"ftyp":
        demuxer = "mov"
    elif data.startswith(b"\x1a\x45\xdf\xa3"):
        demuxer = "matroska"
    else:
        raise AudioError("INVALID_AUDIO", "请上传有效的 WAV、M4A 或 WebM 录音。", 422)

    # M4A files can put their sample table at the end and require seeking.
    with tempfile.TemporaryDirectory() as directory:
        source = Path(directory, "recording")
        source.write_bytes(data)
        command = [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-xerror",
            "-max_alloc",
            "67108864",
            "-threads",
            "1",
            "-protocol_whitelist",
            "file",
            "-f",
            demuxer,
            "-i",
            str(source),
            "-map",
            "0:a:0",
            "-threads",
            "1",
            "-filter_threads",
            "1",
            "-af",
            f"aresample={SAMPLE_RATE},atrim=end_sample={MAX_FRAMES + 1}",
            "-ac",
            "1",
            "-ar",
            str(SAMPLE_RATE),
            "-c:a",
            "pcm_s16le",
            "-f",
            "s16le",
            "-fs",
            str(2 * (MAX_FRAMES + 1)),
            "pipe:1",
        ]
        try:
            result = subprocess.run(
                command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=12, check=False
            )
        except OSError:
            raise AudioError("AUDIO_DECODER_UNAVAILABLE", "录音解码器不可用。", 503) from None
        except subprocess.TimeoutExpired:
            raise AudioError("INVALID_AUDIO", "录音解码超时，请重新录制。", 422) from None
    pcm = result.stdout
    if len(pcm) > 2 * MAX_FRAMES:
        raise AudioError("AUDIO_TOO_LONG", "单条录音最长为 30 秒。", 422)
    if result.returncode or not pcm or len(pcm) % 2:
        raise AudioError("INVALID_AUDIO", "无法解码录音，请重新录制。", 422)
    samples = array("h")
    samples.frombytes(pcm)
    if sys.byteorder != "little":
        samples.byteswap()
    if max(samples) - min(samples) < 64:
        raise AudioError("AUDIO_SILENT", "录音音量太低，请靠近麦克风重试。", 422)
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setparams((1, 2, SAMPLE_RATE, 0, "NONE", "not compressed"))
        wav.writeframes(pcm)
    return output.getvalue()
