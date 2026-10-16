"""Reject oversized upload requests by Content-Length before multipart parsing."""

from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

# Routes whose body is a multipart file upload.
UPLOAD_ROUTES = frozenset({("POST", "/api/v1/imports"), ("POST", "/api/v1/validate")})
# Multipart boundaries, headers and form fields on top of the file bytes.
MULTIPART_OVERHEAD = 64 * 1024


class UploadSizeLimitMiddleware:
    """Answer 413 when the declared body exceeds the file limit plus multipart overhead.

    Only a declared Content-Length is checked; a chunked body without one is not
    bounded here, so the reverse proxy must enforce client_max_body_size.
    """

    def __init__(self, app: ASGIApp, max_body_bytes: int) -> None:
        self.app = app
        self.limit = max_body_bytes + MULTIPART_OVERHEAD

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and (scope["method"], scope["path"]) in UPLOAD_ROUTES:
            for name, value in scope["headers"]:
                if name == b"content-length":
                    try:
                        declared = int(value)
                    except ValueError:
                        declared = -1
                    if declared < 0 or declared > self.limit:
                        response = JSONResponse(
                            status_code=413, content={"detail": "Upload exceeds the size limit"}
                        )
                        await response(scope, receive, send)
                        return
                    break
        await self.app(scope, receive, send)
