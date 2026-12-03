"""Application using the package from outside (cross-file usages)."""
import sdkpkg
from sdkpkg import ApiError, Client, TimeoutErr, make_widget
from sdkpkg import errors
from sdkpkg.errors import ApiError as _ApiError
from sdkpkg.legacy import ApiError as LegacyApiError

try:
    from sdkpkg.errors import RateLimitError as Limit
except ImportError:
    Limit = Exception

HANDLERS = {"ApiError": "retry", "TimeoutErr": "backoff"}


def describe(error):
    return f"ApiError or not: {error}"


def run(path):
    client = Client()
    try:
        return client.fetch(path)
    except (ApiError, TimeoutErr) as e:
        return HANDLERS[type(e).__name__]
    except Limit:
        return "wait"
    except LegacyApiError:
        return None


def is_api_error(error):
    return isinstance(error, _ApiError)


def timeout_class():
    return getattr(errors, "TimeoutErr")


def widget_class():
    return sdkpkg.Widget


def label():
    Widget = "plain text"
    return Widget


def build():
    return make_widget()
