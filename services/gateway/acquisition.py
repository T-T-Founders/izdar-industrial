"""One bounded acquisition at a time; durable intent precedes every device read."""

from .gateway_v1 import GatewayError, now, simulated
from .modbus import ModbusConnection, ModbusExceptionResponse


def capture(spool, run_id, sequence, planned_at, allow_network=False, diagnostics=None):
    """diagnostics: optional list receiving transient notes that are NOT journaled."""
    config = spool.config(run_id)
    if config["mode"] != "simulator" and not allow_network:
        raise GatewayError("network_disabled_explicit_opt_in_required")
    tick, fresh = spool.reserve(run_id, sequence, planned_at)
    if not fresh:
        result = spool.export(run_id, sequence - 1, 1)["entries"]
        if not result or result[0]["sequence"] != sequence:
            raise GatewayError("pending_capture_recover_first")
        return result[0]
    samples = []
    # One TCP connection per tick, shared by every channel of the single endpoint.
    # It is dropped after any error and reopened by the next channel's read.
    link = ModbusConnection(config["endpoint"]) if config["mode"] != "simulator" else None
    try:
        for channel in config["channels"]:
            raw = None
            if link is None:
                quality, value = simulated(config, channel, sequence)
                observed = tick["planned_at"]
            else:
                try:
                    value, data = link.read(channel)
                    raw, quality = data.hex(), "good"
                except TimeoutError:
                    quality, value = "timeout", None
                except OSError:
                    quality, value = "offline", None
                except GatewayError as exc:
                    if isinstance(exc, ModbusExceptionResponse) and diagnostics is not None:
                        diagnostics.append(
                            {
                                "channel_id": channel["id"],
                                "modbus_exception_code": exc.exception_code,
                            }
                        )
                    quality, value = (
                        ("invalid_value" if str(exc) == "invalid_value" else "protocol_error"),
                        None,
                    )
                observed = now()
            samples.append(
                {
                    "channel_id": channel["id"],
                    "observed_at_utc": observed,
                    "quality": quality,
                    "value": value,
                    "raw_hex": raw,
                }
            )
    finally:
        if link is not None:
            link.close()
    return spool.finish(tick, samples)
