"""Reject oversized upload requests before multipart parsing and while the body is read."""

from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

# Routes whose body is a multipart file upload.
UPLOAD_ROUTES = frozenset({("POST", "/api/v1/imports"), ("POST", "/api/v1/validate")})
# Multipart boundaries, headers and form fields on top of the file bytes.
MULTIPART_OVERHEAD = 64 * 1024


class UploadSizeLimitMiddleware:
    """Answer 413 when an upload exceeds the file limit plus multipart overhead.

    Two layers: a declared Content-Length is refused before anything is read, and the bytes
    actually received are counted, so a chunked body (no Content-Length) or one that lies about
    its length is cut off as soon as it crosses the limit - the multipart parser has then spooled
    at most the limit to its temporary file, not an unbounded stream.
    """

    def __init__(self, app: ASGIApp, max_body_bytes: int) -> None:
        self.app = app
        self.limit = max_body_bytes + MULTIPART_OVERHEAD

    async def _refuse(self, scope: Scope, receive: Receive, send: Send) -> None:
        response = JSONResponse(
            status_code=413, content={"detail": "Upload exceeds the size limit"}
        )
        await response(scope, receive, send)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or (scope["method"], scope["path"]) not in UPLOAD_ROUTES:
            await self.app(scope, receive, send)
            return
        for name, value in scope["headers"]:
            if name == b"content-length":
                try:
                    declared = int(value)
                except ValueError:
                    declared = -1
                if declared < 0 or declared > self.limit:
                    await self._refuse(scope, receive, send)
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
                if received > self.limit:
                    # Nothing past the limit reaches the parser; to the application the client
                    # simply went away (whatever it answers is dropped below).
                    overflow = True
                    return {"type": "http.disconnect"}
            return message

        async def tracked(message: Message) -> None:
            if not overflow:
                await send(message)

        try:
            await self.app(scope, counted, tracked)
        except Exception:
            if not overflow:
                raise
        if overflow:
            await self._refuse(scope, receive, send)
