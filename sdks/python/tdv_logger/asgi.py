"""Middleware ASGI (FastAPI/Starlette) — không bắt buộc. Gắn request_id + HTTP vào mọi log trong request.

    from tdv_logger.asgi import LoggerMiddleware
    app.add_middleware(LoggerMiddleware)
"""
from __future__ import annotations

import uuid

from . import request_context


class LoggerMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            return await self.app(scope, receive, send)
        headers = {k.decode().lower(): v.decode() for k, v in scope.get("headers", [])}
        tp = headers.get("traceparent", "").split("-")
        ctx = {
            "request_id": headers.get("x-request-id") or str(uuid.uuid4()),
            "trace_id": tp[1] if len(tp) > 2 else None,
            "http": {"method": scope.get("method"), "path": scope.get("path")},
        }
        token = request_context.set(ctx)
        try:
            await self.app(scope, receive, send)
        finally:
            request_context.reset(token)
