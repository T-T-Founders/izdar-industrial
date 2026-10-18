"""Seeded generator of import inputs for the API / Desktop / Web differential test.

Every case is a (filename, bytes) upload as a user would make it: contract CSV files (numeric
grammar, Unicode padding and homoglyphs, encodings, header aliases and permutations, delimiters,
quoting, multiline fields, blank lines, column counts, timestamps, units, screening groups, totals)
and XLSX workbooks (cell types n/s/inlineStr/b/e/str/d/unknown, shared strings, several sheets,
empty sheets, Excel serial dates). Synthetic data only; the same seed always yields the same bytes.
"""

from __future__ import annotations

import hashlib
import random
import re
import sys
from pathlib import Path
from typing import Callable

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from converter_acceptance import (  # noqa: E402 - reuse the converter corpus' ZIP/XML builders
    CONTENT_TYPES,
    MAIN,
    PKG,
    REL,
    ROOT_RELS,
    build,
    esc,
)

FACILITY = "KZ-DEMO-A"  # the Web mock's facility A; API and Desktop get a facility with this code
FIELDS = [
    "observation_id",
    "facility_id",
    "source_id",
    "observed_at_utc",
    "indicator",
    "value",
    "unit",
    "status",
]
ALIASES = {
    "observation_id": [
        "observation_id",
        "Observation ID",
        "ID наблюдения",
        "Код наблюдения",
        "Идентификатор измерения",
    ],
    "facility_id": ["facility_id", "Facility ID", "Площадка", "Код площадки"],
    "source_id": ["source_id", "Source ID", "Источник", "Код источника"],
    "observed_at_utc": ["observed_at_utc", "Timestamp UTC", "Дата и время UTC", "Время UTC"],
    "indicator": ["indicator", "Pollutant", "Показатель", "Вещество", "Загрязняющее вещество"],
    "value": ["value", "Value", "Значение", "Результат"],
    "unit": ["unit", "Unit", "Единица", "Единица измерения"],
    "status": ["status", "Status", "Статус", "Состояние"],
}
INDICATORS = ["CO2", "SO2", "NOX", "CO", "H2S", "PM10", "PM2.5", "DUST"]
SOURCES = ["CEMS-01", "S1", "LAB_04", "stack-2"]
# Whitespace and look-alike padding. Python str.strip() and JS String.prototype.trim() differ on
# \x1c-\x1f and \x85 (Python only) and \ufeff (JS only); the rest is shared or trimmed by neither.
PADS = [
    "\u00a0",
    "\u2003",
    "\u3000",
    "\u2028",
    "\t",
    "\x0b",
    "\x0c",
    "\x1c",
    "\x1f",
    "\x85",
    "\ufeff",
    "\u180e",
    "\u200b",
    "\u2009",
    " ",
]
UNIT_VARIANTS = [
    "kg",
    "KG",
    "Kg",
    "g",
    "G",
    "t",
    "T",
    " t ",
    "кг",
    "tonne",
    "mg",
    "\u212ag",
    "\uff4b\uff47",
    "k g",
    "kg.",
    "",
    "Т",
]
INDICATOR_VARIANTS = [
    "co2",
    "Co2",
    "nox",
    "pm2.5",
    "PM2,5",
    "PM 10",
    "СО2",
    "C02",
    "dust",
    "Dust",
    "\u017fo2",
    "h2\u017f",
    "CO\u2082",
    "NOx ",
    "",
    "pm10\u0301",
    "\uff23\uff2f",
]
STATUS_VARIANTS = [
    "raw",
    "RAW",
    "Raw",
    "reviewed",
    "REVIEWED",
    "rejected",
    "Rejected",
    "draft",
    "",
    "rаw",
    "raw\u0301",
]
DIGIT_SETS = [
    "0123456789",
    "\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669",
    "\u0966\u0967\u0968\u0969\u096a\u096b\u096c\u096d\u096e\u096f",
    "\uff10\uff11\uff12\uff13\uff14\uff15\uff16\uff17\uff18\uff19",
    "\U0001d7ce\U0001d7cf\U0001d7d0\U0001d7d1\U0001d7d2\U0001d7d3\U0001d7d4\U0001d7d5\U0001d7d6\U0001d7d7",
]
REFERENCE = "2026-10-14T00:00:00.000Z"


def iso(rng: random.Random, year: int = 2026) -> str:
    month = rng.randint(1, 9)
    return f"{year}-{month:02d}-{rng.randint(1, 28):02d}T{rng.randint(0, 23):02d}:{rng.randint(0, 59):02d}:{rng.randint(0, 59):02d}Z"


def simple_value(rng: random.Random) -> str:
    kind = rng.random()
    if kind < 0.4:
        return str(rng.randint(0, 5000))
    if kind < 0.8:
        return f"{rng.uniform(0, 1000):.{rng.randint(1, 4)}f}"
    return f"{rng.uniform(0, 50):.{rng.randint(1, 3)}f}".replace(".", ",")


def base_row(rng: random.Random, n: int) -> dict[str, str]:
    return {
        "observation_id": f"o{n}",
        "facility_id": FACILITY,
        "source_id": rng.choice(SOURCES),
        "observed_at_utc": iso(rng),
        "indicator": rng.choice(INDICATORS),
        "value": simple_value(rng),
        "unit": rng.choice(["kg", "kg", "kg", "g", "t"]),
        "status": rng.choice(["raw", "raw", "reviewed"]),
    }


# ---- numeric grammar ------------------------------------------------------------------------
BOUND_LITERALS = [
    "0",
    "-0",
    "+0",
    "0.0",
    "-0.0",
    "0e0",
    "-0e-400",
    "0e999999",
    "0.0e5000",
    "000",
    "1000000000000",
    "1000000000000.0",
    "+1000000000000",
    "1e12",
    "1E12",
    "1.0e12",
    "0.1e13",
    "1000000000000.0000000000000000001",
    "1000000000000.0001",
    "1000000000000.00000001",
    "1000000000000,0000000000000000001",
    "1.0000000000000000000001e12",
    "999999999999.9999999999999999999",
    "1000000000001",
    "1e13",
    "-0.0000000000000000000001",
    "-1e-30",
    "-1e-400",
    "-0,0000001",
    "-1",
    "-0.5",
    "0.0000000000000000000001",
    "1e-300",
    "2.2250738585072014e-308",
    "2.225073858507201e-308",
    "4.9e-324",
    "5e-324",
    "2e-324",
    "1e-400",
    "1e-5000",
    "1e308",
    "1.7976931348623157e308",
    "1.7976931348623158e308",
    "1.8e308",
    "1e999",
    "-1e999",
    "1e999999999999999999",
    "1e9999999999999999999",
    "1e-999999999999999999",
    "1e-9999999999999999999",
    "1e+0",
    "1e-0",
    "1E+3",
]
INVALID_LITERALS = [
    "1.2.3",
    "1e",
    "e5",
    "1e5.5",
    "0x10",
    "inf",
    "-inf",
    "nan",
    "NaN",
    "Infinity",
    "1_000",
    "1 000",
    "12kg",
    "+-1",
    "--1",
    "1,5,5",
    "1.5,5",
    ".",
    ",",
    "+",
    "-.",
    "1e+",
    "\u0661e\u0662",
    "\u22125",
    "5\u2212",
    "1\u066b5",
    "\uff11e\uff13",
    "0b11",
    "\u0661,\u0665",
    "$5",
    "5%",
    "(5)",
    "1/2",
]
TOKENS = [
    "<5",
    "< 0,5",
    "<0.5",
    "<.5",
    "<5.",
    "<\u00a05",
    "<\x1c5",
    "<\ufeff5",
    "<\u20035",
    "<LOD",
    "<lod",
    "<-1",
    "<1e3",
    "н/обн",
    "Н/ОБН",
    "не обн.",
    "НЕ ОБН.",
    "не обнаружено",
    "-",
    "простой",
    "ПРОСТОЙ",
    "Ремонт",
    "offline",
    "n/d",
    "н/обн.",
    "не  обн.",
    "<\uff15",
]


def unicode_digits(rng: random.Random, text: str) -> str:
    digits = rng.choice(DIGIT_SETS[1:])
    return "".join(digits[int(ch)] if ch.isdigit() and ch in "0123456789" else ch for ch in text)


def numeric_literal(rng: random.Random) -> str:
    pick = rng.random()
    if pick < 0.22:
        return rng.choice(BOUND_LITERALS)
    if pick < 0.32:
        return rng.choice(INVALID_LITERALS)
    if pick < 0.4:
        return rng.choice(TOKENS)
    if pick < 0.48:  # Unicode digits
        return unicode_digits(rng, rng.choice(["12", "12.5", "0,25", "1e3", "007", ".5"]))
    if pick < 0.56:  # thousands-separator look-alikes
        return rng.choice(
            [
                "1,000",
                "12,345",
                "123,456,789",
                "1,00",
                "1,0000",
                "1,000.5",
                "999,999",
                "0,001",
                "1,000,00",
                "-1,000",
                "+1,000",
            ]
        )
    if pick < 0.64:  # leading zeros, no integer part, trailing separator
        return rng.choice(
            [
                "007",
                "000.5",
                "0000",
                ".5",
                ",5",
                "-.5",
                "+.5",
                "5.",
                "5,",
                "00,5e1",
                ".5e1",
                "5.e2",
                "0.",
                "00",
            ]
        )
    if pick < 0.74:  # long fractions / mantissas
        zeros = rng.choice([20, 120, 200, 320, 330, 400, 401])
        return rng.choice(
            [
                "0." + "0" * zeros + "1",
                "1." + "0" * zeros + "1",
                "0." + "".join(rng.choice("0123456789") for _ in range(zeros)),
                "1" + "0" * min(zeros, 40) + ".5",
                "-0." + "0" * zeros + "1",
            ]
        )
    if pick < 0.86:  # exponents
        mant = rng.choice(["1", "2.5", "9.99", ".5", "5.", "0.001", "123456789"])
        exp = rng.choice(
            [0, 1, 3, -3, 10, 11, 12, 13, -300, -307, -308, -320, -324, -330, 300, 308, 309, 400]
        )
        sign = rng.choice(["", "-", "+"])
        e = rng.choice(["e", "E"])
        return f"{sign}{mant}{e}{exp:+d}" if rng.random() < 0.5 else f"{sign}{mant}{e}{exp}"
    # bounds +- epsilon as decimal literals
    eps = "0." + "0" * rng.randint(0, 30) + "1"
    base = rng.choice(["1000000000000", "0"])
    if rng.random() < 0.5:
        return base + eps[1:] if base != "0" else eps
    return "-" + eps if base == "0" else "999999999999." + "9" * rng.randint(1, 30)


def pad(rng: random.Random, text: str) -> str:
    p = rng.choice(PADS)
    where = rng.random()
    return p + text if where < 0.4 else text + p if where < 0.8 else p + text + p


# ---- CSV writer -----------------------------------------------------------------------------
def csv_cell(value: str, delimiter: str, force: bool = False) -> str:
    if force or any(ch in value for ch in (delimiter, '"', "\n", "\r")):
        return '"' + value.replace('"', '""') + '"'
    return value


def csv_text(
    header: list[str],
    rows: list[list[str]],
    delimiter: str = ",",
    eol: str = "\n",
    quote_all: bool = False,
    trailing_eol: bool = True,
) -> str:
    lines = [delimiter.join(csv_cell(h, delimiter, quote_all) for h in header)]
    lines += [delimiter.join(csv_cell(v, delimiter, quote_all) for v in row) for row in rows]
    return eol.join(lines) + (eol if trailing_eol else "")


def table(
    rng: random.Random, count: int, mutate: Callable[[dict, int], None] | None = None
) -> list[list[str]]:
    rows = []
    for i in range(count):
        row = base_row(rng, i + 1)
        if mutate:
            mutate(row, i)
        rows.append([row[f] for f in FIELDS])
    return rows


class Corpus:
    def __init__(self, seed: int):
        self.rng = random.Random(seed)
        self.cases: list[dict] = []
        self.seen: set[str] = set()

    def add(self, family: str, filename: str, data: bytes, note: str = "") -> None:
        digest = hashlib.sha256(filename.encode() + b"\0" + data).hexdigest()
        # The Web mock refuses a second upload of the same bytes for a facility (409): keep bytes unique.
        if digest in self.seen or hashlib.sha256(data).hexdigest() in self.seen:
            return
        self.seen.add(digest)
        self.seen.add(hashlib.sha256(data).hexdigest())
        self.cases.append(
            {
                "name": f"{family}-{len(self.cases):05d}",
                "family": family,
                "filename": filename,
                "data": data,
                "note": note,
            }
        )

    def csv(
        self,
        family: str,
        text: str,
        note: str = "",
        encoding: str = "utf-8",
        filename: str = "case.csv",
    ) -> None:
        try:
            data = text.encode(encoding)
        except UnicodeEncodeError:
            data = text.encode("utf-8")
        self.add(family, filename, data, note)


H = FIELDS


def gen_numeric(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        literal = numeric_literal(rng)
        if rng.random() < 0.15:
            literal = pad(rng, literal)
        unit = rng.choice(["kg", "kg", "g", "t"])
        k = rng.randint(1, 3)
        target = rng.randrange(k)

        def mut(row, i, literal=literal, unit=unit, target=target):
            if i == target:
                row["value"], row["unit"] = literal, unit

        delim = ";" if ("," in literal and rng.random() < 0.6) else ","
        c.csv("numeric", csv_text(H, table(rng, k, mut), delimiter=delim), note=repr(literal))


def gen_unicode(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        field = rng.choice(FIELDS + ["header"])
        rows = table(rng, rng.randint(1, 3))
        header = list(H)
        mode = rng.random()
        if field == "header":
            j = rng.randrange(len(header))
            alias = rng.choice(ALIASES[header[j]])
            if mode < 0.5:
                header[j] = pad(rng, alias)
            elif mode < 0.7:
                import unicodedata

                header[j] = unicodedata.normalize(
                    "NFD", alias.upper() if rng.random() < 0.5 else alias
                )
            elif mode < 0.85:
                header[j] = alias.upper()
            else:  # homoglyph header
                header[j] = (
                    alias.replace("a", "а").replace("o", "о")
                    if rng.random() < 0.5
                    else alias + "\u0301"
                )
            note = f"header {header[j]!r}"
        else:
            col = FIELDS.index(field)
            r = rng.randrange(len(rows))
            cell = rows[r][col]
            if mode < 0.55:
                rows[r][col] = pad(rng, cell)
            elif mode < 0.75:  # homoglyphs and combining marks in identifiers/codes
                swap = {
                    "o": "о",
                    "a": "а",
                    "e": "е",
                    "C": "С",
                    "O": "О",
                    "S": "Ѕ",
                    "1": "\u0661",
                    "-": "\u2010",
                }
                rows[r][col] = (
                    "".join(swap.get(ch, ch) if rng.random() < 0.5 else ch for ch in cell) or "о"
                )
            elif mode < 0.9:
                import unicodedata

                rows[r][col] = unicodedata.normalize("NFD", cell + "\u00e9")
            else:
                rows[r][col] = cell + rng.choice(["\u200d", "\u2060", "\ufe0f", "\u00ad"])
            note = f"{field} {rows[r][col]!r}"
        c.csv("unicode", csv_text(header, rows), note=note)


def gen_encodings(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        rows = table(rng, rng.randint(1, 3))
        header = [rng.choice(ALIASES[f][2:]) if rng.random() < 0.7 else f for f in H]
        if rng.random() < 0.5:
            rows[0][5] = rng.choice(["н/обн", "простой", "ремонт", "не обн.", "12,5"])
        text = csv_text(header, rows, delimiter=rng.choice([",", ";"]))
        mode = rng.choice(
            [
                "bom",
                "bom2",
                "cp1251",
                "cp1251-98",
                "cp1251-bom",
                "latin1",
                "utf16",
                "bad-utf8",
                "bom-cp1251-header",
                "plain",
            ]
        )
        if mode == "bom":
            data = b"\xef\xbb\xbf" + text.encode()
        elif mode == "bom2":
            data = b"\xef\xbb\xbf\xef\xbb\xbf" + text.encode()
        elif mode == "cp1251":
            data = text.encode("cp1251", errors="replace")
        elif (
            mode == "cp1251-98"
        ):  # 0x98 is unassigned in Python's cp1251, U+0098 in WHATWG windows-1251
            data = (
                text.encode("cp1251", errors="replace").replace(b"\n", b"\x98\n", 1)
                if rng.random() < 0.5
                else text.encode("cp1251", errors="replace")[:-1] + b"\x98\n"
            )
        elif mode == "cp1251-bom":
            data = b"\xef\xbb\xbf" + text.encode("cp1251", errors="replace")
        elif mode == "latin1":
            data = text.replace("12,5", "12\xb75").encode("utf-8").replace(b"\xc2\xb7", b"\xb7")
        elif mode == "utf16":
            data = text.encode("utf-16")
        elif mode == "bad-utf8":
            data = text.encode() + rng.choice(
                [b"\xff", b"\xc3", b"\xed\xa0\x80", b"\xf4\x90\x80\x80"]
            )
        elif mode == "bom-cp1251-header":
            data = (
                text.encode("cp1251", errors="replace")
                + "o9,KZ-DEMO-A,S1,2026-01-01T00:00:00Z,CO2,1,kg,raw\n".encode()
            )
        else:
            data = text.encode()
        c.add("encoding", "case.csv", data, note=mode)


def gen_columns(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        order = list(range(len(H)))
        rng.shuffle(order)
        header = [rng.choice(ALIASES[H[i]]) for i in order]
        rows = [[row[i] for i in order] for row in table(rng, rng.randint(1, 3))]
        mode = rng.random()
        note = "permuted"
        if mode < 0.12:
            header.append("comment")
            [r.append("x") for r in rows]
            note = "extra column"
        elif mode < 0.24:
            k = rng.randrange(len(header))
            header.pop(k)
            [r.pop(k) for r in rows]
            note = "missing column"
        elif mode < 0.34:
            k = rng.randrange(len(header))
            header.append(header[k])
            [r.append(r[k]) for r in rows]
            note = "duplicate column"
        elif mode < 0.44:
            k = rng.randrange(len(header))
            header[k] = rng.choice(
                [header[k].upper(), header[k].lower(), header[k].title(), " " + header[k] + " "]
            )
            note = "alias case"
        elif mode < 0.5:
            header[rng.randrange(len(header))] = ""
            note = "empty header"
        elif mode < 0.56:
            k1, k2 = rng.sample(range(len(header)), 2)
            header[k1] = header[k2]  # two aliases of one column, one column missing
            note = "alias collision"
        text = csv_text(header, rows, quote_all=rng.random() < 0.2)
        c.csv("columns", text, note=note)


def gen_delimiters(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        rows = table(rng, rng.randint(1, 3))
        mode = rng.choice(
            [
                "semicolon",
                "semicolon-decimal",
                "comma-quoted-decimal",
                "tab",
                "pipe",
                "header-semicolon-data-comma",
                "header-comma-data-semicolon",
                "tie",
                "semicolon-in-id",
                "comma-in-header-quoted",
            ]
        )
        header = list(H)
        if mode == "semicolon":
            text = csv_text(header, rows, ";")
        elif mode == "semicolon-decimal":
            for r in rows:
                r[5] = r[5].replace(".", ",")
            text = csv_text(header, rows, ";")
        elif mode == "comma-quoted-decimal":
            for r in rows:
                r[5] = r[5].replace(".", ",")
            text = csv_text(header, rows, ",")
        elif mode == "tab":
            text = csv_text(header, rows, "\t")
        elif mode == "pipe":
            text = csv_text(header, rows, "|")
        elif mode == "header-semicolon-data-comma":
            text = ";".join(header) + "\n" + "\n".join(",".join(r) for r in rows) + "\n"
        elif mode == "header-comma-data-semicolon":
            text = ",".join(header) + "\n" + "\n".join(";".join(r) for r in rows) + "\n"
        elif mode == "tie":  # as many ';' as ',' in the header line: ',' wins
            header[0] = "observation_id"
            text = (
                '"a;b,c",'
                + ",".join(header)
                + "\n"
                + "\n".join("x," + ",".join(r) for r in rows)
                + "\n"
            )
        elif mode == "semicolon-in-id":
            rows[0][0] = "o;1"
            text = csv_text(header, rows, ",")
        else:
            text = (
                ",".join('"' + h + ',"' if i == 0 else h for i, h in enumerate(header))
                + "\n"
                + "\n".join(",".join(r) for r in rows)
                + "\n"
            )
        c.csv("delimiter", text, note=mode)


def gen_quotes(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        rows = table(rng, rng.randint(1, 3))
        r, col = rng.randrange(len(rows)), rng.randrange(len(H))
        lines = [",".join(H)] + [",".join(csv_cell(v, ",") for v in row) for row in rows]
        cells = [csv_cell(v, ",") for v in rows[r]]
        raw = rows[r][col]
        mode = rng.choice(
            [
                "quoted",
                "doubled",
                "mid-quote",
                "after-close",
                "unterminated",
                "space-before",
                "space-after",
                "empty-quoted",
                "only-quotes",
                "quoted-pad",
            ]
        )
        if mode == "quoted":
            cells[col] = '"' + raw + '"'
        elif mode == "doubled":
            cells[col] = '"' + raw[:1] + '""' + raw[1:] + '"'
        elif mode == "mid-quote":
            cells[col] = raw[:1] + '"' + raw[1:]
        elif mode == "after-close":
            cells[col] = '"' + raw + '"x'
        elif mode == "unterminated":
            cells[col] = '"' + raw
        elif mode == "space-before":
            cells[col] = ' "' + raw + '"'
        elif mode == "space-after":
            cells[col] = '"' + raw + '" '
        elif mode == "empty-quoted":
            cells[col] = '""'
        elif mode == "only-quotes":
            cells[col] = '""""'
        else:
            cells[col] = '" ' + raw + '\u00a0"'
        lines[r + 1] = ",".join(cells)
        c.csv("quotes", "\n".join(lines) + "\n", note=f"{mode} col={H[col]}")


def gen_multiline(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        rows = table(rng, rng.randint(1, 3))
        r, col = rng.randrange(len(rows)), rng.randrange(len(H))
        brk = rng.choice(["\n", "\r\n", "\r", "\n\n", "\u2028"])
        where = rng.random()
        rows[r][col] = (
            (brk + rows[r][col])
            if where < 0.3
            else (rows[r][col] + brk)
            if where < 0.6
            else rows[r][col][:1] + brk + rows[r][col][1:]
        )
        eol = rng.choice(["\n", "\r\n"])
        header = list(H)
        if rng.random() < 0.15:
            header[col] = header[col] + brk if rng.random() < 0.5 else brk + header[col]
        c.csv("multiline", csv_text(header, rows, eol=eol), note=f"{H[col]} {brk!r}")


def gen_blank_lines(c: Corpus, n: int) -> None:
    rng = c.rng
    blanks = [
        "",
        " ",
        "\t",
        ",,,,,,,",
        " , , ",
        ";;;;;;;",
        "\u00a0",
        ",,,",
        "\ufeff",
        "\x1c",
        '""',
        '"",""',
    ]
    for _ in range(n):
        rows = table(rng, rng.randint(2, 4))
        lines = [",".join(H)] + [",".join(r) for r in rows]
        mode = rng.choice(["leading", "middle", "trailing", "many", "between-header"])
        b = rng.choice(blanks)
        if mode == "leading":
            lines.insert(0, b)
        elif mode == "middle":
            lines.insert(rng.randint(2, len(lines) - 1), b)
        elif mode == "trailing":
            lines += [b, b]
        elif mode == "many":
            for _ in range(3):
                lines.insert(rng.randint(1, len(lines)), rng.choice(blanks))
        else:
            lines.insert(1, b)
        # A later bad row shows whether numbering counts physical or logical lines.
        lines.append("bad,row")
        eol = rng.choice(["\n", "\r\n", "\r"])
        c.csv("blank", eol.join(lines) + eol, note=f"{mode} {b!r}")


def gen_column_counts(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        rows = table(rng, rng.randint(1, 4))
        r = rng.randrange(len(rows))
        mode = rng.choice(["short", "long", "trailing-delim", "single", "empty-trailing-cells"])
        if mode == "short":
            rows[r] = rows[r][: rng.randint(1, 7)]
        elif mode == "long":
            rows[r] = rows[r] + ["x"] * rng.randint(1, 3)
        elif mode == "trailing-delim":
            rows[r] = rows[r] + [""]
        elif mode == "single":
            rows[r] = [rows[r][0]]
        else:
            rows[r] = rows[r][:6] + ["", ""]
        header = list(H) + ([""] if rng.random() < 0.1 else [])
        c.csv("columns-count", csv_text(header, rows), note=f"{mode} row={r}")


def gen_line_endings(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        rows = table(rng, rng.randint(2, 5))
        lines = [",".join(H)] + [",".join(r) for r in rows]
        out = ""
        for i, line in enumerate(lines):
            out += line + (
                rng.choice(["\n", "\r\n", "\r"]) if i < len(lines) - 1 or rng.random() < 0.7 else ""
            )
        c.csv("eol", out, note="mixed")


TIMESTAMPS = [
    "2026-10-01T10:00:00Z",
    "2026-10-01T10:00:00+00:00",
    "2026-10-01T10:00:00-00:00",
    "2026-10-01T10:00:00+05:00",
    "2026-10-01T10:00:00z",
    "2026-10-01t10:00:00Z",
    "2026-10-01T10:00:00.5Z",
    "2026-10-01T10:00:00.12Z",
    "2026-10-01T10:00:00.123Z",
    "2026-10-01T10:00:00.1234Z",
    "2026-10-01T10:00:00.000Z",
    "2026-10-01T10:00:00.000+00:00",
    "2026-10-01T10:00:00.Z",
    "2026-10-01 10:00:00Z",
    "2026-10-01T10:00Z",
    "2026-10-01T10:00:00",
    "2026-10-01",
    "2026-02-29T00:00:00Z",
    "2024-02-29T00:00:00Z",
    "2026-13-01T00:00:00Z",
    "2026-00-10T00:00:00Z",
    "2026-10-00T00:00:00Z",
    "2026-04-31T00:00:00Z",
    "2026-10-01T24:00:00Z",
    "2026-10-01T23:59:60Z",
    "2026-10-01T23:60:00Z",
    "0000-01-01T00:00:00Z",
    "0001-01-01T00:00:00Z",
    "1999-12-31T23:59:59Z",
    "1999-12-31T23:59:59.999Z",
    "2000-01-01T00:00:00Z",
    "2000-01-01T00:00:00.001Z",
    "9999-12-31T23:59:59Z",
    "2026-10-14T14:00:00Z",
    "2026-10-14T14:00:00.001Z",
    "2026-10-14T13:59:59.999Z",
    "2026-10-14T14:00:01Z",
    "2026-10-13T19:00:00Z",
    "2026-10-13T18:59:59Z",
    "\uff12\uff10\uff12\uff16-10-01T10:00:00Z",
    "2026-10-01T10:00:00+00:00:00",
    "2026-10-01T10:00:00+0000",
    "2026-10-01T10:00:00 Z",
    "+2026-10-01T10:00:00Z",
    "20261001T100000Z",
    "2026-1-01T10:00:00Z",
    "2026-10-01T1:00:00Z",
    "2026-10-01T10:00:00.5555555Z",
    "2026-W40-1T10:00:00Z",
    "\u0661\u0662\u0663\u0664-10-01T10:00:00Z",
    "2026-10-01T10:00:00\u00a0Z",
]


def gen_timestamps(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        stamp = rng.choice(TIMESTAMPS)
        if rng.random() < 0.1:
            stamp = pad(rng, stamp)
        k = rng.randint(1, 3)
        dup = rng.random() < 0.2

        def mut(row, i, stamp=stamp, dup=dup):
            if i == 0 or dup:
                row["observed_at_utc"] = stamp
                if dup:
                    row["source_id"], row["indicator"] = "S1", "CO2"

        c.csv("timestamp", csv_text(H, table(rng, k, mut)), note=repr(stamp))


def gen_units(c: Corpus, n: int) -> None:
    rng = c.rng
    # Every variant at least once, then random combinations.
    for field, variants in (
        ("unit", UNIT_VARIANTS),
        ("indicator", INDICATOR_VARIANTS),
        ("status", STATUS_VARIANTS),
    ):
        for variant in variants:
            c.csv(
                "units",
                csv_text(H, table(rng, 1, lambda row, i, f=field, v=variant: row.update({f: v}))),
                note=f"{field}={variant!r}",
            )
    for _ in range(n):
        field = rng.choice(["unit", "unit", "indicator", "status"])
        variant = rng.choice(
            {"unit": UNIT_VARIANTS, "indicator": INDICATOR_VARIANTS, "status": STATUS_VARIANTS}[
                field
            ]
        )

        def mut(row, i, field=field, variant=variant):
            if i == 0:
                row[field] = variant

        c.csv("units", csv_text(H, table(rng, rng.randint(1, 3), mut)), note=f"{field}={variant!r}")


def gen_duplicates(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        rows = table(rng, rng.randint(2, 4))
        mode = rng.choice(
            ["observation", "measurement", "measurement-other-format", "case-indicator", "rejected"]
        )
        a, b = rows[0], rows[1]
        if mode == "observation":
            b[0], b[2] = a[0], a[2]
        elif mode == "measurement":
            b[2], b[3], b[4] = a[2], a[3], a[4]
        elif mode == "measurement-other-format":
            b[2], b[4] = a[2], a[4].lower()
            b[3] = a[3].replace("Z", "+00:00") if rng.random() < 0.5 else a[3].replace("Z", ".000Z")
        elif mode == "case-indicator":
            b[0], b[2] = a[0].upper(), a[2]
        else:
            b[2], b[3], b[4] = a[2], a[3], a[4]
            b[7] = "rejected"
        c.csv("duplicates", csv_text(H, rows), note=mode)


def gen_screening(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        rows = []
        k = 0
        for g in range(rng.randint(1, 3)):
            source, indicator = rng.choice(SOURCES), rng.choice(INDICATORS)
            size = rng.randint(2, 14)
            base = rng.choice([0.0, 0.5, 3.0, 47.0, 1200.0, 1e9])
            mode = rng.choice(
                ["noise", "spike", "drop", "scale", "flat", "flat-short", "zeros", "units"]
            )
            flat = None
            for i in range(size):
                k += 1
                v = base * (1 + rng.uniform(-0.2, 0.2))
                unit = "kg"
                if mode == "spike" and i == size // 2:
                    v *= rng.choice([2.5, 6, 20])
                elif mode == "drop" and i == size // 2:
                    v /= rng.choice([3.5, 10, 100])
                elif mode == "scale" and i == size - 1:
                    v *= rng.choice([500, 1000, 0.001])
                elif (
                    mode in ("flat", "flat-short")
                    and i >= 2
                    and i < (2 + (9 if mode == "flat" else 7))
                ):
                    flat = flat if flat is not None else round(v, 2)
                    v = flat
                elif mode == "zeros":
                    v = 0.0 if rng.random() < 0.7 else v
                elif mode == "units" and rng.random() < 0.3:
                    unit, v = "t", v / 1000
                text = f"{v:.{rng.randint(0, 4)}f}"
                ts = f"2026-09-{1 + (i // 24):02d}T{i % 24:02d}:{rng.choice(['00', '30'])}:00Z"
                rows.append(
                    [
                        f"g{g}r{i}",
                        FACILITY,
                        source,
                        ts,
                        indicator,
                        text,
                        unit,
                        rng.choice(["raw", "raw", "reviewed", "rejected"])
                        if rng.random() < 0.1
                        else "raw",
                    ]
                )
        rng.shuffle(rows)
        c.csv("screening", csv_text(H, rows), note=f"{len(rows)} rows")


def gen_totals(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        size = rng.randint(3, 40)
        rows = []
        for i in range(size):
            day = rng.randint(1, 3)
            hour = rng.choice([0, 18, 18, 19, 19, 23, 4, 5])
            minute = rng.choice([0, 59, 30])
            ts = f"2026-08-{day:02d}T{hour:02d}:{minute:02d}:{rng.choice(['00', '59'])}Z"
            value = (
                rng.choice(
                    [
                        "0.1",
                        "0.2",
                        "0.3",
                        "1.0005",
                        "2.0015",
                        "0.0005",
                        "1.0004999",
                        "33.3333",
                        "0.001",
                        "1e-3",
                        "5e-4",
                        "0.0045",
                        "1.2345",
                    ]
                )
                if rng.random() < 0.6
                else simple_value(rng)
            )
            rows.append(
                [
                    f"t{i}",
                    FACILITY,
                    rng.choice(SOURCES[:2]),
                    ts,
                    rng.choice(INDICATORS[:3] + ["PM2.5", "DUST"]),
                    value,
                    rng.choice(["kg", "g", "t"]),
                    "raw",
                ]
            )
        c.csv("totals", csv_text(H, rows), note=f"{size} rows")


def gen_lengths(c: Corpus) -> None:
    rng = c.rng
    for literal in [
        "1." + "0" * 130,
        "1." + "0" * 126,
        "0." + "0" * 127,
        "1" * 129,
        "0" * 128 + "1",
        "0." + "0" * 400 + "1",
        "1" + "0" * 12 + "." + "0" * 120 + "1",
    ]:
        c.csv(
            "length",
            csv_text(H, table(rng, 1, lambda r, i, l=literal: r.update(value=l))),
            note=f"value len {len(literal)}",
        )
    for field, size in [
        ("observation_id", 64),
        ("observation_id", 65),
        ("source_id", 129),
        ("observation_id", 129),
        ("unit", 33),
        ("status", 33),
        ("indicator", 33),
        ("observed_at_utc", 65),
        ("facility_id", 65),
    ]:
        c.csv(
            "length",
            csv_text(H, table(rng, 1, lambda r, i, f=field, s=size: r.update({f: "a" * s}))),
            note=f"{field} len {size}",
        )
    for size, note in [
        (131072, "field at csv limit"),
        (131073, "field over Python csv limit"),
        (262200, "field over csv-parse max_record_size"),
    ]:
        rows = table(rng, 1)
        rows[0][0] = "o1" + " " * (size - 2)
        c.csv("length", csv_text(H, rows), note=note)
    rows = table(rng, 1)
    rows[0][0], rows[0][2] = "o1" + " " * 131000, "S1" + " " * 131000
    c.csv("length", csv_text(H, rows), note="262 KB record, every field under both csv limits")
    # Row and byte limits
    rows = table(rng, 5000)
    for i, r in enumerate(rows):
        r[0] = f"m{i}"
    c.csv("limits", csv_text(H, rows), note="5000 rows")
    rows.append(["m5000", FACILITY, "S1", "2026-01-01T00:00:00Z", "CO2", "1", "kg", "raw"])
    c.csv("limits", csv_text(H, rows), note="5001 rows")
    filler = csv_text(H, table(rng, 1))
    big = filler + ("# " + "x" * 1000 + "\n") * 2100
    c.csv("limits", big[: 2 * 1024 * 1024 + 1], note="2 MiB + 1")
    c.csv("limits", big[: 2 * 1024 * 1024], note="exactly 2 MiB")


def gen_empty(c: Corpus) -> None:
    for text, note in [
        ("", "empty"),
        ("\ufeff", "bom only"),
        ("   \n\n", "whitespace"),
        (",".join(H) + "\n", "header only"),
        (",".join(H), "header no eol"),
        (",".join(H) + "\n\n\n", "header + blanks"),
        (",".join(H) + "\n,,,,,,,\n", "header + empty cells"),
        (
            "\n" + ",".join(H) + "\no1,KZ-DEMO-A,S1,2026-01-01T00:00:00Z,CO2,1,kg,raw\n",
            "leading newline",
        ),
        (
            "\r\n" + ",".join(H) + "\r\no1,KZ-DEMO-A,S1,2026-01-01T00:00:00Z,CO2,1,kg,raw\r\n",
            "leading crlf",
        ),
        (",".join(H) + "\no1,KZ-DEMO-A,S1,2026-01-01T00:00:00Z,CO2,1,kg,raw\x00\n", "NUL"),
        ("x\n", "junk"),
    ]:
        c.csv("empty", text, note=note)


def gen_facility(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        variant = rng.choice(
            [
                "",
                " ",
                "kz-demo-a",
                "KZ-DEMO-B",
                "KZ-DEMO-A ",
                "\u00a0KZ-DEMO-A",
                "KZ-DEMO-A\x1c",
                "KZ-DEMO-A\ufeff",
                "KZ\u2010DEMO\u2010A",
                "КZ-DEMO-A",
                '"KZ-DEMO-A"',
                "KZ-DEMO-A\x85",
            ]
        )
        k = rng.randint(1, 3)
        c.csv(
            "facility",
            csv_text(
                H,
                table(rng, k, lambda r, i, v=variant: r.update(facility_id=v) if i == 0 else None),
            ),
            note=repr(variant),
        )


def gen_filenames(c: Corpus) -> None:
    rng = c.rng
    text = csv_text(H, table(rng, 1))
    for i, name in enumerate(
        [
            "CASE.CSV",
            "case.Csv",
            "case.txt",
            "case",
            ".csv",
            "case.csv.txt",
            "case .csv",
            "dir\\case.csv",
            "кейс.csv",
            "case.csv ",
            "case.xlsx",
        ]
    ):
        c.add(
            "filename",
            name,
            (text + f"# {i}\n").encode() if name != "case.xlsx" else text.encode(),
            note=name,
        )


# ---- XLSX -----------------------------------------------------------------------------------
STYLES_X = (
    f'<styleSheet xmlns="{MAIN}"><numFmts count="1">'
    '<numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>'
    '<cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="165"/><xf numFmtId="14"/><xf numFmtId="2"/></cellXfs></styleSheet>'
)
COLS = "ABCDEFGHIJKL"


class Sheet:
    def __init__(self, name: str):
        self.name, self.rows = name, []


def cell_xml(ref: str, kind: str, payload: str, shared: list[str], style: int | None = None) -> str:
    s = f' s="{style}"' if style is not None else ""
    if kind == "inline":
        return (
            f'<c r="{ref}" t="inlineStr"{s}><is><t xml:space="preserve">{esc(payload)}</t></is></c>'
        )
    if kind == "shared":
        if payload not in shared:
            shared.append(payload)
        return f'<c r="{ref}" t="s"{s}><v>{shared.index(payload)}</v></c>'
    if kind == "n":
        return f'<c r="{ref}"{s}><v>{esc(payload)}</v></c>'
    if kind == "nt":
        return f'<c r="{ref}" t="n"{s}><v>{esc(payload)}</v></c>'
    if kind == "empty":
        return f'<c r="{ref}"{s}/>'
    return f'<c r="{ref}" t="{kind}"{s}><v>{esc(payload)}</v></c>'


def workbook(
    sheets: list[tuple[str, list[tuple[int, list[tuple[str, str, int | None]]]]]],
    date1904: bool = False,
) -> bytes:
    shared: list[str] = []
    parts: dict[str, str | bytes] = {
        "[Content_Types].xml": CONTENT_TYPES,
        "_rels/.rels": ROOT_RELS,
        "xl/styles.xml": STYLES_X,
    }
    entries, rels = [], []
    for i, (name, rows) in enumerate(sheets, start=1):
        body = ""
        for number, cells in rows:
            body += (
                f'<row r="{number}">'
                + "".join(
                    cell_xml(f"{COLS[j]}{number}", kind, payload, shared, style)
                    for j, (kind, payload, style) in enumerate(cells)
                    if kind != "skip"
                )
                + "</row>"
            )
        parts[f"xl/worksheets/sheet{i}.xml"] = (
            f'<worksheet xmlns="{MAIN}"><sheetData>{body}</sheetData></worksheet>'
        )
        entries.append(f'<sheet name="{esc(name)}" sheetId="{i}" r:id="rId{i}"/>')
        rels.append(
            f'<Relationship Id="rId{i}" Type="{REL}/worksheet" Target="worksheets/sheet{i}.xml"/>'
        )
    pr = '<workbookPr date1904="1"/>' if date1904 else ""
    parts["xl/workbook.xml"] = (
        f'<workbook xmlns="{MAIN}" xmlns:r="{REL}">{pr}<sheets>{"".join(entries)}</sheets></workbook>'
    )
    parts["xl/_rels/workbook.xml.rels"] = (
        f'<Relationships xmlns="{PKG}">{"".join(rels)}</Relationships>'
    )
    if shared:
        parts["xl/sharedStrings.xml"] = (
            f'<sst xmlns="{MAIN}" count="{len(shared)}">'
            + "".join(f'<si><t xml:space="preserve">{esc(s)}</t></si>' for s in shared)
            + "</sst>"
        )
    return build(parts)


def text_kind(rng: random.Random) -> str:
    return rng.choice(["inline", "shared", "str", "inline", "shared"])


def xlsx_value_cell(rng: random.Random) -> tuple[str, str, int | None]:
    pick = rng.random()
    if pick < 0.35:  # numeric cell: the converter keeps <v> text if it is a plain decimal literal
        v = rng.choice(
            [
                "12.5",
                "0",
                "1E-400",
                "1e999",
                "5E-324",
                "1.0000000000000001",
                "1000000000000",
                "1000000000000.0000001",
                "-0",
                "1e12",
                "4.9E-324",
                "2.2250738585072014E-308",
                "0.1",
                "123456789012345678901234567890",
                "1e-5",
                "-3",
                "1,5",
                " 12",
                "0x1",
                "",
                "1e9999999999999999999",
            ]
        )
        return ("n" if rng.random() < 0.8 else "nt", v, rng.choice([None, None, 0, 3]))
    if pick < 0.55:
        return (text_kind(rng), numeric_literal(rng), None)
    if pick < 0.65:
        return ("b", rng.choice(["0", "1", "1", "2", "true", ""]), None)
    if pick < 0.73:
        return ("e", rng.choice(["#DIV/0!", "#N/A", "DIV", "#VALUE!", ""]), None)
    if pick < 0.8:
        return ("d", rng.choice(["2026-10-01T10:00:00Z", "12.5", "1"]), None)
    if pick < 0.86:
        return (rng.choice(["bogus", "x", "date", "N", "S"]), "1", None)
    if pick < 0.92:
        return ("empty", "", None)
    return (text_kind(rng), simple_value(rng), None)


def xlsx_time_cell(rng: random.Random) -> tuple[str, str, int | None]:
    pick = rng.random()
    if pick < 0.5:
        return (text_kind(rng), rng.choice(TIMESTAMPS) if rng.random() < 0.4 else iso(rng), None)
    if pick < 0.8:  # Excel serial dates (1900 system): 46200 ~ 2026-06
        serial = rng.choice(
            [
                "46200",
                "46200.5",
                "46200.416666666664",
                "46297.999988425923",
                "0",
                "60",
                "61",
                "-1",
                "2958465",
                "2958466",
                "46200.99999999",
                "1e3",
                "46309.0000001",
            ]
        )
        return ("n", serial, rng.choice([1, 2, 1]))
    if pick < 0.9:
        return (
            "d",
            rng.choice(["2026-10-01T10:00:00Z", "2026-10-01T10:00:00", "2026-10-01"]),
            None,
        )
    return ("n", "46200.5", rng.choice([0, 3, None]))


def gen_xlsx(c: Corpus, n: int) -> None:
    rng = c.rng
    for _ in range(n):
        rows: list[tuple[int, list[tuple[str, str, int | None]]]] = []
        start = 1
        sheets = []
        mode = rng.random()
        if mode < 0.15:  # title rows above the header
            start = rng.choice([2, 3, 15, 16])
            rows.append((1, [("inline", "Журнал (синтетика)", None)]))
        header_kind = rng.choice(["inline", "shared", "str"])
        aliases = [rng.choice(ALIASES[f]) if rng.random() < 0.3 else f for f in FIELDS]
        if rng.random() < 0.1:
            aliases[rng.randrange(8)] = pad(rng, aliases[rng.randrange(8)])
        rows.append((start, [(header_kind, h, None) for h in aliases]))
        for i in range(rng.randint(1, 4)):
            r = base_row(rng, i + 1)
            cells = [(text_kind(rng), r[f], None) for f in FIELDS]
            if rng.random() < 0.7:
                cells[5] = xlsx_value_cell(rng)
            else:
                cells[5] = ("n", r["value"].replace(",", "."), None)
            if rng.random() < 0.5:
                cells[3] = xlsx_time_cell(rng)
            if rng.random() < 0.1:
                j = rng.randrange(8)
                cells[j] = (rng.choice(["b", "e", "d", "n"]), rng.choice(["1", "#N/A", "x"]), None)
            if rng.random() < 0.08:
                cells = cells[: rng.randint(4, 7)]
            if rng.random() < 0.05:
                cells.append(("inline", "extra", None))
            rows.append((start + 1 + i + (1 if rng.random() < 0.1 else 0) * 0, cells))
        # Row numbers must be unique and increasing.
        fixed, last = [], 0
        for number, cells in rows:
            number = max(number, last + 1)
            fixed.append((number, cells))
            last = number
        sheet_mode = rng.random()
        if sheet_mode < 0.6:
            sheets = [("Журнал", fixed)]
        elif sheet_mode < 0.72:
            sheets = [("Пусто", []), ("Журнал", fixed)]
        elif sheet_mode < 0.82:
            sheets = [("Титул", [(1, [("inline", "Отчёт", None)])]), ("Журнал", fixed)]
        elif sheet_mode < 0.9:
            sheets = [("Журнал", fixed), ("Второй", [(1, [("inline", h, None) for h in FIELDS])])]
        elif sheet_mode < 0.95:
            sheets = [("Пусто", [])]
        else:
            sheets = [("Пусто", []), ("Пусто2", [(1, [("empty", "", None)])]), ("Журнал", fixed)]
        data = workbook(sheets, date1904=rng.random() < 0.05)
        c.add(
            "xlsx",
            rng.choice(["case.xlsx", "case.xlsx", "CASE.XLSX"]),
            data,
            note=f"sheets={len(sheets)}",
        )


def gen_xlsx_dates(c: Corpus) -> None:
    """Excel serial dates at the edges of both date systems (1900 and 1904)."""
    for date1904 in (False, True):
        for serial in [
            "2958465",
            "2957003",
            "2957004",
            "2958465.99999",
            "0",
            "0.5",
            "1",
            "59.5",
            "60",
            "61",
            "1e-9",
        ]:
            header = [("inline", f, None) for f in FIELDS]
            row = [
                ("inline", v, None) for v in ["o1", FACILITY, "S1", "", "CO2", "1.5", "kg", "raw"]
            ]
            row[3] = ("n", serial, 1)
            data = workbook([("Журнал", [(1, header), (2, row)])], date1904=date1904)
            c.add("xlsx-dates", "case.xlsx", data, note=f"date1904={date1904} serial={serial}")


def gen_profile(c: Corpus) -> None:
    """Edges of the accepted input profile (services/api/app/input_profile.py) the other families miss."""
    rng = c.rng
    cr, ff = chr(13), chr(12)
    # Decimal digits of Unicode 16 (Garay, Kirat Rai): digits for JavaScript only (Python 3.12 has Unicode 15).
    for digit in (chr(0x10D41), chr(0x16D72), chr(0x1CCF3), chr(0x0663), chr(0xFF15)):
        c.csv(
            "profile",
            csv_text(
                H, table(rng, 2, lambda r, i, d=digit: r.update(value="1" + d) if i == 1 else None)
            ),
            note=f"value digit U+{ord(digit):04X}",
        )
        c.csv(
            "profile",
            csv_text(
                H,
                table(
                    rng,
                    1,
                    lambda r, i, d=digit: r.update(observed_at_utc="202" + d + "-01-01T00:00:00Z"),
                ),
            ),
            note=f"timestamp digit U+{ord(digit):04X}",
        )
    # CR-only file: JavaScript reads the whole file as the header line, Python the first record.
    rows = table(rng, 3, lambda r, i: r.update(source_id="a," * 15 + "b", value="1,5"))
    c.csv(
        "profile",
        csv_text(H, rows, delimiter=";", eol=cr),
        note="CR only, commas outnumber semicolons",
    )
    c.csv("profile", csv_text(H, table(rng, 3), delimiter=";", eol=cr), note="CR only, semicolons")
    # A form feed ends Python's header line early (str.splitlines).
    header = ";".join(H[:2]) + ff + "," + ",".join(H[2:])
    c.csv(
        "profile",
        header + "\n" + csv_text(H, table(rng, 1)).split("\n", 1)[1],
        note="form feed in the header line",
    )
    # Every field under Python's csv limit, the record over csv-parse's max_record_size.
    rows = table(rng, 1)
    rows[0][0], rows[0][2] = "o1" + chr(0x416) * 70000, "S1" + chr(0x416) * 70000
    c.csv("profile", csv_text(H, rows), note="280 KB record of 2-byte characters")
    # A canonical XLSX row wider than the header, its value a range-bound literal.
    header = [("inline", f, None) for f in FIELDS]
    row = [
        ("inline", v, None)
        for v in ["o1", FACILITY, "S1", "2026-01-01T00:00:00Z", "CO2", "", "t", "raw", "extra"]
    ]
    row[5] = ("n", "1000000000000.0000001", None)
    c.add(
        "profile",
        "case.xlsx",
        workbook([("Журнал", [(1, header), (2, row)])]),
        note="wide XLSX row, range literal",
    )
    # 1904 date system: the last day Python's datetime can hold, and the first one beyond it.
    for serial in ("2957003.5", "2957004.25"):
        row = [("inline", v, None) for v in ["o1", FACILITY, "S1", "", "CO2", "1.5", "kg", "raw"]]
        row[3] = ("n", serial, 1)
        c.add(
            "profile",
            "case.xlsx",
            workbook([("Журнал", [(1, header), (2, row)])], date1904=True),
            note=f"1904 serial {serial}",
        )


# ---- quoted multiline fields, quoted delimiters, escaped quotes ------------------------------
QUOTED_BREAKS = ["\n", "\r\n", "\n\n", "\r\n\r\n", "\r\n\n", "\n\r\n"]


def gen_multiline_quoted(c: Corpus, n: int) -> None:
    """Every column (ids, timestamp, value, codes) with a line break, a delimiter or an escaped
    quote inside a quoted field, in LF and CRLF files with ',' and ';' delimiters."""
    rng = c.rng
    inserts = [("break", b) for b in QUOTED_BREAKS] + [
        ("delimiter", ""),
        ("escaped", '""'),
        ("escaped-only", ""),
    ]
    plan = [
        (col, ins, eol, delim)
        for col in range(len(H))
        for ins in inserts
        for eol in ("\n", "\r\n")
        for delim in (",", ";")
    ]
    rng.shuffle(plan)
    plan = plan[:n] + [rng.choice(plan) for _ in range(max(0, n - len(plan)))]
    for col, (kind, text), eol, delim in plan:
        rows = table(rng, rng.randint(1, 3))
        if delim == ";":
            for r in rows:
                r[5] = r[5].replace(".", ",")
        r = rng.randrange(len(rows))
        cell = rows[r][col]
        where = rng.choice(["start", "middle", "end"])
        if kind == "break":
            piece = text
        elif kind == "delimiter":
            piece = rng.choice([",", ";", ", ", ";;"])
        elif kind == "escaped":
            piece = '"'
        else:
            cell, piece = "", '"'
        cut = {"start": 0, "middle": min(1, len(cell)), "end": len(cell)}[where]
        rows[r][col] = cell[:cut] + piece + cell[cut:]
        header = list(H)
        if rng.random() < 0.1:  # the header cell of that column carries it too
            header[col] = header[col] + piece if where == "end" else piece + header[col]
        quote_all = rng.random() < 0.25
        c.csv(
            "multiline-quoted",
            csv_text(header, rows, delimiter=delim, eol=eol, quote_all=quote_all),
            note=f"{H[col]} {kind} {piece!r} at {where} eol={eol!r} delim={delim!r}",
        )


# ---- XLSX: sheet order, string storage, date systems and styles, typed value cells -------------
STYLES_Y = (
    f'<styleSheet xmlns="{MAIN}"><numFmts count="6">'
    '<numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/>'
    '<numFmt numFmtId="166" formatCode="0.000"/>'
    '<numFmt numFmtId="167" formatCode="[$-409]yyyy\\-mm\\-dd"/>'
    '<numFmt numFmtId="168" formatCode="&quot;day&quot; 0.0"/>'
    '<numFmt numFmtId="169" formatCode="[h]:mm:ss"/>'
    '<numFmt numFmtId="170" formatCode="#,##0.00;[Red]-#,##0.00"/></numFmts>'
    '<cellXfs count="14"><xf numFmtId="0"/><xf numFmtId="165"/><xf numFmtId="14"/><xf numFmtId="2"/>'
    '<xf numFmtId="22"/><xf numFmtId="166"/><xf numFmtId="167"/><xf numFmtId="168"/><xf numFmtId="169"/>'
    '<xf numFmtId="49"/><xf numFmtId="47"/><xf numFmtId="10"/><xf numFmtId="170"/><xf numFmtId="45"/>'
    "</cellXfs></styleSheet>"
)
DATE_STYLES = [1, 2, 4, 6, 8, 10, 13]  # date/time number formats (built-in and custom)
NUMBER_STYLES = [0, 3, 5, 7, 9, 11, 12, None]  # General, 0.00, custom numbers, quoted text, @, %


def _rich(runs: list[str], styled: bool) -> str:
    out = ""
    for i, run in enumerate(runs):
        props = '<rPr><b/><sz val="11"/></rPr>' if styled and i % 2 else ""
        out += f'<r>{props}<t xml:space="preserve">{esc(run)}</t></r>'
    return out


def workbook_y(
    sheets: list[tuple[str, list]],
    *,
    date1904: bool = False,
    order: list[int] | None = None,
    hidden: frozenset[int] = frozenset(),
    sst_order: random.Random | None = None,
    sst_unused: list[str] | None = None,
    extra_parts: dict[str, str] | None = None,
) -> bytes:
    """A workbook with the given sheets (parts sheet1..N in list order). ``order`` lists the sheets in
    workbook.xml order (indices into ``sheets``), ``hidden`` sets state="hidden", ``sst_order``
    shuffles the shared-string table (cell indices follow), ``sst_unused`` adds strings no cell uses.
    Cells: (kind, payload, style) as cell_xml, plus "rich"/"rich-inline" (payload: list of runs) and
    "formula-n"/"formula-str"/"formula-b"/"formula-e" (the cached value of a formula cell)."""
    keys: list[tuple] = []

    def shared_key(key: tuple) -> int:
        if key not in keys:
            keys.append(key)
        return keys.index(key)

    bodies = []
    for _, rows in sheets:
        body = ""
        for number, cells in rows:
            body += f'<row r="{number}">'
            for j, (kind, payload, style) in enumerate(cells):
                ref = f"{COLS[j]}{number}"
                s = f' s="{style}"' if style is not None else ""
                if kind == "skip":
                    continue
                if kind == "shared":
                    body += f'<c r="{ref}" t="s"{s}><v>@@{shared_key(("t", payload))}@@</v></c>'
                elif kind == "rich":
                    body += (
                        f'<c r="{ref}" t="s"{s}><v>@@{shared_key(("r", tuple(payload)))}@@</v></c>'
                    )
                elif kind == "rich-inline":
                    body += f'<c r="{ref}" t="inlineStr"{s}><is>{_rich(payload, True)}</is></c>'
                elif kind.startswith("formula-"):
                    t = {"n": "", "str": ' t="str"', "b": ' t="b"', "e": ' t="e"'}[kind[8:]]
                    body += f'<c r="{ref}"{t}{s}><f>1+0</f><v>{esc(payload)}</v></c>'
                else:
                    body += cell_xml(ref, kind, payload, [], style)
            body += "</row>"
        bodies.append(body)
    for text in sst_unused or []:
        shared_key(("t", text))
    order_map = list(range(len(keys)))
    if sst_order is not None:
        sst_order.shuffle(order_map)  # position p of the table holds key order_map[p]
    index_of = {k: p for p, k in enumerate(order_map)}
    parts: dict[str, str | bytes] = {
        "[Content_Types].xml": CONTENT_TYPES,
        "_rels/.rels": ROOT_RELS,
        "xl/styles.xml": STYLES_Y,
    }
    entries, rels = [], []
    for i, body in enumerate(bodies, start=1):
        for k in range(len(keys)):
            body = body.replace(f"@@{k}@@", str(index_of[k]))
        parts[f"xl/worksheets/sheet{i}.xml"] = (
            f'<worksheet xmlns="{MAIN}"><sheetData>{body}</sheetData></worksheet>'
        )
        rels.append(
            f'<Relationship Id="rId{i}" Type="{REL}/worksheet" Target="worksheets/sheet{i}.xml"/>'
        )
    for i in order if order is not None else range(len(sheets)):
        state = ' state="hidden"' if i in hidden else ""
        entries.append(
            f'<sheet name="{esc(sheets[i][0])}" sheetId="{i + 1}"{state} r:id="rId{i + 1}"/>'
        )
    pr = '<workbookPr date1904="1"/>' if date1904 else ""
    parts["xl/workbook.xml"] = (
        f'<workbook xmlns="{MAIN}" xmlns:r="{REL}">{pr}<sheets>{"".join(entries)}</sheets></workbook>'
    )
    parts["xl/_rels/workbook.xml.rels"] = (
        f'<Relationships xmlns="{PKG}">{"".join(rels)}</Relationships>'
    )
    if keys:
        items = []
        for p in range(len(keys)):
            kind, payload = keys[order_map[p]]
            items.append(
                f'<si><t xml:space="preserve">{esc(payload)}</t></si>'
                if kind == "t"
                else f"<si>{_rich(list(payload), True)}</si>"
            )
        parts["xl/sharedStrings.xml"] = (
            f'<sst xmlns="{MAIN}" count="{len(keys)}" uniqueCount="{len(keys)}">'
            + "".join(items)
            + "</sst>"
        )
    parts.update(extra_parts or {})  # parts no relationship names (never read as a worksheet)
    return build(parts)


def journal(rng: random.Random, count: int) -> list:
    """Header + ``count`` rows of inline text cells (row numbers 1..count+1)."""
    rows = [(1, [("inline", f, None) for f in FIELDS])]
    for i in range(count):
        r = base_row(rng, i + 1)
        r["value"] = r["value"].replace(",", ".")
        rows.append((i + 2, [("inline", r[f], None) for f in FIELDS]))
    return rows


def split_runs(rng: random.Random, text: str) -> list[str]:
    if len(text) < 2:
        return [text]
    cuts = sorted(rng.sample(range(1, len(text)), min(len(text) - 1, rng.randint(1, 3))))
    return [text[a:b] for a, b in zip([0, *cuts], [*cuts, len(text)])]


def gen_xlsx_sheets(c: Corpus, n: int) -> None:
    """Which worksheet is read: workbook order vs part order, empty and hidden sheets first."""
    rng = c.rng
    for _ in range(n):
        blank = [(1, [("empty", "", None), ("empty", "", 3)])]
        whitespace = [(1, [("inline", " ", None), ("inline", "", None)])]
        title = [(1, [("inline", "Отчёт (синтетика)", None)])]
        pool = [
            ("Журнал", journal(rng, rng.randint(1, 3))),
            ("Пусто", []),
            ("Пустые ячейки", blank),
            ("Пробелы", whitespace),
            ("Второй", journal(rng, rng.randint(1, 2))),
            ("Титул", title),
        ]
        chosen = [pool[0]] + rng.sample(pool[1:], rng.randint(1, 4))
        rng.shuffle(chosen)
        order = list(range(len(chosen)))
        if rng.random() < 0.6:
            rng.shuffle(order)  # workbook.xml order differs from the sheetN.xml part order
        hidden = frozenset(i for i in range(len(chosen)) if rng.random() < 0.25)
        data = workbook_y(chosen, order=order, hidden=hidden)
        listed = [chosen[i][0] + (" (hidden)" if i in hidden else "") for i in order]
        c.add("xlsx-sheets", "case.xlsx", data, note=f"workbook order {listed}")


def gen_xlsx_strings(c: Corpus, n: int) -> None:
    """The same content as shared, inline, rich (shared and inline) and str cells, with the shared
    table in a different order and with unused entries."""
    rng = c.rng
    for _ in range(n):
        base = journal(rng, rng.randint(1, 3))
        if (
            rng.random() < 0.3
        ):  # text that needs care in the canonical CSV: breaks, delimiters, quotes
            r = rng.randrange(1, len(base))
            j = rng.choice([0, 2, 4])
            kind, payload, style = base[r][1][j]
            base[r][1][j] = (kind, payload + rng.choice(["\n", "\r\n", ",", ";", '"', " "]), style)
        variant = rng.choice(["shared", "inline", "rich", "rich-inline", "str", "mixed"])
        rows = []
        for number, cells in base:
            out = []
            for _, payload, style in cells:
                kind = (
                    variant
                    if variant != "mixed"
                    else rng.choice(["shared", "inline", "rich", "rich-inline", "str"])
                )
                out.append(
                    (kind, split_runs(rng, payload) if kind.startswith("rich") else payload, style)
                )
            rows.append((number, out))
        shuffle = rng.random() < 0.7
        unused = ["не используется", "o999", "1e999"] if rng.random() < 0.3 else None
        data = workbook_y(
            [("Журнал", rows)],
            sst_order=random.Random(rng.random()) if shuffle else None,
            sst_unused=unused,
        )
        c.add(
            "xlsx-strings",
            "case.xlsx",
            data,
            note=f"{variant} shuffled={shuffle} unused={bool(unused)}",
        )


SERIALS_1900 = [
    "0",
    "0.5",
    "1",
    "59",
    "59.5",
    "59.999988425926",
    "60",
    "60.25",
    "60.999999",
    "61",
    "61.5",
    "46200",
    "46200.000005787037",
    "46200.4999999",
    "46200.999994212963",
    "46200.99999999",
    "46309.5",
    "46309.583333333336",
    "2958465",
    "2958465.99999",
    "2958465.999999999",
    "2958466",
    "-1",
    "-0.5",
    "1e-9",
    "4.62E4",
    "46200.5E0",
    "1E5",
]
SERIALS_1904 = [
    "0",
    "0.5",
    "1",
    "1462",
    "44738",
    "44738.75",
    "2957002.9999",
    "2957003",
    "2957003.999988",
    "2957003.999999999",
    "2957004",
    "2957004.5",
    "-1",
    "-1462",
    "1E3",
]


def gen_xlsx_date_systems(c: Corpus) -> None:
    """Serial dates in both date systems under date and non-date styles, and in the value column."""
    rng = c.rng
    for date1904, serials in ((False, SERIALS_1900), (True, SERIALS_1904)):
        for serial in serials:
            for style in (rng.choice(DATE_STYLES), rng.choice(NUMBER_STYLES)):
                rows = journal(rng, 1)
                rows[1][1][3] = (rng.choice(["n", "nt"]), serial, style)
                c.add(
                    "xlsx-date-systems",
                    "case.xlsx",
                    workbook_y([("Журнал", rows)], date1904=date1904),
                    note=f"date1904={date1904} time serial={serial} style={style}",
                )
        for serial in rng.sample(serials, 6):  # a serial in the value column under a date style
            rows = journal(rng, 2)
            rows[2][1][5] = ("n", serial, rng.choice(DATE_STYLES))
            c.add(
                "xlsx-date-systems",
                "case.xlsx",
                workbook_y([("Журнал", rows)], date1904=date1904),
                note=f"date1904={date1904} value serial={serial} date style",
            )
    for style in DATE_STYLES + NUMBER_STYLES:  # one ordinary serial under every style
        rows = journal(rng, 2)
        rows[1][1][3] = ("n", "46200.25", style)
        rows[2][1][5] = ("n", "12.5", style)
        c.add(
            "xlsx-date-systems",
            "case.xlsx",
            workbook_y([("Журнал", rows)]),
            note=f"style {style} on time and value",
        )


def gen_xlsx_unknown_cells(c: Corpus) -> None:
    """A cell type outside n/s/inlineStr/b/e/str/d where a converter might not look (a later or hidden
    sheet, beyond the header width, a title row, a part no relationship names), alone and next to
    another converter error: the cases desktop-cell-type-first may explain, which every engine must refuse."""
    rng = c.rng
    for kind in ("x", "date", "N", "S", "bogus"):
        for place in (
            "later sheet",
            "hidden later sheet",
            "earlier sheet",
            "beyond header width",
            "title row",
            "orphan part",
        ):
            for with_error in (False, True):
                rows = journal(rng, 2)
                if (
                    with_error
                ):  # another converter error in the data sheet: the API/Web name it first
                    rows[1][1][5] = ("b", "2", None)
                cell = [(kind, "1", None)]
                hidden: frozenset[int] = frozenset()
                extra = None
                if place == "later sheet":
                    sheets = [("Журнал", rows), ("Заметки", [(1, cell)])]
                elif place == "hidden later sheet":
                    sheets, hidden = [("Журнал", rows), ("Скрыто", [(1, cell)])], frozenset({1})
                elif place == "earlier sheet":
                    sheets = [("Заметки", [(1, cell)]), ("Журнал", rows)]
                elif place == "beyond header width":
                    rows[2] = (rows[2][0], [*rows[2][1], *cell])
                    sheets = [("Журнал", rows)]
                elif place == "title row":
                    sheets = [
                        ("Журнал", [(1, cell), *[(number + 1, cells) for number, cells in rows]])
                    ]
                else:
                    sheets = [("Журнал", rows)]
                    extra = {
                        "xl/worksheets/sheet9.xml": f'<worksheet xmlns="{MAIN}"><sheetData><row r="1">'
                        f'<c r="A1" t="{kind}"><v>1</v></c></row></sheetData></worksheet>'
                    }
                c.add(
                    "xlsx-unknown-cells",
                    "case.xlsx",
                    workbook_y(sheets, hidden=hidden, extra_parts=extra),
                    note=f"t={kind!r} in {place}{' + boolean 2' if with_error else ''}",
                )


def gen_xlsx_typed_values(c: Corpus, n: int) -> None:
    """Booleans, errors, dates and formula results in the value column (and in other columns)."""
    rng = c.rng
    typed = [
        ("b", "0"),
        ("b", "1"),
        ("b", "true"),
        ("b", ""),
        ("e", "#N/A"),
        ("e", "#DIV/0!"),
        ("e", "#VALUE!"),
        ("e", "#NUM!"),
        ("d", "2026-10-01T10:00:00Z"),
        ("d", "12.5"),
        ("str", "12.5"),
        ("str", " 12,5 "),
        ("formula-n", "12.5"),
        ("formula-n", "1E-400"),
        ("formula-str", "12.5"),
        ("formula-str", "<5"),
        ("formula-b", "1"),
        ("formula-e", "#REF!"),
        ("nt", "7"),
        ("n", "1e3"),
        ("n", "-0"),
    ]
    for _ in range(n):
        rows = journal(rng, rng.randint(1, 3))
        r = rng.randrange(1, len(rows))
        column = 5 if rng.random() < 0.75 else rng.randrange(len(FIELDS))
        kind, payload = rng.choice(typed)
        rows[r][1][column] = (kind, payload, rng.choice([None, None, 3, 2]))
        c.add(
            "xlsx-typed",
            "case.xlsx",
            workbook_y([("Журнал", rows)]),
            note=f"{FIELDS[column]} {kind} {payload!r}",
        )


# ---- imports that later receive corrections (run.py applies a plan from remediation.py) ---------
ANNOTATIONS = [
    "<5",
    "< 0,5",
    "н/обн",
    "не обн.",
    "простой",
    "ремонт",
    "-",
    "abc",
    "-3",
    "12kg",
    "1,000",
    "2e13",
    "",
]


def gen_remediation_imports(c: Corpus, n: int) -> None:
    """Screened groups (spikes, drops, scale mix-ups, flat runs) with lab annotations, invalid
    values, duplicates, future timestamps and short rows mixed in, as CSV (',' or ';') or XLSX
    (with Excel serial dates); run.py corrects and confirms rows of each through every engine."""
    rng = c.rng
    for _ in range(n):
        rows: list[list[str]] = []
        for g in range(rng.randint(1, 2)):
            source, indicator = rng.choice(SOURCES[:3]), rng.choice(INDICATORS[:4])
            base = rng.choice([0.5, 3.0, 47.0, 1200.0])
            mode = rng.choice(["spike", "drop", "scale", "flat", "spike", "noise"])
            size = rng.randint(6, 12)
            for i in range(size):
                v = base * (1 + rng.uniform(-0.1, 0.1))
                if mode == "spike" and i == size // 2:
                    v *= rng.choice([6, 20])
                elif mode == "drop" and i == size // 2:
                    v /= 10
                elif mode == "scale" and i == size - 1:
                    v *= 1000
                elif mode == "flat" and i >= 1:
                    v = round(base, 2)
                ts = f"2026-09-{1 + g:02d}T{i:02d}:{rng.choice(['00', '30'])}:00Z"
                rows.append(
                    [
                        f"g{g}r{i}",
                        FACILITY,
                        source,
                        ts,
                        indicator,
                        f"{v:.{rng.randint(0, 3)}f}",
                        "kg",
                        "raw",
                    ]
                )
        if mode == "flat":  # MAD must be positive for a flat run to count: add spread rows
            for i in range(4):
                rows.append(
                    [
                        f"s{i}",
                        FACILITY,
                        rows[0][2],
                        f"2026-08-0{i + 1}T00:00:00Z",
                        rows[0][4],
                        str(base * (0.5 + i / 2)),
                        "kg",
                        "raw",
                    ]
                )
        for _ in range(rng.randint(0, 3)):
            rows[rng.randrange(len(rows))][5] = rng.choice(ANNOTATIONS)
        extra = rng.random()
        if extra < 0.12:
            a = rng.randrange(len(rows))
            rows.append(
                [rows[a][0] + "d", FACILITY, rows[a][2], rows[a][3], rows[a][4], "7", "kg", "raw"]
            )
        elif extra < 0.2:
            rows[rng.randrange(len(rows))][3] = "2026-10-15T00:00:00Z"  # after the import reference
        elif extra < 0.25:
            rows[rng.randrange(len(rows))][7] = "rejected"
        rng.shuffle(rows)
        if rng.random() < 0.05:
            rows.insert(
                rng.randrange(len(rows)), rows[0][:5]
            )  # a short row: no correction is possible
        fmt = rng.random()
        if fmt < 0.2:
            sheet = [(1, [("inline", f, None) for f in FIELDS])]
            for i, row in enumerate(rows):
                cells = [(rng.choice(["inline", "shared"]), v, None) for v in row]
                if len(row) == len(FIELDS):
                    if rng.random() < 0.3 and row[3].startswith("2026-09"):
                        day, hour = int(row[3][8:10]), int(row[3][11:13])
                        cells[3] = ("n", str(46265 + day + hour / 24), 1)  # 46266 = 2026-09-01
                    if re.fullmatch(r"\d+(\.\d+)?", row[5]) and rng.random() < 0.6:
                        cells[5] = ("n", row[5], None)
                sheet.append((i + 2, cells))
            c.add(
                "remediation",
                "case.xlsx",
                workbook_y([("Журнал", sheet)]),
                note=f"xlsx {len(rows)} rows",
            )
        elif fmt < 0.4:
            for row in rows:
                if len(row) > 5:
                    row[5] = row[5].replace(".", ",")
            c.csv(
                "remediation", csv_text(H, rows, delimiter=";"), note=f"semicolon {len(rows)} rows"
            )
        else:
            c.csv(
                "remediation",
                csv_text(H, rows, eol=rng.choice(["\n", "\r\n"])),
                note=f"csv {len(rows)} rows",
            )


def generate(seed: int, scale: int = 1, remediation: int = 150) -> list[dict]:
    """~3270 cases at scale 1, ``remediation`` of them corrected after import (deterministic for a seed)."""
    c = Corpus(seed)
    gen_empty(c)
    gen_filenames(c)
    gen_lengths(c)
    gen_numeric(c, 520 * scale)
    gen_unicode(c, 220 * scale)
    gen_encodings(c, 90 * scale)
    gen_columns(c, 110 * scale)
    gen_delimiters(c, 70 * scale)
    gen_quotes(c, 120 * scale)
    gen_multiline(c, 80 * scale)
    gen_blank_lines(c, 90 * scale)
    gen_column_counts(c, 70 * scale)
    gen_line_endings(c, 40 * scale)
    gen_timestamps(c, 200 * scale)
    gen_units(c, 140 * scale)
    gen_duplicates(c, 60 * scale)
    gen_screening(c, 90 * scale)
    gen_totals(c, 50 * scale)
    gen_facility(c, 50 * scale)
    gen_xlsx(c, 420 * scale)
    gen_xlsx_dates(c)
    gen_profile(c)
    # Families added later draw from the generator after the ones above, so the bytes of every
    # earlier case stay as they were.
    gen_multiline_quoted(c, 200 * scale)
    gen_xlsx_sheets(c, 80 * scale)
    gen_xlsx_strings(c, 120 * scale)
    gen_xlsx_date_systems(c)
    gen_xlsx_typed_values(c, 80 * scale)
    gen_xlsx_unknown_cells(c)
    gen_remediation_imports(c, remediation)
    return c.cases
