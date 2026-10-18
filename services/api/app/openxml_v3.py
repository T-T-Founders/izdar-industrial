"""Bounded SpreadsheetML reader ``openxml-v4``: openxml_v2 with typed boolean and error cells.

``openxml_v2`` (frozen; conversion ``openxml-v3``) hands the raw ``<v>`` text of every cell type to
the canonical table, so ``<c t="b"><v>1</v></c>`` in the value column became the number 1 and an
error cell kept its text only by accident. This module keeps the cell type like Desktop
intake-v4 does:

* ``t="b"``: ``1`` -> ``TRUE``, ``0`` -> ``FALSE``, anything else rejects the workbook;
* ``t="e"``: the ``#...`` error literal as text, anything else rejects the workbook;
* in the value column a literal that cannot survive the conversion to a double (``1e-400`` -> 0,
  ``1e999`` -> infinity) becomes ``unrepresentable:<literal>`` text (see ``lossless``);
  the validator then rejects the row as ``invalid_number`` with the literal visible.

Everything else (ZIP/XML limits, namespaces, shared strings, Excel dates, headers, limits) is the
openxml_v2 reader, used unchanged. Excel and the validator frozen at v5 are not touched.
"""

from __future__ import annotations

import csv
import io
import math
import re
from collections.abc import Callable

from .openxml_v2 import (
    _CELL,
    _DATE_LETTERS,
    _DIGITS,
    _FORMAT_NOISE,
    _NUMBER,
    NS,
    REL,
    Sheet,
    _checked_part,
    _child,
    _children,
    _fail,
    _inflate,
    _Node,
    _ns_attr,
    _texts,
    _trim,
    _utf16_len,
    _xml,
    _zip_entries,
    canonical_result as canonical_result_v2,
    excel_date,
    table_csv,
)

LOSSY_PREFIX = "unrepresentable:"
_EXPONENT = re.compile(r"[+-]?(?:[0-9]+(?:[.,][0-9]*)?|[.,][0-9]+)[eE][+-]?[0-9]+")
_PLAIN = re.compile(r"[+-]?[0-9]{1,400}(?:[.,][0-9]{0,400})?")
_MIN_NORMAL = 2.2250738585072014e-308


def lossless(text: str) -> str:
    """The cell text, or ``unrepresentable:<literal>`` if its digits do not survive a double.

    Same rule as Desktop intake-v4 ``lossless``: only decimal literals are looked at, and a
    non-zero mantissa that becomes 0, a subnormal or infinity is lost.
    """
    token = _trim(text)
    if not (_EXPONENT.fullmatch(token) or _PLAIN.fullmatch(token)):
        return text
    number = float(token.replace(",", "."))
    mantissa = re.split("[eE]", token)[0]
    lost = not math.isfinite(number) or (
        re.search("[1-9]", mantissa) is not None and (number == 0 or abs(number) < _MIN_NORMAL)
    )
    return LOSSY_PREFIX + token if lost else text


def _workbook(parts: dict[str, str]) -> list[Sheet]:
    def get(name: str) -> _Node:
        if name not in parts:
            _fail("Missing XLSX part: " + name)
        return _xml(parts[name])

    def main(name: str, tag: str) -> _Node:
        node = get(name)
        if node.tag != tag or node.ns != NS:
            _fail(
                f"Unsupported XLSX namespace or root element in {name} "
                "(SpreadsheetML main namespace required)"
            )
        return node

    for name in parts:
        if re.search("vbaproject", name, re.I | re.A):
            _fail("XLSX macros are forbidden")
        if name.endswith(".rels") and any(
            n.attrs.get("TargetMode") == "External" for n in get(name).children
        ):
            _fail("External XLSX relationships are forbidden")
    book = main("xl/workbook.xml", "workbook")
    rels = {
        n.attrs["Id"]: n.attrs
        for n in get("xl/_rels/workbook.xml.rels").children
        if "Id" in n.attrs
    }
    shared = (
        [_texts(si) for si in _children(main("xl/sharedStrings.xml", "sst"), "si")]
        if "xl/sharedStrings.xml" in parts
        else []
    )
    dates: list[bool] = []
    if "xl/styles.xml" in parts:
        style = main("xl/styles.xml", "styleSheet")
        formats: dict[int, str | None] = {}
        for n in _children(_child(style, "numFmts"), "numFmt"):
            if not _DIGITS.fullmatch(n.attrs.get("numFmtId", "")):
                _fail("Invalid XLSX number format id")
            formats[int(n.attrs["numFmtId"])] = n.attrs.get("formatCode")
        for n in _children(_child(style, "cellXfs"), "xf"):
            if "numFmtId" in n.attrs and not _DIGITS.fullmatch(n.attrs["numFmtId"]):
                _fail("Invalid XLSX number format id")
            ident = int(n.attrs.get("numFmtId") or 0)
            fmt = _FORMAT_NOISE.sub("", formats.get(ident) or "")
            dates.append(
                14 <= ident <= 22 or ident in (45, 46, 47) or bool(_DATE_LETTERS.search(fmt))
            )
    props = _child(book, "workbookPr")
    date1904 = props is not None and props.attrs.get("date1904") in ("1", "true")
    sheets: list[Sheet] = []
    for sheet in _children(_child(book, "sheets"), "sheet"):
        ident = _ns_attr(sheet, REL, "id")
        rel = rels.get(ident) if ident is not None else None
        if rel is None or not rel.get("Type", "").endswith("/worksheet"):
            _fail("Unsupported XLSX sheet relationship")
        target = rel.get("Target") or ""
        part = target[1:] if target.startswith("/xl/") else "xl/" + target
        if ".." in part.split("/"):
            _fail("Unsafe XLSX sheet relationship")
        rows: dict[int, list[str]] = {}
        flagged: set[tuple[int, int]] = set()
        for row in _children(_child(main(part, "worksheet"), "sheetData"), "row"):
            if not _DIGITS.fullmatch(row.attrs.get("r", "")):
                _fail("XLSX row coordinate limit/duplicate")
            rn = int(row.attrs["r"])
            if rn < 1 or rn > 5016 or rn in rows:
                _fail("XLSX row coordinate limit/duplicate")
            cells: dict[int, str] = {}
            for c in _children(row, "c"):
                ref = _CELL.fullmatch(c.attrs.get("r") or "")
                if ref is None or int(ref.group(2)) != rn:
                    _fail("Invalid XLSX cell coordinate")
                col = 0
                for ch in ref.group(1):
                    col = col * 26 + ord(ch) - 64
                if col > 64 or col in cells:
                    _fail("XLSX column coordinate limit/duplicate")
                if _child(c, "f") is not None:
                    _fail("XLSX formulas are not accepted; upload values only")
                v = _child(c, "v")
                raw = (v.text if v is not None else "") or ""
                kind = c.attrs.get("t") or "n"
                if "s" in c.attrs and not _DIGITS.fullmatch(c.attrs["s"]):
                    _fail("Invalid XLSX style index")
                style_index = int(c.attrs.get("s") or 0)
                if kind == "s":
                    if not _DIGITS.fullmatch(raw) or int(raw) >= len(shared):
                        _fail("Invalid XLSX shared string index")
                    value = shared[int(raw)]
                elif kind == "inlineStr":
                    value = _texts(c)
                elif kind == "n":
                    if raw and (not _NUMBER.fullmatch(raw) or not math.isfinite(float(raw))):
                        _fail("Invalid XLSX numeric cell")
                    is_date = bool(raw) and style_index < len(dates) and dates[style_index]
                    value = excel_date(raw, date1904) if is_date else raw
                    if is_date:
                        flagged.add((rn - 1, col - 1))
                elif kind == "b":
                    # A boolean is TRUE/FALSE, never the 1/0 it is stored as: in the value column
                    # the validator then rejects it (invalid_number) as Desktop intake-v4 does.
                    value = (
                        "TRUE"
                        if raw == "1"
                        else "FALSE"
                        if raw == "0"
                        else _fail("Invalid XLSX boolean cell")
                    )
                elif kind == "e":
                    value = raw if raw.startswith("#") else _fail("Invalid XLSX error cell")
                elif kind in ("str", "d"):
                    value = raw
                else:
                    _fail("Unsupported XLSX cell type")
                if _utf16_len(value) > 32767 or "\x00" in value:
                    _fail("XLSX text cell limit")
                cells[col] = value
            rows[rn] = [cells.get(i, "") for i in range(1, max(cells, default=0) + 1)]
        grid = [rows.get(r, []) for r in range(1, max(rows, default=0) + 1)]
        sheets.append((sheet.attrs.get("name") or "", grid, flagged))
    return sheets


def read_workbook(data: bytes) -> list[Sheet]:
    """Sheets in workbook order as (name, rows, Excel-serial-date cell coordinates)."""
    try:
        parts: dict[str, str] = {}
        for entry in _zip_entries(data):
            parts[entry.name] = _checked_part(entry, _inflate(entry))
        return _workbook(parts)
    except (ValueError, KeyError, IndexError, TypeError, RecursionError, OverflowError) as exc:
        if isinstance(exc, ValueError):
            raise
        raise ValueError("Malformed XLSX workbook") from exc


def canonical_result(
    sheets: list[Sheet], contract: dict, lower: Callable[[str], str] = str.lower
) -> tuple[bytes, list[int]]:
    """openxml_v2's canonical CSV with the value column passed through ``lossless``."""
    data, excel_rows = canonical_result_v2(sheets, contract, lower)
    table = list(csv.reader(io.StringIO(data.decode("utf-8"), newline="")))
    headers, rows = table[0], table[1:]
    column = headers.index("value")
    for row in rows:
        row[column] = lossless(row[column])
    return table_csv(headers, rows), excel_rows
