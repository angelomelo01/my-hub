"""Shared validation and signed-in image responses for Hub icons."""
import base64
import io
import json

from .agent_api import ApiError

MAX_ICON_BYTES = 512 * 1024
MAX_ICON_REQUEST = 4 * ((MAX_ICON_BYTES + 2) // 3) + 128
ICON_TYPES = {"PNG": "image/png", "JPEG": "image/jpeg"}


def read_icon(handler):
    if handler.headers.get_content_type() != "application/json":
        raise ApiError(415, "Send a JSON request body.")
    try:
        length = int(handler.headers.get("Content-Length", "0"))
        if length > MAX_ICON_REQUEST:
            raise ApiError(413, "Icons can be up to 512 KiB.")
        if length <= 0:
            raise ValueError
        raw = handler.rfile.read(length)
        if len(raw) != length:
            raise ValueError
        body = json.loads(raw)
        if not isinstance(body, dict) or set(body) != {"contentBase64"} or not isinstance(body["contentBase64"], str):
            raise ValueError
        data = base64.b64decode(body["contentBase64"], validate=True)
    except (ValueError, RecursionError):
        raise ApiError(400, "Send contentBase64 as standard Base64.") from None
    if len(data) > MAX_ICON_BYTES:
        raise ApiError(413, "Icons can be up to 512 KiB.")
    try:
        from PIL import Image, UnidentifiedImageError
    except ImportError:
        raise ApiError(503, "Icon validation is temporarily unavailable.") from None
    try:
        with Image.open(io.BytesIO(data), formats=tuple(ICON_TYPES)) as image:
            if image.width != image.height or image.width <= 0:
                raise ApiError(400, "Use a square image.")
            content_type = ICON_TYPES[image.format]
            image.verify()
    except UnidentifiedImageError:
        raise ApiError(415, "Use a valid PNG or JPEG image.") from None
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise ApiError(400, "Could not validate the icon.") from None
    return data, content_type


def respond_icon(handler, row):
    if not row or row[1] not in ICON_TYPES.values():
        handler.respond(404)
        return
    handler.respond(200, row[0], row[1], (
        ("Cross-Origin-Resource-Policy", "same-origin"),
        ("Content-Security-Policy", "sandbox; default-src 'none'"),
    ))
