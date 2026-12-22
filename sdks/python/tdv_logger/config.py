"""Đọc cấu hình từ biến môi trường LOGGER_* (và file .env trong thư mục chạy, chỉ các dòng LOGGER_*)."""
from __future__ import annotations

import os
import re
import tempfile
from dataclasses import dataclass

_LINE = re.compile(r"^\s*(?:export\s+)?(LOGGER_[A-Z0-9_]+)\s*=\s*(.*?)\s*$")


def _read_dotenv(path: str) -> dict:
    out: dict = {}
    try:
        with open(path, encoding="utf-8") as f:
            for raw in f:
                m = _LINE.match(raw)
                if not m:
                    continue
                v = m.group(2)
                if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
                    v = v[1:-1]
                else:
                    v = re.sub(r"\s+#.*$", "", v)
                out[m.group(1)] = v
    except OSError:
        pass
    return out


@dataclass
class Config:
    url: str
    api_key: str
    service: str
    environment: str
    mode: str
    level: str
    enabled: bool
    capture_uncaught: bool
    batch_size: int
    flush_seconds: float
    queue_max: int
    timeout_seconds: float
    spool_dir: str
    spool_max_bytes: int
    exclude_loggers: tuple
    debug: bool


def load_config(**overrides) -> Config:
    file_vars = _read_dotenv(os.environ.get("LOGGER_ENV_FILE") or os.path.join(os.getcwd(), ".env"))

    def get(k: str, d: str = "") -> str:
        v = overrides.get(k)
        if v is None:
            v = os.environ.get(k)
        if v is None:
            v = file_vars.get(k)
        return d if v in (None, "") else str(v)

    def num(k: str, d: float) -> float:
        try:
            n = float(get(k, ""))
            return n if n > 0 else d
        except ValueError:
            return d

    def flag(k: str, d: bool) -> bool:
        return get(k, "1" if d else "0").lower() not in ("0", "false", "no", "off")

    service = get("LOGGER_SERVICE")
    return Config(
        url=get("LOGGER_URL").rstrip("/"),
        api_key=get("LOGGER_API_KEY"),
        service=service,
        environment=get("LOGGER_ENV", os.environ.get("APP_ENV") or os.environ.get("ENV") or "development"),
        mode="exclusive" if get("LOGGER_MODE", "tee") == "exclusive" else "tee",
        level=get("LOGGER_LEVEL", "info").lower(),
        enabled=flag("LOGGER_ENABLED", True),
        capture_uncaught=flag("LOGGER_CAPTURE_UNCAUGHT", True),
        batch_size=int(min(num("LOGGER_BATCH_SIZE", 200), 500)),
        flush_seconds=num("LOGGER_FLUSH_MS", 2000) / 1000,
        queue_max=int(num("LOGGER_QUEUE_MAX", 2000)),
        timeout_seconds=num("LOGGER_TIMEOUT_MS", 5000) / 1000,
        spool_dir=get("LOGGER_SPOOL_DIR", os.path.join(tempfile.gettempdir(), "tdv-logger", service or "default")),
        spool_max_bytes=int(num("LOGGER_SPOOL_MAX_MB", 50) * 1024 * 1024),
        exclude_loggers=tuple(x.strip() for x in get("LOGGER_EXCLUDE").split(",") if x.strip()),
        debug=flag("LOGGER_DEBUG", False),
    )
