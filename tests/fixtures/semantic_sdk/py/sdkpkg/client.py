"""Consumer of the package internals (third-party import must abstain)."""
from typing import TYPE_CHECKING

import httpx
from httpx import Response

from .errors import ApiError, TimeoutErr
from .models import Widget

if TYPE_CHECKING:
    from .gadgets import Gadget


class Options:
    TimeoutErr = 30  # seconds; same name as the exception class, unrelated


class Client:
    def __init__(self, options=None):
        self.options = options or Options()

    def fetch(self, path: str) -> Response:
        try:
            resp = httpx.get(path, timeout=self.options.TimeoutErr)
        except httpx.TimeoutException as e:
            raise TimeoutErr(path) from e
        if resp.status_code >= 400:
            raise ApiError(resp.status_code)
        return resp

    def widget(self) -> Widget:
        return Widget()

    def gadget(self) -> "Gadget":
        raise NotImplementedError
