"""Security headers middleware enforcing HSTS on HTTPS and compatible CSP for Swagger/ReDoc."""

from __future__ import annotations

import os
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from .login_guard import is_trusted_ip, parse_trusted_proxies


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        response: Response = await call_next(request)

        # Baseline security headers on all responses
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "geolocation=(), camera=(), microphone=()"

        # HSTS: ONLY when the connection is TLS/HTTPS (direct or via verified trusted proxy)
        is_https = request.url.scheme == "https"
        if not is_https:
            proto = request.headers.get("x-forwarded-proto", "").lower()
            if proto == "https":
                peer_ip = request.client.host if request.client else "127.0.0.1"
                try:
                    trusted_nets = parse_trusted_proxies(os.getenv("IZDAR_TRUSTED_PROXIES", ""))
                except ValueError:
                    trusted_nets = []  # invalid config: trust nobody (startup check reports it)
                if is_trusted_ip(peer_ip, trusted_nets):
                    is_https = True

        if is_https:
            response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"

        # Account data, import contents, evidence, exports and analytics are tenant data: no
        # browser or intermediary cache keeps them. Only the health probe and (opt-in) docs
        # are cacheable.
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"

        # Content-Security-Policy (CSP)
        path = request.url.path
        if path in ("/docs", "/redoc", "/openapi.json"):
            # Accommodate Swagger UI / ReDoc assets from CDN and inline initializers
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; "
                "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
                "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
                "img-src 'self' data: https://fastapi.tiangolo.com https://cdn.jsdelivr.net; "
                "connect-src 'self'; "
                "frame-ancestors 'none';"
            )
        else:
            response.headers["Content-Security-Policy"] = (
                "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none';"
            )

        return response
