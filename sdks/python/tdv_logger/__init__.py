"""tdv-logger cho Python: mọi logger.debug/info/… của module logging chuẩn được gửi về Logger.

Không sửa code:  PYTHONPATH="<sdks>/python/autoload:<sdks>/python" uvicorn app:app
Một dòng code:   import tdv_logger; tdv_logger.install()
"""
from __future__ import annotations

import atexit
import contextvars
import datetime as _dt
import logging
import sys
import threading
import traceback

from .client import Client, internal_warn, VERSION
from .config import load_config

__all__ = ["install", "flush", "request_context", "VERSION"]

_client: Client | None = None
_installed = False
request_context: contextvars.ContextVar = contextvars.ContextVar("tdv_logger_request", default=None)

_STD_ATTRS = set(vars(logging.LogRecord("", 0, "", 0, "", None, None))) | {"message", "asctime", "taskName"}
_SELF = ("tdv_logger",)


def _level(levelno: int) -> str:
    if levelno >= 50:
        return "fatal"
    if levelno >= 40:
        return "error"
    if levelno >= 30:
        return "warn"
    if levelno >= 20:
        return "info"
    if levelno >= 10:
        return "debug"
    return "trace"


def _exc(exc_info) -> dict | None:
    if not exc_info or exc_info is True or not exc_info[0]:
        return None
    t, v, tb = exc_info
    return {"type": t.__name__, "message": str(v), "stacktrace": "".join(traceback.format_exception(t, v, tb))}


def _to_record(rec: logging.LogRecord) -> dict:
    try:
        message = rec.getMessage()
    except Exception:
        message = str(rec.msg)
    out = {
        "ts": _dt.datetime.fromtimestamp(rec.created, _dt.timezone.utc).isoformat(),
        "level": _level(rec.levelno),
        "logger": rec.name,
        "message": message,
    }
    exc = _exc(rec.exc_info)
    if exc:
        out["exception"] = exc
    elif rec.stack_info:
        out["exception"] = {"stacktrace": rec.stack_info}
    attrs = {k: v for k, v in vars(rec).items() if k not in _STD_ATTRS and not k.startswith("_")}
    attrs["source"] = f"{rec.pathname}:{rec.lineno}"
    # uvicorn.access: args = (client, method, path, http_version, status)
    if rec.name == "uvicorn.access" and isinstance(rec.args, tuple) and len(rec.args) == 5:
        out["http"] = {"method": rec.args[1], "path": rec.args[2], "status": rec.args[4]}
    for k in ("request_id", "trace_id", "user"):
        if k in attrs:
            out[k] = str(attrs.pop(k))
    ctx = request_context.get()
    if ctx:
        out.setdefault("request_id", ctx.get("request_id"))
        out.setdefault("trace_id", ctx.get("trace_id"))
        if ctx.get("http") and "http" not in out:
            out["http"] = ctx["http"]
    if attrs:
        out["attributes"] = _redact(attrs)
    return out


_SENSITIVE = ("pass", "secret", "token", "authorization", "cookie", "api_key", "apikey", "credential")


def _redact(v, depth: int = 0):
    if depth > 5:
        return v
    if isinstance(v, dict):
        return {k: "[redacted]" if any(s in str(k).lower() for s in _SENSITIVE) else _redact(x, depth + 1) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_redact(x, depth + 1) for x in v]
    if isinstance(v, (str, int, float, bool)) or v is None:
        return v
    return repr(v)


def install(**overrides) -> bool:
    """Bật SDK. Thiếu cấu hình → ghi một cảnh báo và trả False, app vẫn chạy bình thường."""
    global _client, _installed
    if _installed:
        return _client is not None
    _installed = True
    try:
        cfg = load_config(**overrides)
        if not cfg.enabled:
            return False
        if not cfg.url or not cfg.api_key:
            internal_warn(f"thiếu {'LOGGER_URL' if not cfg.url else 'LOGGER_API_KEY'} — SDK tắt, app chạy bình thường", every=0)
            return False
        _client = Client(cfg)
        _patch_logging(_client, cfg)
        if cfg.capture_uncaught:
            _patch_excepthooks(_client)
        atexit.register(_client.shutdown)
        if cfg.debug:
            internal_warn(f"đã bật: {cfg.service} → {cfg.url} (mode={cfg.mode}, level={cfg.level})", every=0, level="INFO")
        return True
    except Exception as e:
        internal_warn(f"không khởi động được, SDK tắt: {e}", every=0)
        _client = None
        return False


def _patch_logging(client: Client, cfg) -> None:
    """Móc vào Logger.callHandlers: thấy mọi bản ghi, kể cả khi app gọi dictConfig/basicConfig(force=True) sau đó."""
    orig = logging.Logger.callHandlers
    exclusive = cfg.mode == "exclusive"
    excluded = _SELF + cfg.exclude_loggers
    local = threading.local()

    # Bảo đảm bản ghi debug/info được TẠO ra khi LOGGER_LEVEL thấp hơn mức root (mặc định WARNING),
    # mà output cũ không đổi: handler của root giữ mức cũ; không có handler thì lastResort vẫn chỉ in từ WARNING.
    want = {"trace": 5, "debug": 10, "info": 20, "warn": 30, "error": 40, "fatal": 50}.get(cfg.level, 20)

    def ensure_level():
        root = logging.getLogger()
        if root.level > want:
            for h in root.handlers:
                if h.level == logging.NOTSET:
                    h.setLevel(root.level)
            root.setLevel(want)

    ensure_level()
    # App cấu hình logging SAU khi SDK đã nạp (basicConfig/dictConfig) → áp lại.
    import logging.config as _lc

    def wrap(mod, name):
        orig_fn = getattr(mod, name)

        def wrapper(*a, **k):
            try:
                return orig_fn(*a, **k)
            finally:
                try:
                    ensure_level()
                except Exception:
                    pass

        setattr(mod, name, wrapper)

    wrap(logging, "basicConfig")
    wrap(_lc, "dictConfig")
    wrap(_lc, "fileConfig")

    def callHandlers(self, record):
        sent = False
        if not getattr(local, "busy", False) and not record.name.startswith(excluded):
            local.busy = True
            try:
                sent = client.capture(_to_record(record))
            except Exception:
                sent = False
            finally:
                local.busy = False
        if exclusive and sent:
            return None
        return orig(self, record)

    logging.Logger.callHandlers = callHandlers

    def fallback(records):
        for r in records:
            text = r.get("message", "")
            st = (r.get("exception") or {}).get("stacktrace")
            try:
                (sys.__stderr__ or sys.stderr).write(text + ("\n" + st if st else "") + "\n")
            except Exception:
                pass

    client.on_fallback = fallback


def _patch_excepthooks(client: Client) -> None:
    prev = sys.excepthook

    def hook(t, v, tb):
        try:
            client.capture({"level": "fatal", "logger": "uncaught", "message": f"{t.__name__}: {v}", "exception": _exc((t, v, tb))})
            client.shutdown(timeout=1.5)
        except Exception:
            pass
        prev(t, v, tb)

    sys.excepthook = hook
    prev_t = threading.excepthook

    def thook(args):
        try:
            client.capture({"level": "error", "logger": f"thread:{getattr(args.thread, 'name', '?')}",
                            "message": f"{args.exc_type.__name__}: {args.exc_value}",
                            "exception": _exc((args.exc_type, args.exc_value, args.exc_traceback))})
        except Exception:
            pass
        prev_t(args)

    threading.excepthook = thook


def flush() -> None:
    """Đánh thức thread nền để gửi ngay (không chặn)."""
    if _client:
        _client.wake.set()
