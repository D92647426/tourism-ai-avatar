import io
import shutil
import subprocess
import unittest
import wave

from backend.audio import AudioError, normalize_audio


def recording(frames=1600, rate=16000, channels=1, sample=b"\x80\x08"):
    out = io.BytesIO()
    with wave.open(out, "wb") as f:
        f.setparams((channels, 2, rate, 0, "NONE", "not compressed"))
        f.writeframes((sample * channels + b"\x00\x00" * channels) * (frames // 2))
    return out.getvalue()


class AudioTests(unittest.TestCase):
    def test_size_and_invalid_format(self):
        for data, code, status in [
            (bytes(10 * 1024**2 + 1), "AUDIO_TOO_LARGE", 413),
            (b"bad file", "INVALID_AUDIO", 422),
        ]:
            with self.assertRaises(AudioError) as ctx:
                normalize_audio(data)
            self.assertEqual((ctx.exception.code, ctx.exception.status), (code, status))

    @unittest.skipUnless(shutil.which("ffmpeg"), "requires ffmpeg")
    def test_limits_and_silence(self):
        for data, code in [
            (recording(480002), "AUDIO_TOO_LONG"),
            (recording(sample=b"\0\0"), "AUDIO_SILENT"),
            (b"RIFF0000WAVEbad", "INVALID_AUDIO"),
        ]:
            with self.assertRaises(AudioError) as ctx:
                normalize_audio(data)
            self.assertEqual(ctx.exception.code, code)
        self.assertTrue(normalize_audio(recording(480000)))

    @unittest.skipUnless(shutil.which("ffmpeg"), "requires ffmpeg")
    def test_browser_recording_formats(self):
        import tempfile
        from pathlib import Path

        source = recording(rate=48000, frames=24000, channels=2)
        with tempfile.TemporaryDirectory() as directory:
            for ext, codec in [("wav", "pcm_s16le"), ("m4a", "aac"), ("webm", "libopus")]:
                with self.subTest(ext=ext):
                    target = Path(directory, f"recording.{ext}")
                    subprocess.run(
                        [
                            "ffmpeg",
                            "-loglevel",
                            "error",
                            "-i",
                            "pipe:0",
                            "-c:a",
                            codec,
                            str(target),
                        ],
                        input=source,
                        check=True,
                    )
                    with wave.open(io.BytesIO(normalize_audio(target.read_bytes()))) as f:
                        self.assertEqual(
                            (f.getframerate(), f.getnchannels(), f.getsampwidth()), (16000, 1, 2)
                        )
                        self.assertGreater(f.getnframes(), 7000)
