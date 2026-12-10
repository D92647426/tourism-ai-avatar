import importlib.util
import json
import unittest
import wave
from pathlib import Path
from tempfile import TemporaryDirectory

from openapi_schema_validator import OAS30Validator
import yaml

REPO = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "bjut_tour", REPO / "extras" / "bjut-campus-tour" / "tour.py"
)
tour = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tour)


class BjutCampusTourTest(unittest.TestCase):
    def setUp(self):
        self.pack = tour.load_pack()

    def test_route_and_sources(self):
        self.assertEqual([s["name"] for s in self.pack["stops"]],
                         ["西门", "逸夫图书馆", "月亮湖", "奥林匹克体育馆"])
        self.assertTrue(all("map" in s["source_ids"] for s in self.pack["stops"]))
        self.assertTrue(all("latitude" not in s and "longitude" not in s
                            for s in self.pack["stops"]))

    def test_reject_duplicate_id(self):
        self.pack["stops"].append(self.pack["stops"][0])
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "bad.json"
            path.write_text(json.dumps(self.pack), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "duplicate"):
                tour.load_pack(path)

    def test_mobile_samples_match_contract(self):
        doc = yaml.safe_load((REPO / "contracts" / "mobile-v1.openapi.yaml").read_text(encoding="utf-8"))
        paths = doc["paths"]
        examples = tour.export_mobile(self.pack)
        for route, samples in (
            ("/api/v1/mobile/points", [examples["points"]]),
            ("/api/v1/mobile/points/{point_id}/narration", examples["narrations"].values()),
        ):
            schema = paths[route]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
            validator = OAS30Validator(doc).evolve(schema=schema)
            for sample in samples:
                validator.validate(sample)
        self.assertTrue(all(s["audio_url"] is None for s in examples["narrations"].values()))

    def test_web_works_with_or_without_audio(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            audio = root / "clips"
            audio.mkdir()
            key = self.pack["stops"][0]["id"]
            name = f"{key}.wav"
            with wave.open(str(audio / name), "wb") as wav:
                wav.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
                wav.writeframes(b"\x01\x00" * 8000)
            tour.build_web(self.pack, root / "web", audio)
            page = (root / "web" / "index.html").read_text(encoding="utf-8")
            self.assertEqual(page.count("<audio "), 1)
            self.assertEqual(page.count("尚未合成音频"), 3)
            self.assertIn("奥林匹克体育馆", page)
            self.assertEqual((root / "web" / "audio" / name).read_bytes(),
                             (audio / name).read_bytes())
            (audio / name).unlink()
            tour.build_web(self.pack, root / "web", audio)
            self.assertFalse((root / "web" / "audio" / name).exists())
