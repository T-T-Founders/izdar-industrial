"""Normalised meaning of one engine's import result, and the difference between two of them."""

from __future__ import annotations

import json
import re

# ---- normalisation -----------------------------------------------------------------------------
REFUSALS = [
    ("lossy", r"cannot be represented as a number|нельзя представить числом"),
    ("range", r"слишком близко к границе диапазона|too close to a range bound"),
    (
        "facility",
        r"must match the selected facility code|^В файле площадка|^В файле есть строка без кода площадки|does not match facility",
    ),
    (
        "storage_limits",
        r"exceeds storage field limits|^Текст не помещается в хранилище|^Имя файла длиннее 255 символов",
    ),
    # Accepted input profile (services/api/app/input_profile.py): the same text on every engine.
    ("profile:delimiter", r"^Разделитель столбцов в строке заголовка читается неоднозначно"),
    ("profile:line_endings", r"^В файле смешаны разные переводы строк"),
    ("profile:whitespace", r"^Символ U\+[0-9A-F]{4,6} в строке \d+ программы читают по-разному"),
    ("profile:quote", r"^Нарушена структура CSV: кавычка внутри значения без кавычек"),
    (
        "profile:field_size",
        r"^Нарушена структура CSV: (значение длиннее 131072 символов|строка длиннее 262144 байт)",
    ),
    ("profile:leading_blank", r"^Перед строкой заголовка есть пустые строки"),
    ("profile:digits", r"^Цифры не из набора 0–9 в поле"),
    ("profile:year_zero", r"^Год 0000 в поле observed_at_utc"),
    (
        "filename",
        r"Требуется файл \.csv|precheck:precheck\.type|Неверное имя файла|filename is required",
    ),
    ("size", r"Размер файла превышает|precheck:precheck\.size|Upload exceeds the size limit"),
    ("empty_file", r"Пустой CSV-файл|precheck:precheck\.empty"),
    ("no_rows", r"В файле нет измерений|В файле нет строк"),
    ("nul", r"Бинарные данные или NUL"),
    ("encoding", r"кодировке UTF-8 или Windows-1251"),
    ("structure", r"Нарушена структура CSV"),
    ("columns", r"Столбцы не совпадают"),
    ("max_rows", r"Максимум 5000 строк"),
    ("xlsx", r"Требуется XLSX|Не удалось прочитать XLSX|intake\.unsupportedCellType"),
    ("duplicate", r"already imported|Duplicate import|уже сохранён"),
]


def refusal_class(message: str) -> str:
    for name, pattern in REFUSALS:
        if re.search(pattern, message):
            if name == "xlsx":
                if "intake.unsupportedCellType" in message:
                    return "xlsx:Unsupported XLSX cell type"
                detail = message.split("XLSX: ", 1)[1] if "XLSX: " in message else "size/name"
                return "xlsx:" + re.sub(r"\s+", " ", detail)[:80]
            return name
    return "other:" + message[:80]


MASSES = {"value_kg", "total_kg", "expected_kg"}


def num(key, value):
    """Masses as floats (JSON from JS writes 12.0 as 12); -0.0 and 0 carry the same meaning."""
    if key in MASSES and isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value) if value != 0 else 0.0
    return value


def norm_issue(issue: dict) -> dict:
    return {k: num(k, v) for k, v in issue.items()}


def normalise(result: dict) -> dict:
    if result["status"] != "accepted":
        out = {
            "status": result["status"],
            "class": refusal_class(result.get("message", ""))
            if result["status"] == "refused"
            else "crash",
        }
        out["message"] = result.get("message", "")
        return out
    records = [{k: num(k, v) for k, v in r.items()} for r in result["records"]]
    issues = sorted(
        (norm_issue(i) for i in result["issues"]),
        key=lambda i: (i["row"], i["field"], i["code"], json.dumps(i, sort_keys=True)),
    )
    return {
        "status": "accepted",
        "sha256": result["sha256"],
        "summary": result["summary"],
        "records": records,
        "issues": issues,
        "totals": [{k: num(k, v) for k, v in t.items()} for t in result["totals"]],
        "timeline": [{k: num(k, v) for k, v in t.items()} for t in result["timeline"]],
        **({"integrity": result["integrity"]} if "integrity" in result else {}),
    }


def describe(n: dict) -> str:
    return (
        f"accepted({n['summary']['rows']} rows)"
        if n["status"] == "accepted"
        else f"{n['status']}:{n['class']}"
    )


def report_diff(a: dict, b: dict) -> list[str]:
    """Kinds of difference between two normalised results (empty when they mean the same)."""
    if a["status"] != b["status"]:
        return [f"outcome:{describe(a)}|{describe(b)}"]
    if a["status"] != "accepted":
        return [] if a["class"] == b["class"] else [f"refusal:{a['class']}|{b['class']}"]
    kinds = []
    if a["sha256"] != b["sha256"]:
        kinds.append("sha256")
    rows_a = {r["row"]: r for r in a["records"]}
    rows_b = {r["row"]: r for r in b["records"]}
    if rows_a.keys() != rows_b.keys():
        kinds.append("records.rows")
    for row in rows_a.keys() & rows_b.keys():
        for key in sorted(rows_a[row].keys() | rows_b[row].keys()):
            if rows_a[row].get(key) != rows_b[row].get(key):
                kinds.append(f"records.{key}")
    ia = {json.dumps(i, sort_keys=True) for i in a["issues"]}
    ib = {json.dumps(i, sort_keys=True) for i in b["issues"]}
    for only, label in ((ia - ib, "missing"), (ib - ia, "extra")):
        for text in only:
            kinds.append(f"issues.{label}:{json.loads(text)['code']}")
    for key in ("summary", "totals", "timeline"):
        if a[key] != b[key]:
            kinds.append(key)
    return sorted(set(kinds))
