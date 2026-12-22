# Python tự import file này khi khởi động nếu thư mục chứa nó nằm trong PYTHONPATH.
# PYTHONPATH="<sdks>/python/autoload:<sdks>/python"  → mọi log của module logging được gửi về Logger.
try:
    import tdv_logger

    tdv_logger.install()
except Exception as _e:  # không bao giờ làm app sập
    import sys

    sys.stderr.write(f"[tdv-logger] WARN không nạp được SDK: {_e}\n")
