"""Tests of the pure parts of ground_truth.py (no Jedi call is made). Run with the measurement venv:

    PYTHONPATH=. <venv>/bin/python -B -m unittest test_ground_truth      (from this directory)

Not part of the per-PR CI (CI has no Jedi); the unit tests that CI runs are compare.test.mjs.
"""

import unittest

from ground_truth import Source, World, chars_from_utf16, utf16_col

FILES = {
    "pkg/__init__.py": "from .core import Base, helper\n",
    "pkg/core.py": (
        "LIMIT = 3\n"
        "\n"
        "def helper(x):\n"
        "    return x + LIMIT\n"
        "\n"
        "class Base:\n"
        "    size = 1\n"
        "    def run(self):\n"
        "        self.count = 0\n"
        "        return self.size\n"
        "\n"
        "class Child(Base):\n"
        "    def go(self):\n"
        "        self.run()\n"
        "        return self.count\n"
    ),
    "app.py": (
        "import pkg.core as core\n"
        "from pkg import Base, helper\n"
        "\n"
        "s = '\U0001f600'; value = helper(1)\n"
        "obj = core.Base()\n"
        "print(core.LIMIT, obj.run())\n"
    ),
}


def world() -> World:
    return World("/nowhere", {p: Source(p, t) for p, t in FILES.items()})


def resolve(w: World, path: str, line: int, name: str, role: str | None = None):
    m = w.mods[path]
    for rec in m.occurrences:
        if rec["line"] == line and rec["name"] == name and (role is None or rec["role"] == role):
            return w.ast_resolve(m, rec)
    raise AssertionError(f"no occurrence {name} at {path}:{line}")


SLOTS = {
    "s.py": (
        "class P:\n"
        "    __slots__ = ('a', 'b')\n"
        "    def __init__(self):\n"
        "        self.a = 1\n"
        "        self.b = self.a\n"
    )
}


class Slots(unittest.TestCase):
    def test_slots_strings_are_declaration_sites_of_the_attribute(self) -> None:
        w = World("/nowhere", {p: Source(p, t) for p, t in SLOTS.items()})
        sites = w.mods["s.py"].scope.bindings  # module scope has the class only
        self.assertIn("P", sites)
        cls = next(s for s in w.mods["s.py"].scopes if s.kind == "class")
        self.assertEqual(sorted((x["rec"]["line"], x["rec"]["start"]) for x in cls.bindings["a"]), [(2, 17), (4, 13)])
        self.assertEqual(resolve(w, "s.py", 5, "a", "use")[1], "s.py#P.a")


class Utf16(unittest.TestCase):
    def test_astral_character_counts_two_units(self) -> None:
        line = "s = '\U0001f600'; value = 1"
        chars = line.index("value")
        self.assertEqual(utf16_col(line, chars), chars + 1)
        self.assertEqual(chars_from_utf16(line, chars + 1), chars)

    def test_ascii_is_identity(self) -> None:
        self.assertEqual(utf16_col("abc", 2), 2)


class Resolver(unittest.TestCase):
    def test_astral_line_gives_utf16_columns(self) -> None:
        w = world()
        rec = next(r for r in w.mods["app.py"].occurrences if r["name"] == "value")
        self.assertEqual(rec["start"], len("s = '") + 2 + len("'; "))  # the emoji is two UTF-16 units, one character

    def test_module_global_and_import_chain(self) -> None:
        w = world()
        self.assertEqual(resolve(w, "pkg/core.py", 4, "LIMIT")[1], "pkg/core.py#LIMIT")
        self.assertEqual(resolve(w, "app.py", 4, "helper", "use")[1], "pkg/core.py#helper")  # app -> pkg/__init__ -> core
        self.assertEqual(resolve(w, "app.py", 2, "Base", "import")[1], "pkg/core.py#Base")

    def test_module_attribute_and_class_attribute(self) -> None:
        w = world()
        self.assertEqual(resolve(w, "app.py", 6, "LIMIT")[1], "pkg/core.py#LIMIT")
        self.assertEqual(resolve(w, "app.py", 5, "Base", "use")[1], "pkg/core.py#Base")

    def test_self_attribute_method_and_inheritance(self) -> None:
        w = world()
        self.assertEqual(resolve(w, "pkg/core.py", 10, "size")[1], "pkg/core.py#Base.size")
        self.assertEqual(resolve(w, "pkg/core.py", 14, "run")[1], "pkg/core.py#Base.run")  # defined on the base class
        self.assertEqual(resolve(w, "pkg/core.py", 15, "count")[1], "pkg/core.py#Base.count")  # assigned as self.count

    def test_value_attribute_needs_type_inference_and_abstains(self) -> None:
        w = world()
        self.assertIsNone(resolve(w, "app.py", 6, "run"))

    def test_builtin_is_external(self) -> None:
        w = world()
        self.assertEqual(resolve(w, "app.py", 6, "print"), ("ext",))


if __name__ == "__main__":
    unittest.main()
