"""Public API of sdkpkg (re-exports, TYPE_CHECKING imports, lazy loading)."""
import importlib
from typing import TYPE_CHECKING

from .client import Client
from .errors import ApiError, TimeoutErr
from .errors import SdkError as _SdkError

if TYPE_CHECKING:
    from .gadgets import Gadget
    from .models import Widget

__all__ = ["ApiError", "TimeoutErr", "Client", "Widget", "Gadget", "make_widget", "version"]

# name -> submodule; the fixture never executes this
_LAZY = {"Gadget": "gadgets", "make_widget": "models"}

BaseError = _SdkError


def __getattr__(name):
    if name in _LAZY:
        module = importlib.import_module("." + _LAZY[name], __name__)
        return getattr(module, name)
    raise AttributeError(name)
