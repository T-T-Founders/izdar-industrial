"""Bounded SpreadsheetML reader: line-for-line Python twin of apps/desktop/src/openxml-v3.cjs.

Why a port instead of zipfile/ElementTree: the same workbook must be accepted or rejected, and
must produce the same canonical CSV, in the API, the web client and Desktop. Two different XML
and ZIP parsers disagreed on malformed input (negative style index, whitespace in <v>, 1e999,
deep nesting, "2_0" coordinates, non-ASCII digits, strict-OOXML namespaces). This module therefore
re-implements the JavaScript reader's rules (tokenizer, namespace resolution, ZIP directory checks,
JavaScript whitespace/length semantics) and is exercised against it in the converter-acceptance
parity class (scripts/check-validator-parity.py).

No formula evaluation, external links, DTDs, macros, ZIP64 or encrypted archives. Standard library
only. Frozen once released: any behavioural change is a new module and a new conversion version.

Excel serial dates carry no time zone. They are converted as UTC (historical import contract) but
every row whose timestamp came from one is reported in ``excel_date_rows`` so callers can raise an
``excel_date_assumed_utc`` warning instead of letting the assumption stay silent.
"""

from __future__ import annotations

import math
import re
import zlib
from collections.abc import Callable
from typing import NoReturn
from datetime import datetime, timedelta, timezone

NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
XML_NS = "http://www.w3.org/XML/1998/namespace"
XMLNS_NS = "http://www.w3.org/2000/xmlns/"
MAX_PART = 8 * 1024 * 1024
MAX_EXPANDED = 16 * 1024 * 1024

# ECMAScript WhiteSpace + LineTerminator, i.e. what String.prototype.trim() and /\s/ use.
_WS_CHARS = "\t\n\v\f\r                  　﻿"
_WS = "[" + _WS_CHARS + "]"


def _fail(message: str) -> NoReturn:
    raise ValueError(message)


def _trim(text: str) -> str:
    return text.strip(_WS_CHARS)


def _utf16_len(text: str) -> int:
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def _decode(data: bytes) -> str:
    # TextDecoder("utf-8", {fatal: true}) strips one leading BOM and rejects invalid UTF-8.
    return data.decode("utf-8-sig")


# --------------------------------------------------------------------------- ZIP


class _Entry:
    __slots__ = ("name", "method", "crc", "size", "data")

    def __init__(self, name: str, method: int, crc: int, size: int, data: bytes):
        self.name, self.method, self.crc, self.size, self.data = name, method, crc, size, data


def _zip_entries(data: bytes) -> list[_Entry]:
    length = len(data)
    if length < 22:
        _fail("Malformed XLSX ZIP")

    def u16(n: int) -> int:
        if n < 0 or n + 2 > length:
            _fail("Truncated XLSX ZIP")
        return int.from_bytes(data[n : n + 2], "little")

    def u32(n: int) -> int:
        if n < 0 or n + 4 > length:
            _fail("Truncated XLSX ZIP")
        return int.from_bytes(data[n : n + 4], "little")

    floor = max(0, length - 65557)
    end = length - 22
    while end >= floor and not (u32(end) == 0x06054B50 and end + 22 + u16(end + 20) == length):
        end -= 1
    if end < floor:
        _fail("Missing XLSX ZIP directory")
    count, offset, size = u16(end + 10), u32(end + 16), u32(end + 12)
    if (
        u16(end + 4)
        or u16(end + 6)
        or u16(end + 8) != count
        or not count
        or count > 256
        or offset + size != end
    ):
        _fail("Unsupported XLSX ZIP directory")
    pos, total = offset, 0
    entries: list[_Entry] = []
    names: set[str] = set()
    for _ in range(count):
        if u32(pos) != 0x02014B50 or u16(pos + 6) >= 45:
            _fail("Unsupported XLSX ZIP entry")
        flags, method, crc = u16(pos + 8), u16(pos + 10), u32(pos + 16)
        compressed, expanded = u32(pos + 20), u32(pos + 24)
        nl, extra, comment, local = u16(pos + 28), u16(pos + 30), u16(pos + 32), u32(pos + 42)
        if (
            pos + 46 + nl + extra + comment > end
            or u16(pos + 34)
            or flags & 1
            or method not in (0, 8)
            or expanded > MAX_PART
        ):
            _fail("Unsafe XLSX ZIP entry")
        name = _decode(data[pos + 46 : pos + 46 + nl])
        if (
            name in names
            or name.startswith("/")
            or "\\" in name
            or any(p in ("", "..", ".") for p in re.sub(r"/$", "", name).split("/"))
        ):
            _fail("Unsafe or duplicate XLSX ZIP path")
        names.add(name)
        total += expanded
        if total > MAX_EXPANDED:
            _fail("XLSX archive exceeds expansion limits")
        if u32(local) != 0x04034B50 or u16(local + 8) != method or u16(local + 6) != flags:
            _fail("XLSX local ZIP header mismatch")
        start = local + 30 + u16(local + 26) + u16(local + 28)
        if (
            start + compressed > offset
            or _decode(data[local + 30 : local + 30 + u16(local + 26)]) != name
        ):
            _fail("XLSX ZIP bounds/name mismatch")
        if not (flags & 8) and (
            u32(local + 14) != crc or u32(local + 18) != compressed or u32(local + 22) != expanded
        ):
            _fail("XLSX ZIP size/CRC header mismatch")
        if not name.endswith("/"):
            entries.append(_Entry(name, method, crc, expanded, data[start : start + compressed]))
        pos += 46 + nl + extra + comment
    if pos != end:
        _fail("Malformed XLSX ZIP directory length")
    return entries


def _inflate(entry: _Entry) -> bytes:
    if entry.method == 0:
        return entry.data
    stream = zlib.decompressobj(-15)
    try:
        body = stream.decompress(entry.data, min(MAX_PART, entry.size + 1))
    except zlib.error as exc:
        raise ValueError("Malformed XLSX deflate stream") from exc
    if not stream.eof and stream.unconsumed_tail:
        # Output limit reached: any further output means the part is larger than advertised.
        body += stream.decompress(stream.unconsumed_tail, 1)
    if not stream.eof:
        _fail("Truncated or oversized XLSX deflate stream")
    return body


def _checked_part(entry: _Entry, body: bytes) -> str:
    if len(body) != entry.size or (zlib.crc32(body) & 0xFFFFFFFF) != entry.crc:
        _fail("XLSX ZIP size/CRC mismatch")
    # Only XML parts are decoded; other parts (images, printer data) just keep ZIP bounds/CRC.
    return _decode(body) if re.search(r"\.(xml|rels)$", entry.name) else ""


# --------------------------------------------------------------------------- XML


class _Node:
    __slots__ = ("tag", "ns", "full_tag", "attrs", "scope", "children", "text")

    def __init__(self, tag: str, ns: str, full_tag: str, attrs: dict, scope: dict):
        self.tag, self.ns, self.full_tag, self.attrs, self.scope = tag, ns, full_tag, attrs, scope
        self.children: list[_Node] = []
        self.text = ""


_ENTITY_BAD = re.compile(r"&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)")
_ENTITY = re.compile(r"&([^;]*);")
_CHAR_REF = re.compile(r"#(?:[0-9]+|x[0-9a-fA-F]+)")
_STANDARD = {"amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'"}
_TOKENS = re.compile(r"<!--[\s\S]*?-->|<\?[\s\S]*?\?>|</?[A-Za-z_][^>]*>|[^<]+")
_TAG = re.compile(r"<([A-Za-z_][A-Za-z0-9_:.-]*)([\s\S]*?)(/?)>")
_ATTR = re.compile(
    _WS + r"+([A-Za-z_][A-Za-z0-9_:.-]*)" + _WS + "*=" + _WS + r'*(?:"([^"]*)"|\'([^\']*)\')'
)
_NCNAME = re.compile(r"[A-Za-z_][A-Za-z0-9_.-]*")
_DOCTYPE = re.compile(r"<!DOCTYPE|<!ENTITY|\x00", re.I | re.A)


def _entities(text: str) -> str:
    if _ENTITY_BAD.search(text):
        _fail("Malformed XML entity")

    def replace(match: re.Match[str]) -> str:
        entity = match.group(1)
        if entity in _STANDARD:
            return _STANDARD[entity]
        if not _CHAR_REF.fullmatch(entity):
            _fail("Unknown XML entity")
        n = int(entity[2:], 16) if entity[1] == "x" else int(entity[1:])
        if n <= 0 or n > 0x10FFFF or 0xD800 <= n <= 0xDFFF or (n < 32 and n not in (9, 10, 13)):
            _fail("Invalid XML character")
        return chr(n)

    return _ENTITY.sub(replace, text)


def _qname(name: str) -> tuple[str, str]:
    parts = name.split(":")
    if len(parts) > 2 or any(not _NCNAME.fullmatch(p) for p in parts):
        _fail("Malformed XML name")
    return (parts[0], parts[1]) if len(parts) == 2 else ("", parts[0])


def _xml(text: str, max_nodes: int = 150000) -> _Node:
    if _utf16_len(text) > MAX_PART or _DOCTYPE.search(text):
        _fail("Unsafe XLSX XML")
    document = _Node("document", "", "document", {}, {})
    stack = [document]
    scopes: list[dict[str, str]] = [{"xml": XML_NS}]
    position = count = 0
    while True:
        match = _TOKENS.search(text, position)
        if match is None:
            break
        if match.start() != position:
            _fail("Malformed XML token")
        position = match.end()
        token = match.group(0)
        if token.startswith("<!--") or token.startswith("<?"):
            continue
        if token.startswith("</"):
            if len(stack) == 1 or token != "</" + stack[-1].full_tag + ">":
                _fail("Mismatched XML closing tag")
            stack.pop()
            scopes.pop()
            continue
        if token.startswith("<"):
            tag = _TAG.fullmatch(token)
            if tag is None:
                _fail("Malformed XML tag")
            attrs: dict[str, str] = {}
            at = 0
            while True:
                found = _ATTR.search(tag.group(2), at)
                if found is None:
                    break
                if found.start() != at or found.group(1) in attrs:
                    _fail("Malformed or duplicate XML attribute")
                value = found.group(2) if found.group(2) is not None else found.group(3)
                attrs[found.group(1)] = _entities(value)
                at = found.end()
            if _trim(tag.group(2)[at:]):
                _fail("Malformed XML attributes")
            scope = dict(scopes[-1])
            names: list[str] = []
            for name, value in attrs.items():
                if name == "xmlns":
                    if value in (XML_NS, XMLNS_NS):
                        _fail("Reserved XML namespace binding")
                    scope[""] = value
                elif name.startswith("xmlns:"):
                    prefix = name[6:]
                    if (
                        not _NCNAME.fullmatch(prefix)
                        or prefix == "xmlns"
                        or not value
                        or (prefix == "xml") != (value == XML_NS)
                        or value == XMLNS_NS
                    ):
                        _fail("Invalid XML namespace declaration")
                    scope[prefix] = value
                else:
                    names.append(name)
            prefix, local = _qname(tag.group(1))
            if prefix and prefix not in scope:
                _fail("Undeclared XML namespace prefix")
            expanded: set[tuple[str, str]] = set()
            for name in names:
                attr_prefix, attr_local = _qname(name)
                uri = scope.get(attr_prefix) if attr_prefix else ""
                if uri is None:
                    _fail("Undeclared XML namespace prefix")
                key = (uri or "", attr_local)
                if key in expanded:
                    _fail("Malformed or duplicate XML attribute")
                expanded.add(key)
            node = _Node(
                local,
                (scope.get(prefix) if prefix else scope.get("")) or "",
                tag.group(1),
                attrs,
                scope,
            )
            stack[-1].children.append(node)
            count += 1
            if count > max_nodes or len(stack) > 64:
                _fail("XLSX XML complexity limit")
            if not tag.group(3):
                stack.append(node)
                scopes.append(scope)
        else:
            if _ENTITY_BAD.search(token):
                _fail("Malformed XML entity")
            stack[-1].text += _entities(token)
    if (
        position != len(text)
        or len(stack) != 1
        or len(document.children) != 1
        or _trim(document.text)
    ):
        _fail("Malformed XLSX XML document")
    return document.children[0]


def _children(node: _Node | None, tag: str) -> list[_Node]:
    return [n for n in node.children if n.tag == tag and n.ns == NS] if node else []


def _child(node: _Node | None, tag: str) -> _Node | None:
    found = _children(node, tag)
    return found[0] if found else None


def _texts(node: _Node) -> str:
    return (node.text if node.tag == "t" and node.ns == NS else "") + "".join(
        _texts(n) for n in node.children
    )


def _ns_attr(node: _Node, uri: str, local: str) -> str | None:
    for name, value in node.attrs.items():
        at = name.find(":")
        if (
            at > 0
            and name[at + 1 :] == local
            and name[:at] != "xmlns"
            and node.scope.get(name[:at]) == uri
        ):
            return value
    return None


# --------------------------------------------------------------------------- workbook

_DIGITS = re.compile(r"[0-9]+")
_NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")
_CELL = re.compile(r"([A-Z]{1,3})([1-9][0-9]*)")
_FORMAT_NOISE = re.compile(r'"[^"]*"|\\.|\[[^\]]*\]')
_DATE_LETTERS = re.compile(r"[ydhsYDHS]")

Sheet = tuple[str, list[list[str]], set[tuple[int, int]]]


def excel_date(raw: str, date1904: bool) -> str:
    """Excel serial -> ISO-8601 UTC. Excel stores no zone: callers must flag this as an assumption."""
    serial = float(raw)
    if (
        not math.isfinite(serial)
        or serial < 0
        or serial > 2958465
        or (not date1904 and 60 <= serial < 61)
    ):
        _fail("Invalid Excel serial date")
    if not date1904 and serial >= 61:
        serial -= 1
    scaled = serial * 86400000
    whole = math.floor(scaled)
    millis = whole + 1 if scaled - whole >= 0.5 else whole  # Math.round: ties toward +infinity
    base = (
        datetime(1904, 1, 1, tzinfo=timezone.utc)
        if date1904
        else datetime(1899, 12, 31, tzinfo=timezone.utc)
    )
    moment = base + timedelta(milliseconds=millis)
    text = moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"
    return text.replace(".000Z", "Z")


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
                elif kind in ("str", "d", "b", "e"):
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


# --------------------------------------------------------------------------- canonical table


def table_csv(headers: list[str], rows: list[list[str]]) -> bytes:
    def cell(value: str) -> str:
        return '"' + value.replace('"', '""') + '"' if re.search(r'[",\r\n]', value) else value

    return ("\n".join(",".join(cell(v) for v in row) for row in [headers, *rows]) + "\n").encode()


def canonical_result(
    sheets: list[Sheet], contract: dict, lower: Callable[[str], str] = str.lower
) -> tuple[bytes, list[int]]:
    """Canonical CSV bytes and canonical row numbers (header = 1) whose time was an Excel serial."""
    fields = list(contract["columns"])
    alias = {
        lower(_trim(name)): key for key, names in contract["columns"].items() for name in names
    }
    for _, rows, flagged in sheets:
        if not any(any(_trim(c) for c in row) for row in rows):
            continue
        for i in range(min(15, len(rows))):
            headers = [alias.get(lower(_trim(h)), "") for h in rows[i]]
            if (
                len(headers) != len(fields)
                or len(set(headers)) != len(fields)
                or any(f not in headers for f in fields)
            ):
                continue
            values: list[list[str]] = []
            excel_rows: list[int] = []
            time_column = headers.index("observed_at_utc")
            for j in range(i + 1, len(rows)):
                if not any(_trim(c) for c in rows[j]):
                    continue
                row = list(rows[j])
                while len(row) > len(headers) and not _trim(row[-1]):
                    row.pop()
                row += [""] * (len(headers) - len(row))
                values.append(row)
                if (j, time_column) in flagged:
                    excel_rows.append(len(values) + 1)
            if len(values) > contract["max_rows"]:
                _fail("XLSX exceeds 5,000 records")
            data = table_csv(headers, values)
            if len(data) > contract["max_bytes"]:
                _fail("Canonical XLSX table exceeds 2 MiB")
            return data, excel_rows
        _fail("Contract headers not found in the first 15 rows of the first nonempty sheet")
    _fail("XLSX has no nonempty worksheet")
