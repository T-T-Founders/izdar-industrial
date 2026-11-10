"""Chunked uploads are cut off at the limit; tenant data is never cacheable."""

import asyncio

import pytest

from app.body_limit import DEFAULT_BODY_BYTES, MULTIPART_OVERHEAD, UploadSizeLimitMiddleware
from app.validation import MAX_BYTES
from test_integrity_state import post_rows
from test_persistence import auth

LIMIT = MAX_BYTES + MULTIPART_OVERHEAD
CHUNK = 64 * 1024


def drive(headers, chunks, path="/api/v1/imports", method="POST"):
    """Run the middleware around a probe app that reads the whole body; report what happened."""
    consumed = {"requests": 0, "bytes": 0, "finished": False}

    async def probe(scope, receive, send):
        while True:
            message = await receive()
            consumed["requests"] += 1
            if message["type"] == "http.disconnect":
                break  # cut off: the body did not arrive completely
            consumed["bytes"] += len(message.get("body", b""))
            if not message.get("more_body", False):
                consumed["finished"] = True
                break
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    sent = []
    pending = list(chunks)

    async def receive():
        body = pending.pop(0) if pending else b""
        return {"type": "http.request", "body": body, "more_body": bool(pending)}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "method": method,
        "path": path,
        "headers": [(k.encode(), v.encode()) for k, v in headers.items()],
    }
    asyncio.run(UploadSizeLimitMiddleware(probe, MAX_BYTES)(scope, receive, send))
    status = next(m["status"] for m in sent if m["type"] == "http.response.start")
    return status, consumed


def test_a_chunked_body_over_the_limit_is_cut_off_while_it_streams():
    chunks = [b"x" * CHUNK for _ in range((LIMIT // CHUNK) + 40)]  # far more than the limit
    status, consumed = drive({"transfer-encoding": "chunked"}, chunks)
    assert status == 413
    assert not consumed["finished"]
    assert consumed["bytes"] <= LIMIT  # nothing beyond the limit was handed to the parser
    assert consumed["requests"] < len(chunks)


def test_a_body_longer_than_its_declared_length_is_cut_off_too():
    chunks = [b"x" * CHUNK for _ in range((LIMIT // CHUNK) + 5)]
    status, consumed = drive({"content-length": "1000"}, chunks)
    assert status == 413 and not consumed["finished"]


@pytest.mark.parametrize("declared", ["-1", "abc", str(LIMIT + 1)])
def test_a_bad_or_oversized_declared_length_is_refused_unread(declared):
    status, consumed = drive({"content-length": declared}, [b"x"])
    assert status == 413 and consumed["requests"] == 0


def test_bodies_within_the_limit_pass_through():
    chunks = [b"x" * CHUNK for _ in range(4)]
    assert drive({"transfer-encoding": "chunked"}, chunks)[0] == 200
    small = [b"x" * 1024 for _ in range(8)]
    status, consumed = drive({"transfer-encoding": "chunked"}, small, path="/api/v1/auth/login")
    assert status == 200 and consumed["finished"]


@pytest.mark.parametrize(
    "path", ["/api/v1/auth/login", "/api/v1/auth/mfa/verify", "/api/v1/admin/users", "/x"]
)
def test_json_routes_are_bounded_before_any_handler(path):
    # Sign-in, MFA, administration and unknown routes read at most DEFAULT_BODY_BYTES.
    big = [b"x" * CHUNK for _ in range(40)]
    status, consumed = drive({"transfer-encoding": "chunked"}, big, path=path)
    assert status == 413 and not consumed["finished"]
    assert consumed["bytes"] <= DEFAULT_BODY_BYTES
    status, consumed = drive({"content-length": str(DEFAULT_BODY_BYTES + 1)}, [b"x"], path=path)
    assert status == 413 and consumed["requests"] == 0


def test_telemetry_is_bounded_at_the_package_limit():
    path = "/api/v1/imports/telemetry"
    status, _ = drive({"content-length": str(MAX_BYTES + 1)}, [b"x"], path=path)
    assert status == 413
    ok = [b"x" * CHUNK for _ in range(MAX_BYTES // CHUNK)]
    assert drive({"transfer-encoding": "chunked"}, ok, path=path)[0] == 200


def test_oversized_sign_in_through_the_application_is_refused(workspace):
    client, *_ = workspace
    response = client.post(
        "/api/v1/auth/login",
        headers={"Content-Type": "application/json"},
        content=b'{"email": "' + b"a" * (DEFAULT_BODY_BYTES + 10) + b'"}',
    )
    assert response.status_code == 413
    assert response.json() == {"detail": "Request body is too large"}


def test_chunked_upload_through_the_application_is_refused(workspace):
    client, _, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")

    def body():
        for _ in range((LIMIT // CHUNK) + 40):
            yield b"x" * CHUNK

    response = client.post(
        "/api/v1/imports",
        headers={**header, "Content-Type": "multipart/form-data; boundary=zz"},
        content=body(),
    )
    assert response.status_code == 413
    assert response.json() == {"detail": "Upload exceeds the size limit"}


# --- Cache-Control ----------------------------------------------------------------------------


def test_tenant_data_responses_are_never_cacheable(workspace):
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    report = post_rows(client, admin, site, ["1", "3"])
    identifier = report["id"]
    paths = [
        "/api/v1/imports",
        f"/api/v1/imports/{identifier}",
        f"/api/v1/imports/{identifier}/integrity",
        f"/api/v1/imports/{identifier}/evidence",
        f"/api/v1/imports/{identifier}/export",
        f"/api/v1/imports/{identifier}/export?format=csv",
        f"/api/v1/facilities/{site}/analytics",
        f"/api/v1/facilities/{site}/limits",
        "/api/v1/facilities",
        "/api/v1/audit",
        "/api/v1/audit/integrity",
        "/api/v1/admin/users",
        "/api/v1/auth/me",
    ]
    for path in paths:
        response = client.get(path, headers=admin)
        assert response.status_code == 200, (path, response.text)
        assert response.headers["cache-control"] == "no-store", path
    # Errors and refusals too: a 404 or 401 body is not for a shared cache either.
    assert client.get("/api/v1/imports/missing", headers=admin).headers["cache-control"] == (
        "no-store"
    )
    assert client.get("/api/v1/imports").headers["cache-control"] == "no-store"
    assert "cache-control" not in client.get("/health").headers
