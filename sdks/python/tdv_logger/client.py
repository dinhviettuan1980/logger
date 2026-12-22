"""Gửi log bất đồng bộ (thread nền), gom lô, thử lại có giãn cách, ghi spool khi Logger không trả lời."""
from __future__ import annotations

import collections
import gzip
import json
import os
import platform
import random
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid

from .config import Config

VERSION = "0.1.0"
LEVELS = {"trace": 10, "debug": 20, "info": 30, "warn": 40, "error": 50, "fatal": 60}
RETRY_DELAYS = (1.0, 2.0, 4.0)

_last_warn: dict = {}


def internal_warn(msg: str, key: str | None = None, every: float = 60.0, level: str = "WARN") -> None:
    """Cảnh báo của chính SDK: ghi thẳng ra stderr gốc, không qua logging (tránh vòng lặp)."""
    key = key or msg
    now = time.time()
    if now - _last_warn.get(key, 0) < every:
        return
    _last_warn[key] = now
    try:
        (sys.__stderr__ or sys.stderr).write(f"[tdv-logger] {level} {msg}\n")
    except Exception:
        pass


class Client:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.min_level = LEVELS.get(cfg.level, 30)
        self.queue: collections.deque = collections.deque()
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.dropped = 0
        self.state = "ok"  # ok | retrying | disabled | invalid_key
        self.paused_until = 0.0
        self.seq = 0
        self.host = socket.gethostname()
        self.sdk = {"name": "tdv-logger-python", "version": VERSION, "language": "python",
                    "runtime": platform.python_version(), "host": self.host, "pid": os.getpid()}
        self.on_fallback = None
        self._start_thread()
        if hasattr(os, "register_at_fork"):  # gunicorn/uvicorn --workers: thread không sống qua fork
            os.register_at_fork(after_in_child=self._after_fork)

    def _start_thread(self) -> None:
        self.thread = threading.Thread(target=self._run, name="tdv-logger", daemon=True)
        self.thread.start()

    def _after_fork(self) -> None:
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.queue.clear()
        self.sdk = {**self.sdk, "pid": os.getpid()}
        self._start_thread()

    # ---------------------------------------------------------------- nhận bản ghi
    def accepts(self, level: str) -> bool:
        return LEVELS.get(level, 30) >= self.min_level and self.state not in ("disabled", "invalid_key")

    def capture(self, rec: dict) -> bool:
        try:
            if not self.accepts(rec.get("level", "info")):
                return False
            r = {"id": str(uuid.uuid4()), "environment": self.cfg.environment, "host": self.host, **rec}
            if self.cfg.service:
                r["service"] = self.cfg.service
            with self.lock:
                if len(self.queue) >= self.cfg.queue_max:
                    # Đầy: bỏ bản ghi mức thấp cũ nhất trước, giữ lỗi lại sau cùng.
                    for i, x in enumerate(self.queue):
                        if LEVELS.get(x.get("level"), 30) < 40:
                            del self.queue[i]
                            break
                    else:
                        self.queue.popleft()
                    self.dropped += 1
                self.queue.append(r)
                n = len(self.queue)
            if n >= self.cfg.batch_size:
                self.wake.set()
            return True
        except Exception:
            return False

    # ---------------------------------------------------------------- vòng gửi
    def _run(self) -> None:
        time.sleep(1.0)
        self._drain_spool()
        while True:
            self.wake.wait(self.cfg.flush_seconds)
            self.wake.clear()
            try:
                self.flush_once()
            except Exception as e:  # không bao giờ để thread chết
                internal_warn(f"lỗi nội bộ khi gửi: {e}", key="loop")

    def _take(self, n: int) -> list:
        with self.lock:
            return [self.queue.popleft() for _ in range(min(n, len(self.queue)))]

    def flush_once(self) -> None:
        while self.queue and time.time() >= self.paused_until:
            self._deliver(self._take(self.cfg.batch_size))

    def _post(self, records: list) -> tuple:
        sdk = {**self.sdk, "dropped": self.dropped} if self.dropped else self.sdk
        body = json.dumps({"service": self.cfg.service or None, "sdk": sdk, "records": records}, default=str).encode()
        headers = {"content-type": "application/json", "x-api-key": self.cfg.api_key}
        if len(body) > 1024:
            body = gzip.compress(body)
            headers["content-encoding"] = "gzip"
        req = urllib.request.Request(f"{self.cfg.url}/api/v1/logs", data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.cfg.timeout_seconds) as res:
                return res.status, _json(res.read())
        except urllib.error.HTTPError as e:
            return e.code, _json(e.read())
        except Exception as e:
            return 0, {"error": type(e).__name__, "detail": str(e)}

    def _deliver(self, batch: list, attempt: int = 0) -> bool:
        if not batch:
            return True
        status, data = self._post(batch)
        data = data or {}
        if status in (200, 202):
            self.dropped = 0
            if self.state != "ok":
                internal_warn(f"đã kết nối lại Logger ({self.cfg.url})", key="reconnect", every=0, level="INFO")
            self.state = "ok"
            if "service_mismatch" in (data.get("warnings") or []):
                internal_warn(data.get("message", "service_mismatch"), key="mismatch", every=600)
            if data.get("rejected"):
                internal_warn(f"Logger từ chối {len(data['rejected'])} bản ghi: {data['rejected'][0].get('reason')}", key="rejected")
            self._drain_spool()
            return True
        if status == 403:
            self.state = "disabled"
            self.paused_until = time.time() + 60
            internal_warn("service đang TẮT trên Logger — bỏ log, kiểm tra lại sau 60 giây", key="disabled", every=600, level="INFO")
            dropped = batch + self._take(len(self.queue))
            if self.cfg.mode == "exclusive" and self.on_fallback:
                self.on_fallback(dropped)
            threading.Timer(60, self._reset_state, args=("disabled",)).start()
            return True
        if status == 401:
            self.state = "invalid_key"
            self.paused_until = time.time() + 300
            internal_warn(f"LOGGER_API_KEY không hợp lệ hoặc đã bị thu hồi ({self.cfg.api_key[:12]}…). "
                          "Log được giữ trong spool; sửa khóa rồi khởi động lại.", key="invalid_key", every=600, level="ERROR")
            self.spool(batch + self._take(len(self.queue)))
            threading.Timer(300, self._reset_state, args=("invalid_key",)).start()
            return False
        if status == 413 and len(batch) > 1:
            mid = (len(batch) + 1) // 2
            self._deliver(batch[:mid])
            self._deliver(batch[mid:])
            return True
        if status in (400, 413):
            internal_warn(f"Logger trả {status} ({data.get('error')}) — bỏ {len(batch)} bản ghi", key=f"http{status}")
            return True
        if attempt < len(RETRY_DELAYS):
            self.state = "retrying"
            time.sleep(RETRY_DELAYS[attempt] * random.uniform(0.8, 1.2))
            return self._deliver(batch, attempt + 1)
        internal_warn(f"không gửi được tới {self.cfg.url} ({status or data.get('error')}) — ghi spool", key="spool")
        self.spool(batch)
        self.paused_until = time.time() + 10
        return False

    def _reset_state(self, expected: str) -> None:
        if self.state == expected:
            self.state = "ok"

    # ---------------------------------------------------------------- spool
    def spool(self, records: list) -> None:
        if not records:
            return
        try:
            os.makedirs(self.cfg.spool_dir, exist_ok=True)
            self.seq += 1
            path = os.path.join(self.cfg.spool_dir, f"spool-{os.getpid()}-{int(time.time() * 1000)}-{self.seq}.ndjson")
            with open(path, "w", encoding="utf-8") as f:
                f.write("\n".join(json.dumps(r, default=str) for r in records) + "\n")
            self._trim_spool()
        except Exception as e:
            internal_warn(f"không ghi được spool {self.cfg.spool_dir}: {e}", key="spoolerr")

    def _spool_files(self) -> list:
        d = self.cfg.spool_dir
        try:
            names = os.listdir(d)
        except OSError:
            return []
        now = time.time()
        for n in names:  # file gửi dở của tiến trình đã chết (> 10 phút) → trả lại hàng đợi
            if ".ndjson.sending-" in n:
                p = os.path.join(d, n)
                try:
                    if now - os.path.getmtime(p) > 600:
                        os.rename(p, os.path.join(d, n.split(".sending-")[0]))
                except OSError:
                    pass
        files = []
        for n in os.listdir(d):
            if n.endswith(".ndjson"):
                p = os.path.join(d, n)
                try:
                    st = os.stat(p)
                    files.append((st.st_mtime, st.st_size, p))
                except OSError:
                    pass
        return sorted(files)

    def _trim_spool(self) -> None:
        files = self._spool_files()
        total = sum(f[1] for f in files)
        for _, size, p in files:
            if total <= self.cfg.spool_max_bytes:
                break
            try:
                os.remove(p)
                total -= size
                internal_warn("spool đầy — đã xóa file cũ nhất", key="spoolfull")
            except OSError:
                pass

    def _drain_spool(self) -> None:
        if time.time() < self.paused_until:
            return
        for _, _, path in self._spool_files():
            claimed = f"{path}.sending-{os.getpid()}"
            try:
                os.rename(path, claimed)
            except OSError:
                continue  # tiến trình khác đã nhận
            try:
                with open(claimed, encoding="utf-8") as f:
                    records = [json.loads(l) for l in f if l.strip()]
            except Exception:
                records = []
            ok = True
            for i in range(0, len(records), self.cfg.batch_size):
                status, _ = self._post(records[i:i + self.cfg.batch_size])
                if status not in (202, 400, 403):
                    ok = False
                    break
            if ok:
                os.remove(claimed)
            else:
                os.rename(claimed, path)
                break

    def shutdown(self, timeout: float = 2.0) -> None:
        """Lúc thoát: cố gửi trong `timeout` giây, phần còn lại ghi spool."""
        deadline = time.time() + timeout
        try:
            while self.queue and time.time() < deadline and self.state == "ok":
                batch = self._take(self.cfg.batch_size)
                status, _ = self._post(batch)
                if status not in (200, 202):
                    self.spool(batch)
                    break
        finally:
            self.spool(self._take(len(self.queue)))


def _json(raw: bytes):
    try:
        return json.loads(raw.decode() or "null")
    except Exception:
        return None
