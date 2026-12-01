import functools
from typing import overload


def deco(fn):
    @functools.wraps(fn)
    def wrapper(*a, **k):
        return fn(*a, **k)

    return wrapper


@deco
def decorated(x):
    return x


@overload
def conv(x: int) -> int: ...
@overload
def conv(x: str) -> str: ...
def conv(x):
    return x


class P:
    @property
    def size(self):
        return 1


decorated(1)
conv(1)
P().size
