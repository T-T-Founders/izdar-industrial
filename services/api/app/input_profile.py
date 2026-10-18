"""Accepted input profile ``input-profile-v1``: whole-file refusals shared by API, Desktop and Web.

The frozen v5 engines (validation_v5.py, validation-v5.cjs, validate-csv-v5.ts) read some files
differently: Python's csv module, csv-parse and the Web parser disagree on mixed line endings,
blank lines before the header and a quote inside an unquoted field; ``str.strip`` and
``String.prototype.trim`` disagree on a few characters; the Desktop engine reads only ASCII digits;
Python's cp1251 codec has no byte 0x98. The engines cannot change (stored imports replay through
them), so a file that falls into one of these gaps is refused as a whole, at import time only,
before any engine reads it. The same rules, in the same order and with the same Russian messages,
are implemented in apps/desktop/src/input-profile.cjs (also used by apps/web/lib/input-profile.ts);
the shared corpus data/contracts/input-profile-cases.json is run by all three test suites.

The CSV rules apply to an uploaded ``.csv`` file and to every canonical CSV a converter produces
(XLSX openxml-v4, telemetry) before the engine validates it. Rules, in the order they are checked:

1. ``encoding``: not UTF-8 and a byte 0x98 (undefined in Python's cp1251, U+0098 for WHATWG).
2. ``ambiguous_delimiter``: the header line ends at a different place for Python (``splitlines``,
   which also breaks at VT, FF, FS/GS/RS, NEL, LS, PS and a lone CR) and JavaScript (``\\r?\\n``) and
   the two lines give a different delimiter.
3. One pass over the text in reading order (the first finding wins):
   ``mixed_line_endings`` (two of CRLF / LF / CR outside quoted fields), ``whitespace_character``
   (a character only one runtime treats as whitespace: FS, GS, RS, US, NEL, BOM), ``quote_in_field``
   (a ``"`` inside a field that does not start with one), ``field_too_long`` (more than 131072
   characters, Python's csv limit) and ``record_too_long`` (a record of more than 262144 UTF-8
   bytes, csv-parse's max_record_size). A structural error (unclosed quote, text after a closing
   quote) ends the check without a finding: every engine refuses that file itself.
4. ``leading_blank_lines``: blank records before the header.
5. Per data row of the header's width (rows numbered as the validators number them: header = 1,
   blank rows skipped): ``non_ascii_digits`` (a Unicode decimal digit other than 0-9 in
   observed_at_utc or value) and ``year_zero`` (observed_at_utc in the year 0000).

A file the engines refuse anyway (empty, larger than max_bytes, NUL bytes, no contract header) is
left to them. ``filename_problem`` refuses the name ``.csv`` (Desktop requires a stem) and
``storage_problem`` is the API storage bound (persist_import) for Desktop and Web. Synthetic data
only; not a regulatory engine.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Mapping

VERSION = "input-profile-v1"
FIELD_LIMIT = 131072  # Python csv.field_size_limit() default
RECORD_LIMIT = 262144  # csv-parse max_record_size of the Desktop engine (UTF-8 bytes, upper bound)
# Whitespace for exactly one runtime: str.isspace() but not ECMAScript WhiteSpace/LineTerminator
# (FS, GS, RS, US, NEL) and the reverse (ZWNBSP). Pinned in data/contracts/input-profile-cases.json.
WHITESPACE_REFUSED = frozenset("\x1c\x1d\x1e\x1f\x85\ufeff")
# Unicode decimal digits (Nd) other than 0-9 known to Python or to JavaScript (Unicode 16): inclusive
# code point ranges, pinned in data/contracts/input-profile-cases.json.
DIGIT_RANGES: tuple[tuple[int, int], ...] = (
    (0x0660, 0x0669),
    (0x06F0, 0x06F9),
    (0x07C0, 0x07C9),
    (0x0966, 0x096F),
    (0x09E6, 0x09EF),
    (0x0A66, 0x0A6F),
    (0x0AE6, 0x0AEF),
    (0x0B66, 0x0B6F),
    (0x0BE6, 0x0BEF),
    (0x0C66, 0x0C6F),
    (0x0CE6, 0x0CEF),
    (0x0D66, 0x0D6F),
    (0x0DE6, 0x0DEF),
    (0x0E50, 0x0E59),
    (0x0ED0, 0x0ED9),
    (0x0F20, 0x0F29),
    (0x1040, 0x1049),
    (0x1090, 0x1099),
    (0x17E0, 0x17E9),
    (0x1810, 0x1819),
    (0x1946, 0x194F),
    (0x19D0, 0x19D9),
    (0x1A80, 0x1A89),
    (0x1A90, 0x1A99),
    (0x1B50, 0x1B59),
    (0x1BB0, 0x1BB9),
    (0x1C40, 0x1C49),
    (0x1C50, 0x1C59),
    (0xA620, 0xA629),
    (0xA8D0, 0xA8D9),
    (0xA900, 0xA909),
    (0xA9D0, 0xA9D9),
    (0xA9F0, 0xA9F9),
    (0xAA50, 0xAA59),
    (0xABF0, 0xABF9),
    (0xFF10, 0xFF19),
    (0x104A0, 0x104A9),
    (0x10D30, 0x10D39),
    (0x10D40, 0x10D49),
    (0x11066, 0x1106F),
    (0x110F0, 0x110F9),
    (0x11136, 0x1113F),
    (0x111D0, 0x111D9),
    (0x112F0, 0x112F9),
    (0x11450, 0x11459),
    (0x114D0, 0x114D9),
    (0x11650, 0x11659),
    (0x116C0, 0x116C9),
    (0x116D0, 0x116E3),
    (0x11730, 0x11739),
    (0x118E0, 0x118E9),
    (0x11950, 0x11959),
    (0x11BF0, 0x11BF9),
    (0x11C50, 0x11C59),
    (0x11D50, 0x11D59),
    (0x11DA0, 0x11DA9),
    (0x11DE0, 0x11DE9),
    (0x11F50, 0x11F59),
    (0x16130, 0x16139),
    (0x16A60, 0x16A69),
    (0x16AC0, 0x16AC9),
    (0x16B50, 0x16B59),
    (0x16D70, 0x16D79),
    (0x1CCF0, 0x1CCF9),
    (0x1D7CE, 0x1D7FF),
    (0x1E140, 0x1E149),
    (0x1E2F0, 0x1E2F9),
    (0x1E4F0, 0x1E4F9),
    (0x1E5F1, 0x1E5FA),
    (0x1E950, 0x1E959),
    (0x1FBF0, 0x1FBF9),
)
# Where Python's str.splitlines() ends the header line (validation_v5 delimiter detection).
_PY_LINE_BREAK = re.compile("[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]")
_JS_LINE_BREAK = re.compile(r"\r?\n")
STORAGE_LIMITS = {
    "observation_id": 128,
    "facility_id": 128,
    "source_id": 128,
    "observed_at_utc": 64,
    "indicator": 32,
    "value": 128,
    "unit": 32,
    "status": 32,
}

MESSAGES = {
    "encoding": "Файл должен быть в кодировке UTF-8 или Windows-1251",
    "ambiguous_delimiter": (
        "Разделитель столбцов в строке заголовка читается неоднозначно: сохраните файл "
        "с переводом строки CRLF или LF и загрузите снова."
    ),
    "mixed_line_endings": (
        "В файле смешаны разные переводы строк (CRLF, LF, CR): сохраните его с одним видом "
        "перевода строки и загрузите снова."
    ),
    "whitespace_character": (
        "Символ {char} в строке {row} программы читают по-разному (как пробел или как текст): "
        "удалите его и загрузите файл снова."
    ),
    "quote_in_field": (
        "Нарушена структура CSV: кавычка внутри значения без кавычек (строка {row}). "
        "Заключите значение в кавычки целиком или удалите кавычку."
    ),
    "field_too_long": "Нарушена структура CSV: значение длиннее 131072 символов (строка {row}).",
    "record_too_long": "Нарушена структура CSV: строка длиннее 262144 байт (строка {row}).",
    "leading_blank_lines": (
        "Перед строкой заголовка есть пустые строки: удалите их и загрузите файл снова."
    ),
    "non_ascii_digits": (
        "Цифры не из набора 0–9 в поле {field} (строка {row}): замените их цифрами 0–9 "
        "и загрузите файл снова."
    ),
    "year_zero": (
        "Год 0000 в поле observed_at_utc (строка {row}) не поддерживается: исправьте время "
        "и загрузите файл снова."
    ),
    "filename": "Требуется файл .csv",
    "storage_field": (
        "Текст не помещается в хранилище: поле {field} в строке {row} длиннее {limit} символов. "
        "Сократите его и загрузите файл снова."
    ),
    "storage_filename": "Имя файла длиннее 255 символов или содержит NUL",
}


class Problem(dict):
    """{code, message, row?, field?, char?}: one refusal of the profile."""


def _problem(code: str, **details: object) -> Problem:
    shown = {k: v for k, v in details.items() if v is not None}
    return Problem(code=code, message=MESSAGES[code].format(**shown), **shown)


def _is_digit(ch: str) -> bool:
    point = ord(ch)
    return point >= 0x80 and any(low <= point <= high for low, high in DIGIT_RANGES)


def _char_name(ch: str) -> str:
    return f"U+{ord(ch):04X}"


def _utf8_size(ch: str) -> int:
    point = ord(ch)
    return 1 if point < 0x80 else 2 if point < 0x800 else 3 if point < 0x10000 else 4


def _delimiter(line: str) -> str:
    return ";" if line.count(";") > line.count(",") else ","


def decode(data: bytes) -> str | Problem | None:
    """The text every engine reads (one BOM removed), a refusal, or None if no engine can decode it."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        if b"\x98" in data:
            return _problem("encoding")
        try:
            return data.decode("cp1251")
        except UnicodeDecodeError:  # pragma: no cover - cp1251 maps every byte but 0x98
            return None
    return text[1:] if text.startswith("\ufeff") else text


def _records(text: str, delimiter: str) -> list[list[str]] | Problem | None:
    """Python csv (strict, default dialect) records, or the first finding of rule 3, or None."""
    records: list[list[str]] = []
    record: list[str] = []
    field: list[str] = []
    state = "start"  # start (of a field) | plain | quoted | closed (after a closing quote)
    endings: set[str] = set()
    nonblank = 0
    length = size = 0  # characters of the field, UTF-8 bytes of the record so far

    def row() -> int:
        return nonblank + 1

    def end_field() -> None:
        nonlocal field, length, size
        record.append("".join(field))
        field, length = [], 0

    def end_record() -> Problem | None:
        nonlocal record, nonblank, size
        if size > RECORD_LIMIT:
            return _problem("record_too_long", row=row())
        if any(cell.strip() for cell in record):
            nonblank += 1
        records.append(record)
        record, size = [], 0
        return None

    i, n = 0, len(text)
    while i < n:
        ch = text[i]
        if ch in WHITESPACE_REFUSED:
            return _problem("whitespace_character", char=_char_name(ch), row=row())
        if state == "quoted":
            if ch == '"':
                if text[i + 1 : i + 2] == '"':
                    i += 1
                else:
                    state = "closed"
                    i += 1
                    continue
        elif ch == "\r" or ch == "\n":
            kind = (
                "crlf"
                if ch == "\r" and text[i + 1 : i + 2] == "\n"
                else ("cr" if ch == "\r" else "lf")
            )
            endings.add(kind)
            if len(endings) > 1:
                return _problem("mixed_line_endings")
            if kind == "crlf":
                i += 1
            if state != "start" or record:
                end_field()
            state = "start"
            if (found := end_record()) is not None:
                return found
            i += 1
            continue
        elif ch == delimiter:
            end_field()
            state = "start"
            i += 1
            continue
        elif state == "closed":
            return None  # text after a closing quote: every engine refuses the file itself
        elif ch == '"':
            if state == "plain":
                return _problem("quote_in_field", row=row())
            state = "quoted"
            i += 1
            continue
        else:
            state = "plain"
        field.append(ch)
        length += 1
        size += _utf8_size(ch)
        if length > FIELD_LIMIT:
            return _problem("field_too_long", row=row())
        i += 1
    if state == "quoted":
        return None  # unclosed quote: every engine refuses the file itself
    if state != "start" or record:
        end_field()
        if (found := end_record()) is not None:
            return found
    return records


def _fold(text: str) -> str:
    return unicodedata.normalize("NFC", text.strip()).lower()


def csv_problem(data: bytes, contract: Mapping) -> Problem | None:
    """The first refusal of the CSV rules for these bytes (a CSV upload or a canonical CSV), or None."""
    if not data or len(data) > contract["max_bytes"] or b"\x00" in data:
        return None  # the engines refuse empty, oversized and binary files themselves
    text = decode(data)
    if text is None or isinstance(text, Problem):
        return text
    py_first = _PY_LINE_BREAK.split(text, maxsplit=1)[0]
    js_first = _JS_LINE_BREAK.split(text, maxsplit=1)[0]
    if _delimiter(py_first) != _delimiter(js_first):
        return _problem("ambiguous_delimiter")
    records = _records(text, _delimiter(py_first))
    if records is None or isinstance(records, Problem):
        return records
    nonblank = [r for r in records if any(cell.strip() for cell in r)]
    if not nonblank:
        return None
    if nonblank[0] is not records[0]:
        return _problem("leading_blank_lines")
    aliases = {_fold(a): name for name, names in contract["columns"].items() for a in names}
    headers = [aliases.get(_fold(cell), "") for cell in nonblank[0]]
    required = list(contract["columns"])
    if len(headers) != len(required) or sorted(headers) != sorted(required):
        return None  # the engines refuse the header themselves
    time_column, value_column = headers.index("observed_at_utc"), headers.index("value")
    for number, row in enumerate(nonblank[1:], start=2):
        if len(row) != len(headers):
            continue  # column_count: the engines read no field of this row
        stamp, value = row[time_column].strip(), row[value_column].strip()
        for field, cell in (("observed_at_utc", stamp), ("value", value)):
            if any(_is_digit(ch) for ch in cell):
                return _problem("non_ascii_digits", field=field, row=number)
        if stamp.startswith("0000-"):
            return _problem("year_zero", row=number)
    return None


def filename_problem(filename: str) -> Problem | None:
    """A CSV file name without a stem (``.csv``): the Desktop engine requires one."""
    return _problem("filename") if filename.lower() == ".csv" else None


def storage_problem(records: Iterable[Mapping], filename: str) -> Problem | None:
    """The API storage bounds (persist_import), as a whole-file refusal for Desktop and Web."""
    if len(filename) > 255 or "\x00" in filename:
        return _problem("storage_filename")
    for record in records:
        for field, limit in STORAGE_LIMITS.items():
            if len(record[field]) > limit:
                return _problem("storage_field", field=field, row=record["row"], limit=limit)
    return None


def correction_value_problem(text: str, row: int, action: str = "replace") -> Problem | None:
    """The value-cell rules of the profile for a correction's new value, as typed (not trimmed).

    A correction is replayed through the frozen engine like a file cell, so a literal the profile
    refuses in a file is refused as a correction too, with the same message on every product. In
    the API's order, checked before any other correction rule:

    1. the value storage bound (128 characters of the text as typed) for any action: the API
       request model refuses a longer ``new_value`` before the handler runs, so it comes first;
    2. for a replacement, a character only one runtime trims (``str.strip`` removes NEL and FS-US,
       ``String.prototype.trim`` the BOM: "12\\x85" would be 12 kg here and an invalid number on
       Desktop); checked before the empty-value rule, which trims;
    3. for a replacement, a non-ASCII digit (Python and Web read "١٢" as 12, Desktop as invalid).
    """
    limit = STORAGE_LIMITS["value"]
    if len(text) > limit:
        return _problem("storage_field", field="value", row=row, limit=limit)
    if action != "replace":
        return None
    for ch in text:
        if ch in WHITESPACE_REFUSED:
            return _problem("whitespace_character", char=_char_name(ch), row=row)
    if any(_is_digit(ch) for ch in text):
        return _problem("non_ascii_digits", field="value", row=row)
    return None


def upload_refusal(data: bytes, filename: str, contract: Mapping) -> str | None:
    """Message for an uploaded CSV (file name and content), or None.

    Only a ``.csv`` name is read as CSV here; any other name is refused by the engine itself.
    """
    if not filename.lower().endswith(".csv"):
        return None
    found = filename_problem(filename) or csv_problem(data, contract)
    return found["message"] if found else None


def canonical_refusal(data: bytes, contract: Mapping) -> str | None:
    """Message for a converter's canonical CSV (XLSX, telemetry), or None."""
    found = csv_problem(data, contract)
    return found["message"] if found else None
