"""Frozen-replay closure check: archived modules may only depend on other archived modules.

archive-sha256.json pins file bytes, but a pinned file that imports a *mutable* local module
(a facade, a shared helper) silently changes behaviour when that module changes while every hash
still matches (audit finding C-01). This script walks the imports/requires of every archived file
-- Python (ast), CommonJS (require / dynamic import literals) and TypeScript (import/export from)
-- and fails when one resolves to a local file that is not itself archived, unless the edge is an
explicit, reviewed ALLOWLIST entry. Unresolvable dynamic requires fail too.

Run from CI: python scripts/check-archive-imports.py
"""

from __future__ import annotations

import ast
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "data/contracts/archive-sha256.json"

# (archived file, imported local module, symbols the archived file may use from it, reason)
# Adding an entry is a versioning decision: the target then has a permanent compatibility duty.
ALLOWLIST: dict[tuple[str, str], tuple[frozenset[str], str]] = {
    (
        "services/api/app/validation_v2.py",
        "services/api/app/ingestion.py",
    ): (
        frozenset({"xlsx_csv"}),
        "validation_v2 is archived and cannot be edited. ingestion.py is a facade whose "
        "xlsx_csv is permanently bound to the openxml-v2 converter (ingestion_v2); "
        "test_ingestion_facade.py and this script pin that binding. New code uses xlsx_canonical.",
    ),
    (
        "services/api/app/ingestion_v2.py",
        "services/api/app/contracts.py",
    ): (
        frozenset({"batch_contract"}),
        "ingestion_v2.check_conversion binds the stored contract snapshot through batch_contract. "
        "contracts.py must stay additive for existing rulesets (each new ruleset adds a "
        "resolver branch); test_ingestion_facade.py pins the existing ruleset behaviour.",
    ),
    (
        "services/api/app/ingestion_v3.py",
        "services/api/app/contracts.py",
    ): (
        frozenset({"batch_contract"}),
        "Same as ingestion_v2: stored-snapshot resolution for check_conversion/converter_warnings.",
    ),
    (
        "services/api/app/ingestion_v4.py",
        "services/api/app/contracts.py",
    ): (
        frozenset({"batch_contract"}),
        "Same as ingestion_v3: stored-snapshot resolution for the openxml-v4 replay.",
    ),
    (
        "apps/desktop/src/accounting.cjs",
        "apps/desktop/src/contracts.cjs",
    ): (
        frozenset({"contractHash"}),
        "accounting.cjs (archived) hashes manifests with contractHash. contracts.cjs also holds "
        "the live ruleset resolvers that every new validator version must extend, so it cannot be "
        "frozen; instead contractHash is pinned by golden vectors in "
        "apps/desktop/test/contract-hash-golden.test.cjs and by Python/JS parity.",
    ),
}

# TypeScript files that only read the active data-contract.json to type and to build a *default*
# validator instance. Replay always rebuilds the validator from the import's stored snapshot
# (createValidator(snapshot) / xlsxCsv(bytes, snapshot)); see data/contracts/README.md.
_DEFAULT_INSTANCE = (
    "Default-instance only: imports the ACTIVE contract for typing and for the module-level "
    "default validator. Replays pass the import's stored snapshot explicitly, so the active file "
    "does not influence archived replay."
)
for _file in (
    "apps/web/lib/validate-csv-v2.ts",
    "apps/web/lib/validate-csv-v3.ts",
    "apps/web/lib/xlsx-v2.ts",
    "apps/web/lib/xlsx-v3.ts",
):
    ALLOWLIST[(_file, "data/data-contract.json")] = (frozenset({"*"}), _DEFAULT_INSTANCE)

PY_EXT = (".py",)
JS_EXT = ("", ".cjs", ".js", ".ts", ".tsx", ".json", ".d.cts")


def rel(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def python_imports(path: Path) -> list[tuple[Path | None, set[str], str]]:
    """(resolved local target or None for external, imported symbols, description)."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    package = path.parent
    found: list[tuple[Path | None, set[str], str]] = []

    def local_module(level: int, module: str | None) -> Path | None:
        base = package
        for _ in range(level - 1):
            base = base.parent
        target = base.joinpath(*(module.split(".") if module else []))
        for candidate in (target.with_suffix(".py"), target / "__init__.py"):
            if candidate.exists():
                return candidate
        return None

    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.level:
            symbols = {alias.name for alias in node.names}
            if node.module:
                found.append((local_module(node.level, node.module), symbols, f".{node.module}"))
            else:  # "from . import name": each name may be a sibling module
                for alias in node.names:
                    found.append(
                        (local_module(node.level, alias.name), {"*"}, f". import {alias.name}")
                    )
        elif (
            isinstance(node, ast.ImportFrom) and node.module and node.module.split(".")[0] == "app"
        ):
            found.append(
                (
                    local_module(1, node.module.split(".", 1)[-1]),
                    {a.name for a in node.names},
                    node.module,
                )
            )
        elif isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.split(".")[0] == "app":
                    found.append((local_module(1, alias.name.split(".", 1)[-1]), {"*"}, alias.name))
    return found


_JS_SPECIFIER = re.compile(
    r"""(?:require\(\s*|import\(\s*|\bfrom\s+|\bimport\s+)(["'])(?P<spec>[^"']+)\1"""
)
_JS_DYNAMIC = re.compile(r"""\brequire\(\s*(?!["'])""")
_JS_DESTRUCTURE = re.compile(
    r"""(?:const|let|var)\s*\{(?P<names>[^}]*)\}\s*=\s*require\(\s*["'](?P<spec>[^"']+)["']\s*\)"""
)
_JS_MEMBER = re.compile(
    r"""require\(\s*["'](?P<spec>[^"']+)["']\s*\)\.(?P<name>[A-Za-z_$][\w$]*)"""
)
_JS_NAMESPACE = re.compile(
    r"""(?:const|let|var)\s+(?P<alias>[A-Za-z_$][\w$]*)\s*=\s*require\(\s*["'](?P<spec>[^"']+)["']\s*\)\s*[;,\n]"""
)


def js_resolve(path: Path, spec: str) -> Path | None:
    base = (path.parent / spec).resolve()
    for suffix in JS_EXT:
        candidate = Path(str(base) + suffix)
        if candidate.is_file():
            return candidate
    return None


_JS_TYPE_ONLY = re.compile(r"""^\s*(?:import|export)\s+type\b[^;]*;""", re.M)


def js_imports(path: Path) -> tuple[list[tuple[Path, set[str], str]], list[str]]:
    # `import type` is erased at compile time and cannot change replay behaviour.
    text = _JS_TYPE_ONLY.sub("", path.read_text(encoding="utf-8"))
    found: list[tuple[Path, set[str], str]] = []
    problems: list[str] = []
    symbols: dict[str, set[str]] = {}
    for match in _JS_DESTRUCTURE.finditer(text):
        names = {n.split(":")[0].strip() for n in match["names"].split(",") if n.strip()}
        symbols.setdefault(match["spec"], set()).update(names)
    for match in _JS_MEMBER.finditer(text):
        symbols.setdefault(match["spec"], set()).add(match["name"])
    for match in _JS_NAMESPACE.finditer(text):
        # `const x = require("./m")`: every x.member use is a symbol of the module.
        for use in re.finditer(rf"\b{re.escape(match['alias'])}\.([A-Za-z_$][\w$]*)", text):
            symbols.setdefault(match["spec"], set()).add(use.group(1))
        symbols.setdefault(match["spec"], set())
    for match in _JS_SPECIFIER.finditer(text):
        spec = match["spec"]
        if not spec.startswith("."):
            continue  # stdlib, node: builtins and pinned npm packages
        target = js_resolve(path, spec)
        if target is None:
            problems.append(f"unresolvable import {spec!r}")
        else:
            found.append((target, symbols.get(spec, {"*"}) or {"*"}, spec))
    if _JS_DYNAMIC.search(text):
        problems.append("non-literal require(): closure cannot be verified")
    return found, problems


def main() -> int:
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    archived = set(manifest)
    errors: list[str] = []
    used_allow: set[tuple[str, str]] = set()
    edges = 0
    for name in sorted(archived):
        path = ROOT / name
        if not path.exists():
            errors.append(f"{name}: listed in the manifest but missing")
            continue
        if path.suffix in PY_EXT:
            imports = [(t, s, d) for t, s, d in python_imports(path) if t is not None]
            problems: list[str] = []
        elif path.suffix in (".cjs", ".ts", ".tsx", ".js", ".cts"):
            imports, problems = js_imports(path)
        else:
            continue  # JSON data has no imports
        errors += [f"{name}: {p}" for p in problems]
        for target, symbols, spec in imports:
            edges += 1
            target_name = rel(target)
            if target_name in archived or target_name == name:
                continue
            key = (name, target_name)
            if key not in ALLOWLIST:
                errors.append(
                    f"{name} imports {target_name} ({spec}), which is not in {MANIFEST.name}. "
                    "Freeze it into the manifest (new version) or review an ALLOWLIST entry."
                )
                continue
            used_allow.add(key)
            allowed, _ = ALLOWLIST[key]
            extra = (
                set() if "*" in allowed else (symbols - allowed if "*" not in symbols else {"*"})
            )
            if extra:
                errors.append(
                    f"{name} uses {sorted(extra)} from allowlisted {target_name}; "
                    f"only {sorted(allowed)} is permitted"
                )
    for key in sorted(set(ALLOWLIST) - used_allow):
        errors.append(f"stale ALLOWLIST entry (edge no longer exists): {key[0]} -> {key[1]}")
    if errors:
        print("Archived-module closure violations:", *errors, sep="\n  ", file=sys.stderr)
        return 1
    print(
        f"Archived closure verified: {len(archived)} files, {edges} local import edges, "
        f"{len(used_allow)} allowlisted"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
