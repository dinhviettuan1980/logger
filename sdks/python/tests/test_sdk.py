"""Chạy: cd sdks/python && python3 -m unittest discover tests"""
import gzip
import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest

SDK = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AUTOLOAD = os.path.join(SDK, "autoload")


class Mock(http.server.BaseHTTPRequestHandler):
    got: list = []
    status = 202

    def do_POST(self):
        body = self.rfile.read(int(self.headers["content-length"]))
        if self.headers.get("content-encoding") == "gzip":
            body = gzip.decompress(body)
        Mock.got.append({"key": self.headers["x-api-key"], "body": json.loads(body)})
        self.send_response(Mock.status)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"accepted":1,"warnings":[]}')

    def log_message(self, *a):
        pass


def run(code, **env):
    e = {**os.environ, "PYTHONPATH": f"{AUTOLOAD}{os.pathsep}{SDK}", **env}
    return subprocess.run([sys.executable, "-c", code], env=e, capture_output=True, text=True, timeout=30, cwd=tempfile.gettempdir())


class SdkTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Mock)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.srv.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def setUp(self):
        Mock.got.clear()

    def records(self):
        return [r for g in Mock.got for r in g["body"]["records"]]

    def test_logging_tee_and_exception(self):
        code = (
            "import logging,time; logging.basicConfig(level=logging.INFO); log=logging.getLogger('app')\n"
            "log.info('hello %s', 1, extra={'password':'x','n':2})\n"
            "try:\n  1/0\nexcept Exception:\n  log.exception('boom')\n"
        )
        r = run(code, LOGGER_URL=self.url, LOGGER_API_KEY="lgk_test", LOGGER_FLUSH_MS="200")
        self.assertIn("hello 1", r.stderr)  # tee: output cũ vẫn còn
        recs = self.records()
        hello = next(x for x in recs if x["message"] == "hello 1")
        self.assertEqual(hello["attributes"]["password"], "[redacted]")
        boom = next(x for x in recs if x["message"] == "boom")
        self.assertEqual(boom["exception"]["type"], "ZeroDivisionError")
        self.assertEqual(Mock.got[0]["key"], "lgk_test")

    def test_info_captured_even_if_app_never_configured_logging(self):
        r = run("import logging; logging.getLogger('x').info('quiet-info'); logging.getLogger('x').warning('loud')",
                LOGGER_URL=self.url, LOGGER_API_KEY="lgk_test")
        self.assertNotIn("quiet-info", r.stderr)  # hành vi in ra như cũ (mặc định chỉ từ WARNING)
        self.assertIn("loud", r.stderr)
        self.assertIn("quiet-info", [x["message"] for x in self.records()])

    def test_exclusive_suppresses_output(self):
        r = run("import logging; logging.basicConfig(level=logging.INFO); logging.getLogger('a').info('only-remote')",
                LOGGER_URL=self.url, LOGGER_API_KEY="lgk_test", LOGGER_MODE="exclusive")
        self.assertNotIn("only-remote", r.stderr)
        self.assertIn("only-remote", [x["message"] for x in self.records()])

    def test_missing_key_is_silent(self):
        r = run("import logging; logging.warning('still works')", LOGGER_URL=self.url, LOGGER_API_KEY="")
        self.assertEqual(r.returncode, 0)
        self.assertIn("thiếu LOGGER_API_KEY", r.stderr)
        self.assertIn("still works", r.stderr)

    def test_spool_when_down_then_drain(self):
        spool = tempfile.mkdtemp()
        run("import logging; logging.warning('later')", LOGGER_URL="http://127.0.0.1:1", LOGGER_API_KEY="lgk_t",
            LOGGER_SPOOL_DIR=spool, LOGGER_FLUSH_MS="60000")
        self.assertEqual(len(os.listdir(spool)), 1)
        run("import time; time.sleep(2.5)", LOGGER_URL=self.url, LOGGER_API_KEY="lgk_t", LOGGER_SPOOL_DIR=spool)
        self.assertIn("later", [x["message"] for x in self.records()])
        self.assertEqual(os.listdir(spool), [])


if __name__ == "__main__":
    unittest.main()
