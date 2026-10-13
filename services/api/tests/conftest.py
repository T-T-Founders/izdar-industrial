"""Opt in only the original v0.2 endpoint integration tests to synthetic mode."""

import pytest


@pytest.fixture(autouse=True)
def existing_demo_endpoints_only(request, monkeypatch):
    if request.node.name in ("test_endpoint_upload", "test_endpoint_reject_large_payload"):
        monkeypatch.setenv("IZDAR_ENABLE_PUBLIC_DEMO", "1")
