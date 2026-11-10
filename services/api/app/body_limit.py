"""Bound every request body before any handler, parser or authentication runs.

File uploads may carry the file limit plus multipart overhead, the telemetry package the 2 MiB
JSON limit, and every other route (sign-in, MFA, corrections, limits, administration) a small
JSON body. A reverse proxy may enforce tighter limits; the application does not depend on one.
"""

from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

# Routes whose body is a multipart file upload.
UPLOAD_ROUTES = frozenset({("POST", "/api/v1/imports"), ("POST", "/api/v1/validate")})
# The JSON telemetry package (its handler also refuses more than the file limit).
TELEMETRY_ROUTE = ("POST", "/api/v1/imports/telemetry")
# Multipart boundaries, headers and form fields on top of the file bytes.
MULTIPART_OVERHEAD = 64 * 1024
# Every other route takes a small JSON document: the largest (100 facility limits, a correction
# with a 1,000-character reason) stays far below this.
DEFAULT_BODY_BYTES = 64 * 1024


class UploadSizeLimitMiddleware:
    """Answer 413 when a body exceeds the limit of its route.

    Two layers: a declared Content-Length is refused before anything is read, and the bytes
    actually received are counted, so a chunked body (no Content-Length) or one that lies about
    its length is cut off as soon as it crosses the limit - the parser has then seen at most the
    limit, not an unbounded stream.
    """

    def __init__(
        self, app: ASGIApp, max_body_bytes: int, default_body_bytes: int = DEFAULT_BODY_BYTES
    ) -> None:
        self.app = app
        self.upload_limit = max_body_bytes + MULTIPART_OVERHEAD
        self.telemetry_limit = max_body_bytes
        self.default_limit = default_body_bytes
        # Kept for callers that read the upload limit.
        self.limit = self.upload_limit

    def limit_for(self, method: str, path: str) -> int:
        if (method, path) in UPLOAD_ROUTES:
            return self.upload_limit
        if (method, path) == TELEMETRY_ROUTE:
            return self.telemetry_limit
        return self.default_limit

    async def _refuse(self, scope: Scope, receive: Receive, send: Send, upload: bool) -> None:
        detail = "Upload exceeds the size limit" if upload else "Request body is too large"
        response = JSONResponse(status_code=413, content={"detail": detail})
        await response(scope, receive, send)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = self.limit_for(scope["method"], scope["path"])
        upload = limit == self.upload_limit
        for name, value in scope["headers"]:
            if name == b"content-length":
                try:
                    declared = int(value)
                except ValueError:
                    declared = -1
                if declared < 0 or declared > limit:
                    await self._refuse(scope, receive, send, upload)
                    return
                break
        received = 0
        overflow = False

        async def counted() -> Message:
            nonlocal received, overflow
            if overflow:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    # Nothing past the limit reaches the parser; to the application the client
                    # simply went away (whatever it answers is dropped below).
                    overflow = True
                    return {"type": "http.disconnect"}
            return message

        response_started = False

        async def tracked(message: Message) -> None:
            nonlocal response_started
            if not overflow:
                if message["type"] == "http.response.start":
                    response_started = True
                await send(message)

        try:
            await self.app(scope, counted, tracked)
        except Exception:
            if not overflow:
                raise
        if overflow and not response_started:
            await self._refuse(scope, receive, send, upload)
