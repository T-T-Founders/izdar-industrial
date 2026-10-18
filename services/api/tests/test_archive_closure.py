"""The archived-closure checker must pass on the repository and fail on real violations."""

import hashlib
import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location(
    "check_archive_imports", ROOT / "scripts/check-archive-imports.py"
)
assert spec and spec.loader
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


def tree(tmp_path: Path, files: dict[str, str], archived: list[str], monkeypatch) -> None:
    manifest = {}
    for name, body in files.items():
        target = tmp_path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(body, encoding="utf-8")
        if name in archived:
            manifest[name] = hashlib.sha256(body.encode()).hexdigest()
    (tmp_path / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    monkeypatch.setattr(checker, "ROOT", tmp_path)
    monkeypatch.setattr(checker, "MANIFEST", tmp_path / "manifest.json")
    monkeypatch.setattr(checker, "ALLOWLIST", {})


def test_repository_archive_is_closed():
    assert checker.main() == 0


def test_python_import_of_mutable_module_is_rejected(tmp_path, monkeypatch, capsys):
    tree(
        tmp_path,
        {
            "app/old.py": "def f():\n    from .facade import convert\n    return convert\n",
            "app/facade.py": "convert = 1\n",
        },
        ["app/old.py"],
        monkeypatch,
    )
    assert checker.main() == 1
    assert "app/old.py imports app/facade.py" in capsys.readouterr().err


def test_python_import_of_archived_module_is_accepted(tmp_path, monkeypatch):
    tree(
        tmp_path,
        {"app/old.py": "from .older import x\n", "app/older.py": "x = 1\n"},
        ["app/old.py", "app/older.py"],
        monkeypatch,
    )
    assert checker.main() == 0


@pytest.mark.parametrize(
    "body",
    [
        'const { f } = require("./live.cjs");\n',
        'module.exports = require("./live.cjs");\n',
        'import { f } from "./live.cjs";\n',
        'const lazy = () => import("./live.cjs");\n',
    ],
)
def test_script_import_of_mutable_module_is_rejected(tmp_path, monkeypatch, body, capsys):
    tree(
        tmp_path,
        {"src/old.cjs": body, "src/live.cjs": "module.exports = {};\n"},
        ["src/old.cjs"],
        monkeypatch,
    )
    assert checker.main() == 1
    assert "src/old.cjs imports src/live.cjs" in capsys.readouterr().err


def test_dynamic_require_and_type_only_imports(tmp_path, monkeypatch, capsys):
    tree(
        tmp_path,
        {"src/old.cjs": "const name = 'x';\nrequire(name);\n", "src/types.ts": "export {}\n"},
        ["src/old.cjs"],
        monkeypatch,
    )
    assert checker.main() == 1
    assert "non-literal require()" in capsys.readouterr().err
    tree(
        tmp_path,
        {"src/old.ts": 'import type { T } from "./types";\n', "src/types.ts": "export {}\n"},
        ["src/old.ts"],
        monkeypatch,
    )
    assert checker.main() == 0


def test_allowlist_is_symbol_scoped_and_not_stale(tmp_path, monkeypatch, capsys):
    tree(
        tmp_path,
        {"src/old.cjs": 'const { a, b } = require("./live.cjs");\n', "src/live.cjs": ""},
        ["src/old.cjs"],
        monkeypatch,
    )
    monkeypatch.setattr(
        checker, "ALLOWLIST", {("src/old.cjs", "src/live.cjs"): (frozenset({"a"}), "test")}
    )
    assert checker.main() == 1
    assert "only ['a'] is permitted" in capsys.readouterr().err
    tree(tmp_path, {"src/old.cjs": "module.exports = 1;\n"}, ["src/old.cjs"], monkeypatch)
    monkeypatch.setattr(
        checker, "ALLOWLIST", {("src/old.cjs", "src/live.cjs"): (frozenset({"a"}), "test")}
    )
    assert checker.main() == 1
    assert "stale ALLOWLIST entry" in capsys.readouterr().err
