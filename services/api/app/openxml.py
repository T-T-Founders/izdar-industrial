"""Bounded SpreadsheetML transport using only the Python standard library.

No formula evaluation, external links, DTDs, macros, ZIP64 or encrypted archives.
Excel serial dates are interpreted as UTC by the import contract (not local time).
"""

from __future__ import annotations

import io
import math
import posixpath
import re
import zipfile
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape, quoteattr

NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
MAX_PART = 8 * 1024 * 1024
MAX_EXPANDED = 16 * 1024 * 1024
MAX_SHEET_ROW = 5016
MAX_COLUMNS = 64


def _xml(data: bytes) -> ET.Element:
    text = data.decode("utf-8-sig")
    if re.search(r"<!DOCTYPE|<!ENTITY", text, re.I) or "\x00" in text:
        raise ValueError("DTD/entities and NUL are forbidden in XLSX XML")
    root = ET.fromstring(text)
    if sum(1 for _ in root.iter()) > 150000:
        raise ValueError("XLSX XML has too many elements")
    return root


def _parts(data: bytes) -> dict[str, bytes]:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            infos = archive.infolist()
            if not infos or len(infos) > 256 or sum(i.file_size for i in infos) > MAX_EXPANDED:
                raise ValueError("XLSX archive exceeds expansion limits")
            result = {}
            for item in infos:
                name = item.filename
                if (
                    name in result
                    or name.startswith("/")
                    or "\\" in name
                    or any(p in ("..", ".", "") for p in name.rstrip("/").split("/"))
                    or item.flag_bits & 1
                    or item.compress_type not in (0, 8)
                    or item.file_size > MAX_PART
                    or item.extract_version >= 45
                ):
                    raise ValueError("Unsupported or unsafe XLSX ZIP entry")
                if name.endswith("/"):
                    continue
                # Read with a hard bound as well as checking advertised sizes/CRC.
                with archive.open(item) as part:
                    body = part.read(MAX_PART + 1)
                if len(body) != item.file_size or len(body) > MAX_PART:
                    raise ValueError("XLSX ZIP entry size mismatch")
                result[name] = body
            if any("vbaproject" in name.lower() for name in result):
                raise ValueError("Macros are not supported")
            for name, body in result.items():
                if name.endswith(".rels"):
                    if any(r.get("TargetMode") == "External" for r in _xml(body)):
                        raise ValueError("External XLSX relationships are forbidden")
            return result
    except (zipfile.BadZipFile, KeyError, ET.ParseError, UnicodeError, RuntimeError) as exc:
        raise ValueError("Malformed XLSX archive/XML") from exc


def _date_style(fmt: str) -> bool:
    fmt = re.sub(r'"[^"]*"|\\.|\[[^\]]*\]', "", fmt).lower()
    return bool(re.search(r"[ydhs]", fmt))


def excel_date(raw: str, date1904: bool) -> str:
    try:
        serial = float(raw)
        if (
            not math.isfinite(serial)
            or serial < 0
            or serial > 2958465
            or (not date1904 and 60 <= serial < 61)
        ):
            raise ValueError("Unsupported Excel date (including fictional 1900-02-29)")
        base = (
            datetime(1904, 1, 1, tzinfo=timezone.utc)
            if date1904
            else datetime(1899, 12, 31, tzinfo=timezone.utc)
        )
        if not date1904 and serial >= 61:
            serial -= 1
        dt = base + timedelta(milliseconds=math.floor(serial * 86400000 + 0.5))
        return (
            dt.isoformat(timespec="milliseconds").replace(".000+00:00", "Z").replace("+00:00", "Z")
        )
    except (OverflowError, ValueError) as exc:
        raise ValueError("Invalid Excel serial date") from exc


def read_workbook(data: bytes) -> list[tuple[str, list[list[str]]]]:
    """Read sheets in workbook order; bounded sparse coordinates, not dimensions."""
    parts = _parts(data)
    try:
        book = _xml(parts["xl/workbook.xml"])
        relationships = {r.get("Id"): r for r in _xml(parts["xl/_rels/workbook.xml.rels"])}
        shared = []
        if "xl/sharedStrings.xml" in parts:
            shared = [
                "".join(n.text or "" for n in si.iter(f"{{{NS}}}t"))
                for si in _xml(parts["xl/sharedStrings.xml"])
            ]
        date_styles = []
        if "xl/styles.xml" in parts:
            styles = _xml(parts["xl/styles.xml"])
            formats = {
                int(n.attrib["numFmtId"]): n.get("formatCode", "")
                for n in styles.findall(f"{{{NS}}}numFmts/{{{NS}}}numFmt")
            }
            for xf in styles.findall(f"{{{NS}}}cellXfs/{{{NS}}}xf"):
                fmt = int(xf.get("numFmtId", "0"))
                date_styles.append(
                    fmt in (*range(14, 23), 45, 46, 47) or _date_style(formats.get(fmt, ""))
                )
        props = book.find(f"{{{NS}}}workbookPr")
        date1904 = props is not None and props.get("date1904") in ("1", "true")
        result = []
        for sheet in book.findall(f"{{{NS}}}sheets/{{{NS}}}sheet"):
            relation = relationships[sheet.get(f"{{{REL}}}id")]
            if not relation.get("Type", "").endswith("/worksheet"):
                raise ValueError("Unsupported workbook sheet type")
            target = relation.get("Target", "")
            part = target.lstrip("/") if target.startswith("/xl/") else posixpath.join("xl", target)
            if ".." in part.split("/") or part not in parts:
                raise ValueError("Invalid worksheet relationship")
            rows: dict[int, list[str]] = {}
            for row in _xml(parts[part]).findall(f"{{{NS}}}sheetData/{{{NS}}}row"):
                row_no = int(row.get("r", "0"))
                if row_no < 1 or row_no > MAX_SHEET_ROW or row_no in rows:
                    raise ValueError("XLSX row coordinate exceeds limits or is duplicated")
                cells: dict[int, str] = {}
                for cell in row.findall(f"{{{NS}}}c"):
                    address = re.fullmatch(r"([A-Z]{1,3})([1-9][0-9]*)", cell.get("r", ""))
                    if not address or int(address[2]) != row_no:
                        raise ValueError("Invalid XLSX cell coordinate")
                    col = 0
                    for ch in address[1]:
                        col = col * 26 + ord(ch) - 64
                    if col > MAX_COLUMNS or col in cells:
                        raise ValueError("XLSX column exceeds limits or is duplicated")
                    if cell.find(f"{{{NS}}}f") is not None:
                        raise ValueError("XLSX formulas are not accepted; upload values only")
                    raw = cell.findtext(f"{{{NS}}}v", "")
                    kind = cell.get("t", "n")
                    style = int(cell.get("s", "0"))
                    if kind == "s":
                        if not raw.isdecimal() or int(raw) >= len(shared):
                            raise ValueError("Invalid shared string index")
                        value = shared[int(raw)]
                    elif kind == "inlineStr":
                        value = "".join(n.text or "" for n in cell.iter(f"{{{NS}}}t"))
                    elif kind == "n":
                        if raw:
                            try:
                                if not Decimal(raw).is_finite():
                                    raise ValueError("Nonfinite XLSX number")
                            except InvalidOperation as exc:
                                raise ValueError("Malformed XLSX numeric cell") from exc
                        value = (
                            excel_date(raw, date1904)
                            if raw and style < len(date_styles) and date_styles[style]
                            else raw
                        )
                    elif kind in ("str", "d", "b", "e"):
                        value = raw  # invalid observations remain row-level findings
                    else:
                        raise ValueError("Unsupported XLSX cell type")
                    if len(value) > 32767 or "\x00" in value:
                        raise ValueError("XLSX cell exceeds text limits")
                    cells[col] = value
                rows[row_no] = [cells.get(c, "") for c in range(1, max(cells, default=0) + 1)]
            result.append(
                (
                    sheet.get("name", ""),
                    [rows.get(r, []) for r in range(1, max(rows, default=0) + 1)],
                )
            )
        return result
    except (KeyError, TypeError, ET.ParseError, UnicodeError, IndexError) as exc:
        raise ValueError("Malformed XLSX workbook") from exc


def write_workbook(sheets: list[tuple[str, list[list]]]) -> bytes:
    """Produce inert numeric/inline-string cells; never formulas or hyperlinks."""
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:

        def put(name: str, body: str):
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            # ZipInfo records the host OS (0 on Windows, 3 elsewhere): pin it so the same export
            # has the same bytes and SHA-256 on every server.
            info.create_system = 0
            archive.writestr(info, body.encode("utf-8"))

        put(
            "[Content_Types].xml",
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            + "".join(
                f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                for i in range(1, len(sheets) + 1)
            )
            + "</Types>",
        )
        put(
            "_rels/.rels",
            f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        )
        put(
            "xl/workbook.xml",
            f'<workbook xmlns="{NS}" xmlns:r="{REL}"><sheets>'
            + "".join(
                f'<sheet name={quoteattr(name)} sheetId="{i}" r:id="rId{i}"/>'
                for i, (name, _) in enumerate(sheets, 1)
            )
            + "</sheets></workbook>",
        )
        put(
            "xl/_rels/workbook.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + "".join(
                f'<Relationship Id="rId{i}" Type="{REL}/worksheet" Target="worksheets/sheet{i}.xml"/>'
                for i in range(1, len(sheets) + 1)
            )
            + "</Relationships>",
        )
        for i, (_, rows) in enumerate(sheets, 1):
            body = []
            for r, values in enumerate(rows, 1):
                cells = []
                for c, value in enumerate(values, 1):
                    col, n = "", c
                    while n:
                        n, rem = divmod(n - 1, 26)
                        col = chr(65 + rem) + col
                    ref = f"{col}{r}"
                    if (
                        isinstance(value, (int, float))
                        and not isinstance(value, bool)
                        and math.isfinite(value)
                    ):
                        cells.append(f'<c r="{ref}"><v>{value}</v></c>')
                    else:
                        text = "" if value is None else str(value)
                        text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)
                        # Match Desktop for source text XML 1.0 cannot encode.
                        # A raw CR (including the CR in CRLF) would become LF
                        # before parsing. Escape it after literal ampersands.
                        text = re.sub(r"[\ud800-\udfff\ufffe\uffff]", "\ufffd", text)
                        text = escape(text, {"\r": "&#13;"})
                        cells.append(
                            f'<c r="{ref}" t="inlineStr"><is><t xml:space="preserve">{text}</t></is></c>'
                        )
                body.append(f'<row r="{r}">' + "".join(cells) + "</row>")
            put(
                f"xl/worksheets/sheet{i}.xml",
                f'<worksheet xmlns="{NS}"><sheetData>' + "".join(body) + "</sheetData></worksheet>",
            )
    return output.getvalue()
