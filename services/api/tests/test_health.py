from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health() -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "izdar-api"}


def test_no_fake_ingestion_endpoint() -> None:
    response = client.post("/ingest")
    assert response.status_code == 404
