"""Frozen gateway profile, decoding and deterministic evidence/export protocol v1."""

from __future__ import annotations

import csv
import hashlib
import io
import ipaddress
import json
import re
import struct
from datetime import datetime, timezone, timedelta
from decimal import Decimal, localcontext
from fractions import Fraction

VERSION = "readonly-acquisition-v1"
CSV_CONTRACT = "unified-2026-10-14"
MAX_BYTES = 2 * 1024 * 1024
IDENTIFIER = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")
INDICATORS = {"CO2", "SO2", "NOX", "CO", "H2S", "PM10", "PM2.5", "DUST"}
UNITS = {
    "mass_observation": {"kg", "g", "t"},
    "mass_counter": {"kg", "g", "t"},
    "mass_rate": {"kg/h", "g/s"},
    "concentration": {"mg/m3"},
}
QUALITIES = {
    "good",
    "offline",
    "missing",
    "timeout",
    "protocol_error",
    "invalid_value",
    "interrupted",
}


class GatewayError(ValueError):
    """Stable public error code, never remote exception text or credentials."""


def canonical(value) -> bytes:
    return json.dumps(
        value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False
    ).encode("utf-8")


def digest(value) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


def load_json(raw: bytes):
    if len(raw) > MAX_BYTES:
        raise GatewayError("input_too_large")

    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise GatewayError("duplicate_json_key")
            result[key] = value
        return result

    try:
        return json.loads(
            raw, object_pairs_hook=unique, parse_constant=lambda _: invalid("nonfinite_json")
        )
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise GatewayError("invalid_json") from exc


def invalid(code):
    raise GatewayError(code)


def fields(value, required, optional=()):
    if (
        not isinstance(value, dict)
        or set(value) - set(required) - set(optional)
        or set(required) - set(value)
    ):
        raise GatewayError("invalid_fields")


def integer(value, minimum, maximum):
    if type(value) is not int or not minimum <= value <= maximum:
        raise GatewayError("invalid_integer")
    return value


def identifier(value):
    if not isinstance(value, str) or not IDENTIFIER.fullmatch(value):
        raise GatewayError("invalid_identifier")
    return value


def decimal(value):
    if not isinstance(value, str) or not re.fullmatch(r"-?[0-9]{1,13}(?:\.[0-9]{1,12})?", value):
        raise GatewayError("invalid_decimal")
    return Fraction(value)


def decimal_text(value: Fraction) -> str:
    # Inputs are finite decimals or IEEE binary32: their denominators contain
    # only powers of 2/5. 200 digits covers every bounded scaling combination.
    with localcontext() as context:
        context.prec = 200
        text = format(Decimal(value.numerator) / Decimal(value.denominator), "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def utc(value) -> str:
    if not isinstance(value, str) or not re.fullmatch(
        r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z", value
    ):
        raise GatewayError("explicit_utc_required")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise GatewayError("invalid_timestamp") from exc
    return parsed.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def profile(value: dict) -> dict:
    fields(
        value,
        ("version", "mode", "facility_code", "channels"),
        ("endpoint", "seed", "offline_every", "missing_every", "start_utc", "interval_ms"),
    )
    if value["version"] != VERSION or value["mode"] not in ("simulator", "modbus_tcp"):
        raise GatewayError("unsupported_profile_version_or_mode")
    identifier(value["facility_code"])
    channels = value["channels"]
    if not isinstance(channels, list) or not 1 <= len(channels) <= 16:
        raise GatewayError("channel_limit")
    seen, streams = set(), set()
    for channel in channels:
        fields(
            channel,
            ("id", "source_id", "indicator", "quantity_kind", "unit"),
            ("base", "amplitude", "register", "data_type", "word_order", "scale", "offset"),
        )
        identifier(channel["id"])
        identifier(channel["source_id"])
        if channel["id"] in seen:
            raise GatewayError("duplicate_channel")
        seen.add(channel["id"])
        if not all(isinstance(channel[k], str) for k in ("indicator", "quantity_kind", "unit")):
            raise GatewayError("unsupported_quantity_or_unit")
        stream = (channel["source_id"], channel["indicator"], channel["quantity_kind"])
        if stream in streams:
            raise GatewayError("duplicate_stream")
        streams.add(stream)
        if channel["indicator"] not in INDICATORS or channel["unit"] not in UNITS.get(
            channel["quantity_kind"], set()
        ):
            raise GatewayError("unsupported_quantity_or_unit")
        if value["mode"] == "simulator":
            fields(
                channel,
                ("id", "source_id", "indicator", "quantity_kind", "unit", "base", "amplitude"),
            )
            decimal(channel["base"])
            if decimal(channel["amplitude"]) < 0:
                raise GatewayError("invalid_amplitude")
        else:
            fields(
                channel,
                (
                    "id",
                    "source_id",
                    "indicator",
                    "quantity_kind",
                    "unit",
                    "register",
                    "data_type",
                    "word_order",
                    "scale",
                    "offset",
                ),
            )
            integer(channel["register"], 0, 65535)
            if channel["data_type"] not in (
                "uint16",
                "int16",
                "uint32",
                "int32",
                "float32",
            ) or channel["word_order"] not in ("big", "swapped"):
                raise GatewayError("unsupported_encoding")
            if (
                channel["register"] + register_count(channel) > 65536
                or decimal(channel["scale"]) == 0
            ):
                raise GatewayError("invalid_register_or_scale")
            decimal(channel["offset"])
    if value["mode"] == "simulator":
        if "endpoint" in value:
            raise GatewayError("simulator_has_no_network")
        integer(value.get("seed"), 0, 2**32 - 1)
        utc(value.get("start_utc"))
        integer(value.get("interval_ms"), 100, 60000)
        for key in ("offline_every", "missing_every"):
            integer(value.get(key, 0), 0, 1000000)
    else:
        if any(
            key in value
            for key in ("seed", "offline_every", "missing_every", "start_utc", "interval_ms")
        ):
            raise GatewayError("invalid_modbus_options")
        endpoint = value.get("endpoint")
        fields(endpoint, ("host", "port", "unit_id", "timeout_ms"))
        if not isinstance(endpoint, dict):
            raise GatewayError("invalid_fields")
        if not isinstance(endpoint["host"], str):
            raise GatewayError("literal_private_ipv4_required")
        try:
            address = ipaddress.IPv4Address(endpoint["host"])
        except (ValueError, TypeError) as exc:
            raise GatewayError("literal_private_ipv4_required") from exc
        networks = ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.1/32")
        if not any(address in ipaddress.IPv4Network(net) for net in networks):
            raise GatewayError("literal_private_ipv4_required")
        integer(endpoint["port"], 1, 65535)
        integer(endpoint["unit_id"], 1, 247)
        integer(endpoint["timeout_ms"], 100, 5000)
    # Detach caller-owned values before hashing or acquisition.
    return json.loads(canonical(value))


def register_count(channel):
    return 1 if channel["data_type"] in ("uint16", "int16") else 2


def decode_registers(channel: dict, raw: bytes) -> str:
    if len(raw) != 2 * register_count(channel):
        raise GatewayError("protocol_error")
    if len(raw) == 4 and channel["word_order"] == "swapped":
        raw = raw[2:] + raw[:2]
    fmt = {"uint16": ">H", "int16": ">h", "uint32": ">I", "int32": ">i", "float32": ">f"}[
        channel["data_type"]
    ]
    value = struct.unpack(fmt, raw)[0]
    try:
        fraction = Fraction(value)
    except (ValueError, OverflowError) as exc:
        raise GatewayError("invalid_value") from exc
    return decimal_text(fraction * decimal(channel["scale"]) + decimal(channel["offset"]))


def simulated(config: dict, channel: dict, sequence: int) -> tuple[str, str | None]:
    for key, quality in (("offline_every", "offline"), ("missing_every", "missing")):
        every = config.get(key, 0)
        if every and (sequence + 1) % every == 0:
            return quality, None
    jitter = int(digest([config["seed"], sequence, channel["id"]])[:8], 16) % 2001 - 1000
    value = decimal(channel["base"]) + decimal(channel["amplitude"]) * Fraction(jitter, 1000)
    return "good", decimal_text(value)


def synthetic_time(config, sequence):
    epoch = datetime.fromisoformat(utc(config["start_utc"]).replace("Z", "+00:00"))
    try:
        return utc(
            (epoch + timedelta(milliseconds=sequence * config["interval_ms"]))
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z")
        )
    except OverflowError as exc:
        raise GatewayError("timestamp_out_of_range") from exc


def verify_samples(config, sequence, planned_at, samples, interrupted=False):
    if not isinstance(samples, list) or len(samples) != len(config["channels"]):
        raise GatewayError("sample_count_mismatch")
    for channel, sample in zip(config["channels"], samples):
        fields(sample, ("channel_id", "observed_at_utc", "quality", "value", "raw_hex"))
        if (
            sample["channel_id"] != channel["id"]
            or not isinstance(sample["quality"], str)
            or sample["quality"] not in QUALITIES
        ):
            raise GatewayError("invalid_sample")
        utc(sample["observed_at_utc"])
        if interrupted:
            if sample["quality"] != "interrupted":
                raise GatewayError("invalid_interrupted_result")
        elif config["mode"] == "simulator":
            quality, value = simulated(config, channel, sequence)
            if (
                planned_at != synthetic_time(config, sequence)
                or (sample["quality"], sample["value"], sample["observed_at_utc"])
                != (quality, value, planned_at)
                or sample["raw_hex"] is not None
            ):
                raise GatewayError("simulator_replay_mismatch")
        elif sample["quality"] == "good":
            if (
                not isinstance(sample["raw_hex"], str)
                or len(sample["raw_hex"]) != register_count(channel) * 4
            ):
                raise GatewayError("register_replay_mismatch")
            try:
                value = decode_registers(channel, bytes.fromhex(sample["raw_hex"]))
            except (TypeError, ValueError) as exc:
                raise GatewayError("register_replay_mismatch") from exc
            if sample["value"] != value:
                raise GatewayError("register_replay_mismatch")
        if sample["quality"] != "good" and (
            sample["value"] is not None or sample["raw_hex"] is not None
        ):
            raise GatewayError("failed_sample_must_be_null")


def csv_export(run_id, config, entries, allow_synthetic=False) -> bytes:
    if config["mode"] == "simulator" and not allow_synthetic:
        raise GatewayError("synthetic_export_requires_acknowledgement")
    if any(c["quantity_kind"] != "mass_observation" for c in config["channels"]):
        raise GatewayError("quantity_cannot_enter_mass_csv")
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(
        (
            "observation_id",
            "facility_id",
            "source_id",
            "observed_at_utc",
            "indicator",
            "value",
            "unit",
            "status",
        )
    )
    for entry in entries:
        for channel, sample in zip(config["channels"], entry["samples"]):
            if sample["quality"] != "good":
                raise GatewayError("quality_blocks_csv_export_use_json")
            observation_id = (
                "gw-"
                + digest([VERSION, run_id, digest(config), entry["sequence"], channel["id"]])[:48]
            )
            writer.writerow(
                (
                    observation_id,
                    config["facility_code"],
                    channel["source_id"],
                    sample["observed_at_utc"],
                    channel["indicator"],
                    sample["value"],
                    channel["unit"],
                    "raw",
                )
            )
    result = stream.getvalue().encode("utf-8")
    if len(result) > MAX_BYTES:
        raise GatewayError("export_too_large")
    return result
