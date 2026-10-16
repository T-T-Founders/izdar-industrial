"""One bounded acquisition at a time; durable intent precedes every device read."""

from .gateway_v1 import GatewayError, now, simulated
from .modbus import read_input_registers


def capture(spool, run_id, sequence, planned_at, allow_network=False):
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
    for channel in config["channels"]:
        raw = None
        if config["mode"] == "simulator":
            quality, value = simulated(config, channel, sequence)
            observed = tick["planned_at"]
        else:
            try:
                value, data = read_input_registers(config["endpoint"], channel)
                raw, quality = data.hex(), "good"
            except TimeoutError:
                quality, value = "timeout", None
            except OSError:
                quality, value = "offline", None
            except GatewayError as exc:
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
    return spool.finish(tick, samples)
