"""Bounded retry with exponential backoff for network calls (`gh`, `git fetch`). No state is touched here: a caller that gives up still has
every file it had before the first attempt (CIB-57)."""

import time
from collections.abc import Callable


def retry_backoff[T](
    fn: Callable[[], T],
    *,
    attempts: int = 3,
    base_s: float = 2.0,
    cap_s: float = 30.0,
    retriable: tuple[type[BaseException], ...] = (OSError,),
    sleep: Callable[[float], None] = time.sleep,
) -> T:
    """Call `fn`; on a retriable error wait base, 2*base, ... (at most `cap_s`) and try again, up to `attempts` calls in all. The last error
    is re-raised unchanged, so a persistent outage looks to the caller exactly as a single failure did."""
    if attempts < 1:
        raise ValueError("attempts must be >= 1")
    delay = base_s
    for i in range(attempts):
        try:
            return fn()
        except retriable:
            if i == attempts - 1:
                raise
            sleep(min(delay, cap_s))
            delay *= 2
    raise AssertionError("unreachable")  # pragma: no cover
