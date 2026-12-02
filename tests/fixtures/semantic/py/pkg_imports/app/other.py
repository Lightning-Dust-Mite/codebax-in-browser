from app import h
from app.util import helper


def helper_local():
    return h(1) + helper(2)


def unicode_ñame():
    return "é" + str(helper(0))
