"""A local clock correction must never leave a permanently unverifiable import."""

from datetime import datetime, timedelta, timezone

import pytest

from acceptance_helpers import csv_body, database_state, post_csv, telemetry
from app import main as handlers
from test_numeric_policy import post_xlsx
from test_persistence import auth

WHEN = datetime(2026, 10, 12, 3, 4, tzinfo=timezone.utc)
ROUTE = "/api/v1/imports/telemetry"


def post(client, headers, site, kind):
    rows = [("new", "s1", "2026-10-01T10:00:00Z", "5.1")]
    if kind == "xlsx":
        return post_xlsx(client, headers, site, "5.1")
    if kind == "telemetry":
        body = telemetry(site, rows, external_batch_id="synthetic-new")
        return client.post(ROUTE, headers=headers, json=body)
    return post_csv(client, headers, site, "second.csv", csv_body("PLANTA", rows))


@pytest.mark.parametrize("kind", ["csv", "xlsx", "telemetry"])
def test_rollback_never_commits_a_snapshot_bound_to_a_later_import(workspace, monkeypatch, kind):
    client, factory, site, _ = workspace
    headers = auth(client, "engineer-a@test.invalid")
    monkeypatch.setattr(handlers, "import_moment", lambda: WHEN)
    rows = [(str(i), "s1", f"2026-09-30T{i:02d}:00:00Z", "5.1") for i in range(24)]
    body = telemetry(site, rows, external_batch_id="synthetic-first")
    first = client.post(ROUTE, headers=headers, json=body)
    assert first.status_code == 201, first.text
    assert first.json()["integrity"]["status"] == "verified"
    before = database_state(factory)

    monkeypatch.setattr(handlers, "import_moment", lambda: WHEN - timedelta(milliseconds=1))
    # A repeat delivery of the exact batch is a read of an existing snapshot.
    replay = client.post(ROUTE, headers=headers, json=body)
    assert replay.status_code == 200 and replay.json()["id"] == first.json()["id"]
    rejected = post(client, headers, site, kind)
    assert rejected.status_code == 409, rejected.json().get("integrity")
    assert "clock" in rejected.json()["detail"]
    assert database_state(factory) == before

    # Ties are permitted by the frozen history check. Do not invent a timestamp
    # or strand an external batch ID when the first attempt is refused.
    monkeypatch.setattr(handlers, "import_moment", lambda: WHEN)
    accepted = post(client, headers, site, kind)
    assert accepted.status_code == 201, accepted.text
    result = accepted.json()
    assert result["integrity"]["status"] == "verified"
    stored = client.get(f"/api/v1/imports/{result['id']}/integrity", headers=headers)
    assert stored.json()["checks"]["history_binding"] is True


def test_rollback_does_not_block_an_unrelated_source(workspace, monkeypatch):
    client, _, site, _ = workspace
    headers = auth(client, "engineer-a@test.invalid")
    monkeypatch.setattr(handlers, "import_moment", lambda: WHEN)
    first = post(client, headers, site, "csv")
    assert first.status_code == 201

    monkeypatch.setattr(handlers, "import_moment", lambda: WHEN - timedelta(hours=1))
    other = csv_body("PLANTA", [("other", "S2", "2026-10-01T10:00:00Z", "2")])
    accepted = post_csv(client, headers, site, "unrelated.csv", other)
    assert accepted.status_code == 201
    assert accepted.json()["integrity"]["status"] == "verified"
