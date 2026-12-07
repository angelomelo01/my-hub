"""Configuration shared by the application components."""
import os
import re
from urllib.parse import urlsplit

DEFAULT_NAME = "My Hub"


def public_origin():
    port = os.environ.get("MY_HUB_PORT") or "8787"
    value = os.environ.get("MY_HUB_PUBLIC_ORIGIN") or f"http://127.0.0.1:{port}"
    if any(ord(char) < 33 or ord(char) >= 127 or char in "'\";<>\\?#" for char in value):
        raise ValueError("Set MY_HUB_PUBLIC_ORIGIN to an HTTP(S) origin.")
    parsed = urlsplit(value)
    if (parsed.scheme not in ("http", "https") or not parsed.hostname
            or not re.fullmatch(r"(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::[0-9]+)?", parsed.netloc)
            or parsed.path not in ("", "/")
            or parsed.port == 0):
        raise ValueError("Set MY_HUB_PUBLIC_ORIGIN to an HTTP(S) origin.")
    return f"{parsed.scheme}://{parsed.netloc}"
