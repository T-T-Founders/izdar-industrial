"""Converter-acceptance corpus: crafted XLSX files generated in code (no binaries).

Every case states whether the shared contract must ACCEPT or REJECT the workbook and, for
accepted ones, which canonical CSV and which Excel-serial-date rows come out. The cases are run
through every live XLSX engine (Python openxml-v3, Desktop xlsx-v2.cjs, web xlsx-v3.ts with the
native and the fallback inflater) by scripts/check-validator-parity.py; all of them must agree.
A seeded mutation loop adds machine-made variants: no crash/hang, identical result everywhere.

Synthetic data only. See docs/DATA_CONTRACT.md "XLSX conversion parity".
"""

from __future__ import annotations

import io
import random
import re
import struct
import warnings
import zipfile
from typing import Any

MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG = "http://schemas.openxmlformats.org/package/2006/relationships"
STRICT = "http://purl.oclc.org/ooxml/spreadsheetml/main"
HEADERS = [
    "observation_id",
    "facility_id",
    "source_id",
    "observed_at_utc",
    "indicator",
    "value",
    "unit",
    "status",
]
ROW = ["o1", "PLANTA", "s1", "2026-10-01T10:00:00Z", "CO2", "1.5", "kg", "raw"]
COLS = "ABCDEFGHIJ"

CONTENT_TYPES = (
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="xml" ContentType="application/xml"/></Types>'
)
ROOT_RELS = (
    f'<Relationships xmlns="{PKG}"><Relationship Id="rId1" Type="{REL}/officeDocument" '
    'Target="xl/workbook.xml"/></Relationships>'
)
WORKBOOK = (
    f'<workbook xmlns="{MAIN}" xmlns:r="{REL}"><sheets>'
    '<sheet name="Журнал" sheetId="1" r:id="rId1"/></sheets></workbook>'
)
WORKBOOK_RELS = (
    f'<Relationships xmlns="{PKG}"><Relationship Id="rId1" Type="{REL}/worksheet" '
    'Target="worksheets/sheet1.xml"/></Relationships>'
)
STYLES = (
    f'<styleSheet xmlns="{MAIN}"><numFmts count="1">'
    '<numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>'
    '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="165"/></cellXfs></styleSheet>'
)


def esc(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def inline(ref: str, text: str, extra: str = "") -> str:
    return f'<c r="{ref}" t="inlineStr"{extra}><is><t>{esc(text)}</t></is></c>'


def row_xml(number: int, cells: list[str]) -> str:
    return f'<row r="{number}">' + "".join(cells) + "</row>"


def table_rows(
    data: list[list[str]] | None = None, first: int = 1, headers: list[str] | None = None
) -> list[str]:
    rows = [
        row_xml(first, [inline(f"{COLS[i]}{first}", h) for i, h in enumerate(headers or HEADERS)])
    ]
    for offset, values in enumerate(data if data is not None else [ROW], start=first + 1):
        rows.append(
            row_xml(offset, [inline(f"{COLS[i]}{offset}", v) for i, v in enumerate(values)])
        )
    return rows


def sheet_xml(rows: list[str] | None = None, ns: str = MAIN, tail: str = "") -> str:
    body = "".join(table_rows() if rows is None else rows)
    return f'<worksheet xmlns="{ns}"><sheetData>{body}</sheetData>{tail}</worksheet>'


def base_parts(sheet: str | None = None) -> dict[str, str | bytes]:
    return {
        "[Content_Types].xml": CONTENT_TYPES,
        "_rels/.rels": ROOT_RELS,
        "xl/workbook.xml": WORKBOOK,
        "xl/_rels/workbook.xml.rels": WORKBOOK_RELS,
        "xl/styles.xml": STYLES,
        "xl/worksheets/sheet1.xml": sheet if sheet is not None else sheet_xml(),
    }


def build(
    parts: dict[str, str | bytes], method: int = zipfile.ZIP_DEFLATED, comment: bytes = b""
) -> bytes:
    out = io.BytesIO()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")  # deliberate duplicate names
        with zipfile.ZipFile(out, "w", method) as archive:
            for name, body in parts.items():
                info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                # ZipInfo rewrites os.sep to "/" on Windows; hostile names must
                # reach the converter byte-for-byte on every OS.
                info.filename = name
                info.compress_type = method
                archive.writestr(info, body if isinstance(body, bytes) else body.encode("utf-8"))
            archive.comment = comment
    return out.getvalue()


def csv_of(rows: list[list[str]]) -> str:
    def cell(value: str) -> str:
        return '"' + value.replace('"', '""') + '"' if re.search(r'[",\r\n]', value) else value

    return "\n".join(",".join(cell(v) for v in row) for row in [HEADERS, *rows]) + "\n"


def accept(csv_text: str, excel_rows: list[int] | None = None) -> dict[str, Any]:
    return {"expect": "accept", "csv": csv_text, "excel_date_rows": excel_rows or []}


def reject(reason: str) -> dict[str, Any]:
    return {"expect": "reject", "reason": reason}


BASIC_CSV = csv_of([ROW])


def with_cell(ref: str, xml: str, rows: list[str] | None = None) -> str:
    """Base sheet with the cell at ``ref`` replaced by raw XML."""
    base = rows if rows is not None else table_rows()
    return sheet_xml([re.sub(rf'<c r="{ref}".*?</c>', lambda _: xml, r) for r in base])


def patch(data: bytes, offset_fn) -> bytes:
    buf = bytearray(data)
    offset_fn(buf)
    return bytes(buf)


def central_offsets(data: bytes) -> list[int]:
    return [m.start() for m in re.finditer(b"PK\x01\x02", data)]


def local_offsets(data: bytes) -> list[int]:
    return [m.start() for m in re.finditer(b"PK\x03\x04", data)]


def hand_cases() -> list[tuple[str, bytes, dict[str, Any]]]:  # noqa: C901 - flat corpus
    cases: list[tuple[str, bytes, dict[str, Any]]] = []

    def add(name: str, data: bytes, expectation: dict[str, Any]) -> None:
        cases.append((name, data, expectation))

    def sheet_case(
        name: str, sheet: str, expectation: dict[str, Any], **parts: str | bytes
    ) -> None:
        base = base_parts(sheet)
        base.update(parts)
        add(name, build(base), expectation)

    # ---- valid files ----------------------------------------------------------------------
    add("valid-basic", build(base_parts()), accept(BASIC_CSV))
    add("valid-stored", build(base_parts(), zipfile.ZIP_STORED), accept(BASIC_CSV))
    add("valid-zip-comment", build(base_parts(), comment=b"synthetic"), accept(BASIC_CSV))
    cyr = [
        "Идентификатор измерения",
        "Код площадки",
        "Источник",
        "Время UTC",
        "Вещество",
        "Результат",
        "Единица",
        "Статус",
    ]
    add(
        "valid-cyrillic-headers-title-rows",
        build(
            base_parts(
                sheet_xml(
                    [row_xml(1, [inline("A1", "Журнал (синтетика)")])]
                    + table_rows(first=3, headers=cyr)
                )
            )
        ),
        accept(BASIC_CSV),
    )
    add(
        "valid-uppercase-nbsp-trimmed-headers",
        build(
            base_parts(
                sheet_xml(
                    table_rows(
                        headers=[
                            "OBSERVATION_ID ",
                            " Facility ID",
                            "SOURCE_ID",
                            "Timestamp UTC",
                            "POLLUTANT",
                            "VALUE",
                            "Unit",
                            "STATUS",
                        ]
                    )
                )
            )
        ),
        accept(BASIC_CSV),
    )
    add(
        "valid-header-in-row-15",
        build(base_parts(sheet_xml(table_rows(first=15)))),
        accept(BASIC_CSV),
    )
    add(
        "reject-header-in-row-16",
        build(base_parts(sheet_xml(table_rows(first=16)))),
        reject("Contract headers not found"),
    )
    add(
        "reject-header-unit-separator-not-trimmed",
        build(base_parts(sheet_xml(table_rows(headers=["observation_id\x1f"] + HEADERS[1:])))),
        reject("Contract headers not found"),
    )
    add(
        "reject-header-nel-not-trimmed",
        build(base_parts(sheet_xml(table_rows(headers=["observation_id\x85"] + HEADERS[1:])))),
        reject("Contract headers not found"),
    )
    add(
        "reject-duplicate-header",
        build(base_parts(sheet_xml(table_rows(headers=HEADERS[:7] + ["unit"])))),
        reject("Contract headers not found"),
    )
    add("reject-no-data-sheet", build(base_parts(sheet_xml([]))), reject("no nonempty worksheet"))
    sparse = [
        row_xml(1, [inline(f"{COLS[i]}1", h) for i, h in enumerate(HEADERS)]),
        row_xml(5, [inline("A5", "o1"), inline("B5", "PLANTA"), inline("E5", "CO2")]),
    ]
    add(
        "valid-sparse-rows-and-cells",
        build(base_parts(sheet_xml(sparse))),
        accept(csv_of([["o1", "PLANTA", "", "", "CO2", "", "", ""]])),
    )
    add(
        "valid-csv-quoting",
        build(
            base_parts(
                sheet_xml(
                    table_rows(
                        [
                            [
                                "o,1",
                                'PLA"NTA',
                                "s\n1",
                                "2026-10-01T10:00:00Z",
                                "CO2",
                                "1\r5",
                                "kg",
                                "raw",
                            ]
                        ]
                    )
                )
            )
        ),
        accept(
            csv_of([["o,1", 'PLA"NTA', "s\n1", "2026-10-01T10:00:00Z", "CO2", "1\r5", "kg", "raw"]])
        ),
    )
    add(
        "valid-trailing-empty-cells-trimmed",
        build(base_parts(sheet_xml(table_rows([ROW + ["", " "]])))),
        accept(BASIC_CSV),
    )
    add(
        "valid-extra-nonempty-cell-kept",
        build(base_parts(sheet_xml(table_rows([ROW + ["x"]])))),
        accept(csv_of([ROW + ["x"]])),
    )

    # ---- Excel serial dates (B-01): read as UTC but always reported ------------------------
    date_row = with_cell("D2", '<c r="D2" s="1"><v>46296</v></c>')
    stamp = "2026-10-01T00:00:00Z"
    dated = [*ROW[:3], stamp, *ROW[4:]]
    add("excel-date-time-column", build(base_parts(date_row)), accept(csv_of([dated]), [2]))
    add(
        "excel-date-fraction-rounding",
        build(base_parts(with_cell("D2", '<c r="D2" s="1"><v>46296.5000001</v></c>'))),
        accept(csv_of([[*ROW[:3], "2026-10-01T12:00:00.009Z", *ROW[4:]]]), [2]),
    )
    add(
        "excel-date-1904",
        build(
            {
                **base_parts(date_row),
                "xl/workbook.xml": WORKBOOK.replace(
                    "<sheets>", '<workbookPr date1904="1"/><sheets>'
                ),
            }
        ),
        accept(csv_of([[*ROW[:3], "2030-10-02T00:00:00Z", *ROW[4:]]]), [2]),
    )
    add(
        "excel-date-in-value-column-not-flagged",
        build(base_parts(with_cell("F2", '<c r="F2" s="1"><v>46296</v></c>'))),
        accept(csv_of([[*ROW[:5], stamp, *ROW[6:]]]), []),
    )
    title_rows = [row_xml(1, ['<c r="A1" s="1"><v>46296</v></c>'])] + table_rows(first=2)
    add(
        "excel-date-in-title-row-not-flagged",
        build(base_parts(sheet_xml(title_rows))),
        accept(BASIC_CSV),
    )
    add(
        "excel-date-text-cell-not-flagged",
        build(
            base_parts(with_cell("D2", '<c r="D2" t="str" s="1"><v>2026-10-01T10:00:00Z</v></c>'))
        ),
        accept(BASIC_CSV),
    )
    add(
        "reject-excel-date-1900-leap-bug",
        build(base_parts(with_cell("D2", '<c r="D2" s="1"><v>60.5</v></c>'))),
        reject("Invalid Excel serial date"),
    )
    add(
        "reject-excel-date-negative",
        build(base_parts(with_cell("D2", '<c r="D2" s="1"><v>-1</v></c>'))),
        reject("Invalid Excel serial date"),
    )
    add(
        "reject-excel-date-out-of-range",
        build(base_parts(with_cell("D2", '<c r="D2" s="1"><v>2958466</v></c>'))),
        reject("Invalid Excel serial date"),
    )

    # ---- B-02: the seven historical Python/JS disagreements --------------------------------
    add(
        "b02-1-negative-style-index",
        build(base_parts(with_cell("D2", '<c r="D2" s="-1"><v>45000</v></c>'))),
        reject("Invalid XLSX style index"),
    )
    add(
        "b02-2-whitespace-in-v",
        build(base_parts(with_cell("F2", '<c r="F2"><v> 1.5 </v></c>'))),
        reject("Invalid XLSX numeric cell"),
    )
    add(
        "b02-3-overflowing-number",
        build(base_parts(with_cell("F2", '<c r="F2"><v>1e999</v></c>'))),
        reject("Invalid XLSX numeric cell"),
    )
    deep = "<x>" * 70 + "</x>" * 70
    add(
        "b02-4-xml-nesting-70",
        build(base_parts(sheet_xml(None, tail=f"<extLst>{deep}</extLst>"))),
        reject("complexity limit"),
    )
    shallow = "<x>" * 60 + "</x>" * 60
    add(
        "valid-xml-nesting-60",
        build(base_parts(sheet_xml(None, tail=f"<extLst>{shallow}</extLst>"))),
        accept(BASIC_CSV),
    )
    add(
        "b02-5-underscore-row-number",
        build(
            base_parts(sheet_xml([r.replace('<row r="2">', '<row r="2_0">') for r in table_rows()]))
        ),
        reject("XLSX row coordinate"),
    )
    shared = f'<sst xmlns="{MAIN}"><si><t>o1</t></si></sst>'
    sst_cell = lambda digit: sheet_xml(
        [table_rows()[0], row_xml(2, [f'<c r="A2" t="s"><v>{digit}</v></c>'])]
    )  # noqa: E731
    add(
        "valid-shared-string-index",
        build({**base_parts(sst_cell("0")), "xl/sharedStrings.xml": shared}),
        accept(csv_of([["o1", "", "", "", "", "", "", ""]])),
    )
    add(
        "b02-6-non-ascii-digit-shared-index",
        build({**base_parts(sst_cell("٠")), "xl/sharedStrings.xml": shared}),
        reject("shared string index"),
    )
    strict_book = WORKBOOK.replace(MAIN, STRICT)
    strict_sheet = sheet_xml(ns=STRICT)
    add(
        "b02-7-strict-ooxml-namespace",
        build({**base_parts(strict_sheet), "xl/workbook.xml": strict_book}),
        reject("namespace"),
    )
    add(
        "reject-foreign-namespace-worksheet",
        build(base_parts(sheet_xml(ns="urn:example:not-spreadsheetml"))),
        reject("namespace"),
    )
    add(
        "reject-foreign-namespace-sharedstrings",
        build(
            {
                **base_parts(),
                "xl/sharedStrings.xml": f'<sst xmlns="{STRICT}"><si><t>x</t></si></sst>',
            }
        ),
        reject("namespace"),
    )
    add(
        "reject-wrong-root-element",
        build(base_parts(f'<sheet xmlns="{MAIN}"><sheetData/></sheet>')),
        reject("root element"),
    )

    # ---- numeric / attribute strictness ------------------------------------------------------
    for label, token, ok in [
        ("leading-zeros", "007", True),
        ("leading-dot", ".5", True),
        ("trailing-dot", "1.", True),
        ("exponent", "1E3", True),
        ("plus-sign", "+5", True),
        ("negative-zero", "-0", True),
        ("hex", "0x10", False),
        ("underscore", "1_0", False),
        ("arabic-indic", "١٢", False),
        ("fullwidth", "１", False),
        ("nan", "NaN", False),
        ("infinity", "Infinity", False),
        ("comma", "1,5", False),
        ("double-dot", "1..5", False),
        ("exponent-only", "e5", False),
    ]:
        cell = f'<c r="F2"><v>{token}</v></c>'
        add(
            f"number-{label}",
            build(base_parts(with_cell("F2", cell))),
            accept(csv_of([[*ROW[:5], token, *ROW[6:]]]))
            if ok
            else reject("Invalid XLSX numeric cell"),
        )
    for label, attr in [
        ("empty", 's=""'),
        ("plus", 's="+1"'),
        ("decimal", 's="1.0"'),
        ("letters", 's="x"'),
        ("space", 's=" 1"'),
        ("hex", 's="0x1"'),
    ]:
        add(
            f"style-{label}",
            build(base_parts(with_cell("F2", f'<c r="F2" {attr}><v>1.5</v></c>'))),
            reject("Invalid XLSX style index"),
        )
    add(
        "style-out-of-range-is-plain-number",
        build(base_parts(with_cell("F2", '<c r="F2" s="99"><v>1.5</v></c>'))),
        accept(BASIC_CSV),
    )
    add(
        "style-zero-padded",
        build(base_parts(with_cell("F2", '<c r="F2" s="0"><v>1.5</v></c>'))),
        accept(BASIC_CSV),
    )
    bad_fmt = STYLES.replace('numFmtId="165" formatCode', 'numFmtId="1_65" formatCode')
    add(
        "reject-numfmt-id-underscore",
        build({**base_parts(), "xl/styles.xml": bad_fmt}),
        reject("number format id"),
    )
    bad_xf = STYLES.replace('<xf numFmtId="165"/>', '<xf numFmtId="-1"/>')
    add(
        "reject-xf-numfmt-negative",
        build({**base_parts(), "xl/styles.xml": bad_xf}),
        reject("number format id"),
    )
    add(
        "valid-no-styles-part",
        build({k: v for k, v in base_parts().items() if k != "xl/styles.xml"}),
        accept(BASIC_CSV),
    )

    # ---- coordinates -----------------------------------------------------------------------
    def coord_case(name: str, rows_xml: list[str], expectation: dict[str, Any]) -> None:
        add(name, build(base_parts(sheet_xml(rows_xml))), expectation)

    coord_case(
        "reject-row-zero",
        [r.replace('<row r="2">', '<row r="0">') for r in table_rows()],
        reject("row coordinate"),
    )
    coord_case(
        "reject-row-missing-r",
        [r.replace('<row r="2">', "<row>") for r in table_rows()],
        reject("row coordinate"),
    )
    coord_case(
        "reject-row-5017",
        table_rows() + [row_xml(5017, [inline("A5017", "x")])],
        reject("row coordinate"),
    )
    coord_case(
        "valid-row-5016",
        table_rows() + [row_xml(5016, [inline("A5016", "x")])],
        accept(csv_of([ROW, ["x", "", "", "", "", "", "", ""]])),
    )
    coord_case(
        "reject-duplicate-row",
        table_rows() + [row_xml(2, [inline("A2", "x")])],
        reject("row coordinate"),
    )
    coord_case(
        "reject-lowercase-cell-ref",
        [r.replace('r="A2"', 'r="a2"') for r in table_rows()],
        reject("cell coordinate"),
    )
    coord_case(
        "reject-cell-ref-row-mismatch",
        [r.replace('r="A2"', 'r="A3"') for r in table_rows()],
        reject("cell coordinate"),
    )
    coord_case(
        "reject-cell-ref-leading-zero",
        [r.replace('r="A2"', 'r="A02"') for r in table_rows()],
        reject("cell coordinate"),
    )
    coord_case(
        "reject-duplicate-column",
        [r.replace('r="B2"', 'r="A2"') for r in table_rows()],
        reject("column coordinate"),
    )
    coord_case(
        "reject-column-65",
        table_rows() + [row_xml(3, [inline("BM3", "x")])],
        reject("column coordinate"),
    )
    coord_case(
        "valid-column-64", table_rows() + [row_xml(3, [inline("BL3", "x")])], accept(_wide_csv())
    )
    coord_case(
        "valid-row-leading-zero",
        [r.replace('<row r="2">', '<row r="02">') for r in table_rows()],
        accept(BASIC_CSV),
    )

    # ---- cell kinds ---------------------------------------------------------------------
    add(
        "reject-formula",
        build(base_parts(with_cell("F2", '<c r="F2"><f>1+1</f><v>2</v></c>'))),
        reject("formulas"),
    )
    add(
        "reject-unknown-cell-type",
        build(base_parts(with_cell("F2", '<c r="F2" t="z"><v>1</v></c>'))),
        reject("cell type"),
    )
    add(
        "cell-type-empty-attr-is-number",
        build(base_parts(with_cell("F2", '<c r="F2" t=""><v>1.5</v></c>'))),
        accept(BASIC_CSV),
    )
    for kind in ("str", "b", "e", "d"):
        add(
            f"cell-type-{kind}-keeps-text",
            build(base_parts(with_cell("F2", f'<c r="F2" t="{kind}"><v> raw text </v></c>'))),
            accept(csv_of([[*ROW[:5], " raw text ", *ROW[6:]]])),
        )
    add(
        "reject-shared-index-out-of-range",
        build({**base_parts(sst_cell("1")), "xl/sharedStrings.xml": shared}),
        reject("shared string index"),
    )
    rich = f'<sst xmlns="{MAIN}"><si><r><t>A</t></r><r><t>B</t></r><rPh sb="0" eb="1"><t>C</t></rPh></si></sst>'
    add(
        "valid-rich-text-and-phonetic-runs",
        build({**base_parts(sst_cell("0")), "xl/sharedStrings.xml": rich}),
        accept(csv_of([["ABC", "", "", "", "", "", "", ""]])),
    )
    foreign_v = '<c r="F2"><o:v xmlns:o="urn:other">9</o:v></c>'
    add(
        "foreign-namespace-v-is-ignored",
        build(base_parts(with_cell("F2", foreign_v))),
        accept(csv_of([[*ROW[:5], "", *ROW[6:]]])),
    )
    prefixed_sheet = (
        f'<x:worksheet xmlns:x="{MAIN}"><x:sheetData>'
        + "".join(
            r.replace("<row", "<x:row")
            .replace("</row>", "</x:row>")
            .replace("<c ", "<x:c ")
            .replace("</c>", "</x:c>")
            .replace("<is>", "<x:is>")
            .replace("</is>", "</x:is>")
            .replace("<t>", "<x:t>")
            .replace("</t>", "</x:t>")
            for r in table_rows()
        )
        + "</x:sheetData></x:worksheet>"
    )
    add("valid-prefixed-main-namespace", build(base_parts(prefixed_sheet)), accept(BASIC_CSV))
    add(
        "reject-text-over-32767-utf16-units",
        build(base_parts(sheet_xml(table_rows([[*ROW[:4], "\U0001f600" * 16384, *ROW[5:]]])))),
        reject("text cell limit"),
    )
    add(
        "valid-text-32767-utf16-units",
        build(
            base_parts(sheet_xml(table_rows([[*ROW[:4], "\U0001f600" * 16383 + "a", *ROW[5:]]])))
        ),
        accept(csv_of([[*ROW[:4], "\U0001f600" * 16383 + "a", *ROW[5:]]])),
    )
    big = "x" * 32767
    add(
        "reject-canonical-csv-over-2mib",
        build(base_parts(sheet_xml(table_rows([[big] * 8 for _ in range(10)])))),
        reject("2 MiB"),
    )

    # ---- XML syntax ---------------------------------------------------------------------
    def xml_case(name: str, transform, expectation: dict[str, Any]) -> None:
        add(name, build(base_parts(transform(sheet_xml()))), expectation)

    xml_case(
        "xml-declaration-and-comment-ok",
        lambda s: '<?xml version="1.0" encoding="UTF-8"?><!-- c -->' + s + "<!-- end -->",
        accept(BASIC_CSV),
    )
    xml_case("xml-bom-ok", lambda s: "﻿" + s, accept(BASIC_CSV))
    xml_case(
        "xml-single-quoted-attributes-ok",
        lambda s: s.replace('r="A1"', "r='A1'"),
        accept(BASIC_CSV),
    )
    xml_case(
        "xml-nbsp-attribute-separator-quirk",
        lambda s: s.replace('<c r="A1" ', '<c r="A1" ', 1),
        accept(BASIC_CSV),
    )
    xml_case(
        "reject-cdata", lambda s: s.replace("<t>o1</t>", "<t><![CDATA[o1]]></t>"), reject("XML")
    )
    xml_case(
        "reject-doctype", lambda s: '<!DOCTYPE x [<!ENTITY e "v">]>' + s, reject("Unsafe XLSX XML")
    )
    xml_case("reject-doctype-lowercase", lambda s: "<!doctype x>" + s, reject("Unsafe XLSX XML"))
    xml_case(
        "reject-nul", lambda s: s.replace("<t>o1</t>", "<t>o\x001</t>"), reject("Unsafe XLSX XML")
    )
    xml_case("reject-unclosed-element", lambda s: s.replace("</sheetData>", ""), reject("XML"))
    xml_case(
        "reject-mismatched-closing-tag",
        lambda s: s.replace("</sheetData>", "</sheetdata>"),
        reject("closing tag"),
    )
    xml_case(
        "reject-duplicate-attribute",
        lambda s: s.replace('r="A1"', 'r="A1" r="A1"', 1),
        reject("duplicate XML attribute"),
    )
    xml_case("reject-unquoted-attribute", lambda s: s.replace('r="A1"', "r=A1", 1), reject("XML"))
    xml_case("reject-two-roots", lambda s: s + s, reject("Malformed XLSX XML document"))
    xml_case("reject-text-after-root", lambda s: s + "junk", reject("Malformed XLSX XML document"))
    xml_case(
        "reject-bare-ampersand", lambda s: s.replace("<t>o1</t>", "<t>o&1</t>"), reject("entity")
    )
    xml_case(
        "reject-unknown-entity",
        lambda s: s.replace("<t>o1</t>", "<t>o&nbsp;1</t>"),
        reject("entity"),
    )
    xml_case(
        "valid-character-reference",
        lambda s: s.replace("<t>o1</t>", "<t>&#x6F;&#49;</t>"),
        accept(BASIC_CSV),
    )
    xml_case(
        "valid-astral-character-reference",
        lambda s: s.replace("<t>o1</t>", "<t>&#x1F600;</t>"),
        accept(csv_of([["\U0001f600", *ROW[1:]]])),
    )
    xml_case(
        "reject-reference-to-nul",
        lambda s: s.replace("<t>o1</t>", "<t>&#0;</t>"),
        reject("XML character"),
    )
    xml_case(
        "reject-reference-to-control",
        lambda s: s.replace("<t>o1</t>", "<t>&#1;</t>"),
        reject("XML character"),
    )
    xml_case(
        "reject-reference-to-surrogate",
        lambda s: s.replace("<t>o1</t>", "<t>&#xD800;</t>"),
        reject("XML character"),
    )
    xml_case(
        "reject-reference-beyond-unicode",
        lambda s: s.replace("<t>o1</t>", "<t>&#x110000;</t>"),
        reject("XML character"),
    )
    xml_case(
        "reject-unbound-prefix",
        lambda s: s.replace("<sheetData>", "<q:sheetData>").replace(
            "</sheetData>", "</q:sheetData>"
        ),
        reject("prefix"),
    )
    xml_case(
        "reject-unbound-attribute-prefix",
        lambda s: s.replace('<c r="A1"', '<c q:r="A1"', 1),
        reject("prefix"),
    )
    xml_case(
        "reject-empty-prefix-binding",
        lambda s: s.replace(f'xmlns="{MAIN}"', f'xmlns="{MAIN}" xmlns:p=""', 1),
        reject("namespace declaration"),
    )
    xml_case(
        "reject-xml-prefix-rebound",
        lambda s: s.replace(f'xmlns="{MAIN}"', f'xmlns="{MAIN}" xmlns:xml="urn:x"', 1),
        reject("namespace declaration"),
    )
    xml_case(
        "reject-two-colons-in-name",
        lambda s: s.replace("<sheetData>", "<a:b:sheetData>").replace(
            "</sheetData>", "</a:b:sheetData>"
        ),
        reject("XML"),
    )
    xml_case(
        "reject-attribute-duplicate-after-prefix-expansion",
        lambda s: s.replace(
            f'xmlns="{MAIN}"', f'xmlns="{MAIN}" xmlns:a="urn:x" xmlns:b="urn:x"', 1
        ).replace('<c r="A1"', '<c a:k="1" b:k="2" r="A1"', 1),
        reject("duplicate XML attribute"),
    )
    xml_case(
        "valid-attribute-same-local-name-different-namespaces",
        lambda s: s.replace(
            f'xmlns="{MAIN}"', f'xmlns="{MAIN}" xmlns:a="urn:x" xmlns:b="urn:y"', 1
        ).replace('<c r="A1"', '<c a:k="1" b:k="2" r="A1"', 1),
        accept(BASIC_CSV),
    )
    add(
        "reject-invalid-utf8-in-sheet",
        build(base_parts(sheet_xml().encode("utf-8").replace(b"o1", b"o\xff1"))),
        reject(""),
    )
    add(
        "reject-invalid-utf8-in-unrelated-xml-part",
        build({**base_parts(), "docProps/app.xml": b"<a>\xff</a>"}),
        reject(""),
    )
    add(
        "valid-unrelated-binary-part",
        build({**base_parts(), "xl/media/image1.png": b"\x89PNG\xff\xfe"}),
        accept(BASIC_CSV),
    )
    add(
        "valid-unparsed-malformed-xml-part",
        build({**base_parts(), "docProps/app.xml": "<a><b></a>"}),
        accept(BASIC_CSV),
    )

    # ---- package structure ---------------------------------------------------------------
    broken = {k: v for k, v in base_parts().items() if k != "xl/workbook.xml"}
    add("reject-missing-workbook", build(broken), reject("Missing XLSX part"))
    add("reject-vba-project", build({**base_parts(), "xl/vbaProject.bin": b"x"}), reject("macros"))
    ext = f'<Relationships xmlns="{PKG}"><Relationship Id="rId9" Type="{REL}/hyperlink" Target="http://x.invalid" TargetMode="External"/></Relationships>'
    add(
        "reject-external-relationship",
        build({**base_parts(), "xl/worksheets/_rels/sheet1.xml.rels": ext}),
        reject("External"),
    )
    add(
        "reject-sheet-relationship-not-worksheet",
        build(
            {
                **base_parts(),
                "xl/_rels/workbook.xml.rels": WORKBOOK_RELS.replace("/worksheet", "/chartsheet"),
            }
        ),
        reject("sheet relationship"),
    )
    add(
        "reject-sheet-relationship-dotdot",
        build(
            {
                **base_parts(),
                "xl/_rels/workbook.xml.rels": WORKBOOK_RELS.replace(
                    "worksheets/sheet1.xml", "../xl/worksheets/sheet1.xml"
                ),
            }
        ),
        reject("Unsafe XLSX sheet relationship"),
    )
    add(
        "valid-absolute-sheet-target",
        build(
            {
                **base_parts(),
                "xl/_rels/workbook.xml.rels": WORKBOOK_RELS.replace(
                    'Target="worksheets/sheet1.xml"', 'Target="/xl/worksheets/sheet1.xml"'
                ),
            }
        ),
        accept(BASIC_CSV),
    )
    add(
        "reject-sheet-target-missing",
        build(
            {
                **base_parts(),
                "xl/_rels/workbook.xml.rels": WORKBOOK_RELS.replace("sheet1.xml", "nope.xml"),
            }
        ),
        reject("Missing XLSX part"),
    )
    add(
        "reject-sheet-without-rid",
        build({**base_parts(), "xl/workbook.xml": WORKBOOK.replace(' r:id="rId1"', "")}),
        reject("sheet relationship"),
    )
    add(
        "reject-sheet-rid-unknown",
        build({**base_parts(), "xl/workbook.xml": WORKBOOK.replace('r:id="rId1"', 'r:id="rId7"')}),
        reject("sheet relationship"),
    )
    add(
        "valid-sheet-rid-other-prefix",
        build(
            {
                **base_parts(),
                "xl/workbook.xml": WORKBOOK.replace("xmlns:r=", "xmlns:zz=").replace(
                    "r:id=", "zz:id="
                ),
            }
        ),
        accept(BASIC_CSV),
    )
    add(
        "reject-sheet-rid-wrong-namespace",
        build({**base_parts(), "xl/workbook.xml": WORKBOOK.replace(REL, "urn:not-relationships")}),
        reject("sheet relationship"),
    )
    add(
        "reject-sheet-unprefixed-id-attribute",
        build({**base_parts(), "xl/workbook.xml": WORKBOOK.replace("r:id=", "id=")}),
        reject("sheet relationship"),
    )
    two = WORKBOOK.replace("</sheets>", '<sheet name="B" sheetId="2" r:id="rId2"/></sheets>')
    two_rels = WORKBOOK_RELS.replace(
        "</Relationships>",
        f'<Relationship Id="rId2" Type="{REL}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    )
    add(
        "valid-first-sheet-empty-second-used",
        build(
            {
                **base_parts(sheet_xml([])),
                "xl/workbook.xml": two,
                "xl/_rels/workbook.xml.rels": two_rels,
                "xl/worksheets/sheet2.xml": sheet_xml(),
            }
        ),
        accept(BASIC_CSV),
    )
    add(
        "reject-malformed-second-sheet-even-when-first-matches",
        build(
            {
                **base_parts(),
                "xl/workbook.xml": two,
                "xl/_rels/workbook.xml.rels": two_rels,
                "xl/worksheets/sheet2.xml": "<broken",
            }
        ),
        reject("Malformed XML"),
    )

    # ---- ZIP container ---------------------------------------------------------------------
    plain = build(base_parts(), zipfile.ZIP_STORED)
    add("reject-not-a-zip", b"PK\x03\x04 not really", reject(""))
    add("reject-empty-input", b"", reject(""))
    add("reject-truncated-zip", plain[:-30], reject(""))
    add("reject-zip-trailing-junk", plain + b"junk", reject(""))

    def flip_content(buf: bytearray) -> None:
        at = buf.find(b"o1")
        buf[at] = ord("p")

    add("reject-zip-crc-mismatch", patch(plain, flip_content), reject("CRC"))

    def version_45(buf: bytearray) -> None:
        for at in central_offsets(bytes(buf)):
            struct.pack_into("<H", buf, at + 6, 45)

    add(
        "reject-zip-version-needed-45",
        patch(plain, version_45),
        reject("Unsupported XLSX ZIP entry"),
    )

    def encrypted(buf: bytearray) -> None:
        at = central_offsets(bytes(buf))[0]
        struct.pack_into("<H", buf, at + 8, 1)

    add("reject-zip-encrypted-flag", patch(plain, encrypted), reject("ZIP"))

    def bad_method(buf: bytearray) -> None:
        at = central_offsets(bytes(buf))[0]
        struct.pack_into("<H", buf, at + 10, 12)
        struct.pack_into("<H", buf, local_offsets(bytes(buf))[0] + 8, 12)

    add("reject-zip-unsupported-method", patch(plain, bad_method), reject("ZIP"))
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, body in [*base_parts().items(), ("xl/workbook.xml", WORKBOOK)]:
                archive.writestr(name, body)
    add("reject-zip-duplicate-entry-name", out.getvalue(), reject("duplicate"))
    for label, name in [
        ("parent-dir", "../evil.xml"),
        ("absolute", "/evil.xml"),
        ("backslash", "x\\evil.xml"),
        ("dot-segment", "./evil.xml"),
        ("empty-segment", "a//b.xml"),
    ]:
        add(
            f"reject-zip-path-{label}",
            build({**base_parts(), name: "<a/>"}),
            reject("Unsafe or duplicate XLSX ZIP path"),
        )
    add("valid-zip-directory-entry", build({**base_parts(), "xl/media/": b""}), accept(BASIC_CSV))
    return cases


def typed_cases() -> list[tuple[str, bytes, dict[str, Any]]]:
    """Typed-cell class (conversion openxml-v4): (name, workbook, expectation).

    The value cell of an otherwise canonical workbook is a boolean, an error, or a literal that
    does not survive the conversion to a double. The API converter (openxml-v4) and Desktop
    intake-v4 must give the same canonical CSV: a boolean/error stays text (TRUE, #DIV/0!) and a
    lossy literal becomes ``unrepresentable:<literal>``, so the v5 validators reject the row as
    invalid_number on both sides.
    """
    out: list[tuple[str, bytes, dict[str, Any]]] = []

    def value_row(value: str) -> list[str]:
        return [*ROW[:5], value, *ROW[6:]]

    def add(name: str, cell_xml: str, expectation: dict[str, Any]) -> None:
        out.append((name, build(base_parts(with_cell("F2", cell_xml))), expectation))

    def inline_text(text: str) -> str:
        return inline("F2", text)

    add("typed-boolean-true", '<c r="F2" t="b"><v>1</v></c>', accept(csv_of([value_row("TRUE")])))
    add("typed-boolean-false", '<c r="F2" t="b"><v>0</v></c>', accept(csv_of([value_row("FALSE")])))
    add("typed-boolean-two", '<c r="F2" t="b"><v>2</v></c>', reject("boolean"))
    add("typed-boolean-empty", '<c r="F2" t="b"></c>', reject("boolean"))
    add(
        "typed-error-div0",
        '<c r="F2" t="e"><v>#DIV/0!</v></c>',
        accept(csv_of([value_row("#DIV/0!")])),
    )
    add("typed-error-na", '<c r="F2" t="e"><v>#N/A</v></c>', accept(csv_of([value_row("#N/A")])))
    add("typed-error-without-hash", '<c r="F2" t="e"><v>5</v></c>', reject("error cell"))
    add(
        "lossy-underflow-number",
        '<c r="F2"><v>1e-400</v></c>',
        accept(csv_of([value_row("unrepresentable:1e-400")])),
    )
    add(
        "lossy-underflow-text",
        inline_text("1e-400"),
        accept(csv_of([value_row("unrepresentable:1e-400")])),
    )
    add(
        "lossy-overflow-text",
        inline_text("1e999"),
        accept(csv_of([value_row("unrepresentable:1e999")])),
    )
    add(
        "lossy-negative-overflow-text",
        inline_text("-2.5E+400"),
        accept(csv_of([value_row("unrepresentable:-2.5E+400")])),
    )
    add(
        "lossy-subnormal-text",
        inline_text("5e-324"),
        accept(csv_of([value_row("unrepresentable:5e-324")])),
    )
    add(
        "lossy-long-fraction-text",
        inline_text("0." + "0" * 399 + "1"),
        accept(csv_of([value_row("unrepresentable:0." + "0" * 399 + "1")])),
    )
    # Past the 400-digit bound the literal is not examined (same on Desktop): documented gap.
    add(
        "unexamined-over-long-fraction-text",
        inline_text("0." + "0" * 400 + "1"),
        accept(csv_of([value_row("0." + "0" * 400 + "1")])),
    )
    add(
        "lossless-zero-exponent",
        inline_text("0e-400"),
        accept(csv_of([value_row("0e-400")])),
    )
    add(
        "lossless-smallest-normal",
        inline_text("2.2250738585072014e-308"),
        accept(csv_of([value_row("2.2250738585072014e-308")])),
    )
    add("lossless-ordinary", '<c r="F2"><v>1.5</v></c>', accept(BASIC_CSV))
    add("lossless-ordinary-exponent", inline_text("1e-5"), accept(csv_of([value_row("1e-5")])))
    add(
        "lossy-decimal-comma-text",
        inline_text("1,0e-400"),
        accept(csv_of([value_row("unrepresentable:1,0e-400")])),
    )
    add(
        "lossy-padded-text",
        inline_text("  1e-400  "),
        accept(csv_of([value_row("unrepresentable:1e-400")])),
    )
    return out


def _wide_csv() -> str:
    return "\n".join([",".join(HEADERS), ",".join(ROW), ",".join([""] * 63 + ["x"])]) + "\n"


def stress_cases() -> list[tuple[str, bytes, dict[str, Any]]]:
    """Size limits: heavier than the rest, so built separately."""

    def many(count: int) -> bytes:
        rows = table_rows([ROW] * count)
        return build(base_parts(sheet_xml(rows)))

    return [
        ("limit-5000-records", many(5000), accept(csv_of([ROW] * 5000))),
        ("reject-5001-records", many(5001), reject("5,000 records")),
    ]


# --------------------------------------------------------------------------- mutations

_TOKENS = [
    "<",
    ">",
    "</",
    "/>",
    '"',
    "'",
    "&",
    "&#",
    ";",
    ":",
    "xmlns",
    "xmlns:",
    " ",
    " ",
    "=",
    "-1",
    "e999",
    "٠",
    "_",
    "\x00",
    "<!--",
    "-->",
    "<?",
    "?>",
    "]]>",
    "<![CDATA[",
    "r=",
    "s=",
    "t=",
    " 1 ",
    "0x",
]


def mutate_text(rng: random.Random, text: str) -> str:
    for _ in range(rng.randint(1, 3)):
        if not text:
            break
        at = rng.randrange(len(text))
        kind = rng.randrange(5)
        if kind == 0:
            text = text[:at] + text[at + rng.randint(1, 8) :]
        elif kind == 1:
            text = text[:at] + rng.choice(_TOKENS) + text[at:]
        elif kind == 2:
            text = text[:at] + rng.choice(_TOKENS) + text[at + rng.randint(1, 4) :]
        elif kind == 3:
            other = rng.randrange(len(text))
            text = text[:at] + text[other : other + rng.randint(1, 30)] + text[at:]
        else:
            text = (
                text[:at]
                + chr(rng.choice([0x20, 0x7F, 0x85, 0xA0, 0x2028, 0xFEFF, 0x1F600, 0x41]))
                + text[at + 1 :]
            )
    return text


def mutation_cases(seed: int, count: int) -> list[tuple[str, bytes]]:
    """Deterministic mutants of a valid workbook (XML-level and ZIP-byte-level)."""
    rng = random.Random(seed)
    extra = {
        "xl/sharedStrings.xml": f'<sst xmlns="{MAIN}"><si><t>o1</t></si><si><r><t>A</t></r></si></sst>',
    }
    sheet = sheet_xml(
        [
            row_xml(1, [inline(f"{COLS[i]}1", h) for i, h in enumerate(HEADERS)]),
            row_xml(
                2,
                [
                    '<c r="A2" t="s"><v>0</v></c>',
                    inline("B2", "PLANTA"),
                    inline("C2", "s1"),
                    '<c r="D2" s="1"><v>46296.25</v></c>',
                    inline("E2", "CO2"),
                    '<c r="F2"><v>1.5</v></c>',
                    inline("G2", "kg"),
                    '<c r="H2" t="str"><v>raw</v></c>',
                ],
            ),
        ]
    )
    parts = {**base_parts(sheet), **extra}
    names = [n for n, b in parts.items() if isinstance(b, str) and n != "[Content_Types].xml"]
    result = []
    for index in range(count):
        mode = rng.random()
        if mode < 0.8:
            mutated = dict(parts)
            for name in rng.sample(names, rng.randint(1, 2)):
                mutated[name] = mutate_text(rng, str(mutated[name]))
            data = build(mutated, rng.choice([zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED]))
        else:
            data = bytearray(build(parts, rng.choice([zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED])))
            for _ in range(rng.randint(1, 4)):
                data[rng.randrange(len(data))] = rng.randrange(256)
            if rng.random() < 0.2:
                del data[rng.randrange(len(data)) :]
            data = bytes(data)
        result.append((f"mutant-{seed}-{index}", data))
    return result
