"""Run the TypeScript fact extractor (`ts_facts.ts`) on one repository and return its facts (CIB-23).

This module launches `node`, so it is classified EXEMPT from the blind-module guard and exposes exactly one function; the blind
modules may import only `ts_repo_facts` from it. The extractor parses with the TypeScript 5.9.3 package found in
`TS_MODULE_DIR` (outside the repository) and never builds a program, checker or language service.
"""

import json
import os
import subprocess
import tempfile
from collections.abc import Sequence
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
MAX_SECONDS = 1800


def ts_repo_facts(root: Path, files: Sequence[str], ts_module_dir: Path) -> dict[str, Any]:
    """Facts of `files` (relative POSIX paths) under `root`: `{tsVersion, decls, sites, imports, unparsed, parse_errors, skipped}`.

    The repository text is only parsed, never executed. A failure of the extractor raises RuntimeError with its stderr."""
    if not (ts_module_dir / "typescript").is_dir():
        raise FileNotFoundError(f"no typescript package under {ts_module_dir.name}; set TS_MODULE_DIR to a TypeScript 5.x install")
    with tempfile.TemporaryDirectory() as tmp:
        list_path = Path(tmp) / "files.json"
        out_path = Path(tmp) / "facts.json"
        list_path.write_text(json.dumps(list(files)), encoding="utf-8")
        with out_path.open("wb") as out:
            proc = subprocess.run(
                ["node", str(HERE / "ts_facts.ts"), str(root), str(list_path)],
                stdout=out,
                stderr=subprocess.PIPE,
                env={**os.environ, "TS_MODULE_DIR": str(ts_module_dir)},
                timeout=MAX_SECONDS,
                check=False,
            )
        if proc.returncode != 0:
            raise RuntimeError(f"ts_facts failed ({proc.returncode}): {proc.stderr.decode('utf-8', 'replace')[-500:]}")
        facts: dict[str, Any] = json.loads(out_path.read_text(encoding="utf-8"))
    return facts
