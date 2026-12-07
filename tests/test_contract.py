import unittest
from pathlib import Path

import yaml

from backend.main import app


class MobileContractTests(unittest.TestCase):
    def test_all_public_operations_match_the_shared_contract(self):
        specification_path = Path(__file__).resolve().parents[1] / "contracts" / "mobile-v1.openapi.yaml"
        specification = yaml.safe_load(specification_path.read_text(encoding="utf-8"))
        expected = {
            (path, method, operation["operationId"])
            for path, methods in specification["paths"].items()
            for method, operation in methods.items()
        }
        actual = {
            (path, method, operation["operationId"])
            for path, methods in app.openapi()["paths"].items()
            if path == "/healthz" or path.startswith("/api/v1/mobile/")
            for method, operation in methods.items()
        }
        self.assertSetEqual(actual, expected)
