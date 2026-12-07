import unittest

from fastapi.testclient import TestClient

from backend.main import app


class HealthEndpointTests(unittest.TestCase):
    def test_health_returns_ok_for_mobile_connectivity_check(self) -> None:
        with TestClient(app) as client:
            response = client.get("/healthz")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})
