"""Bounded Modbus TCP function 04 transport. No generic function/write primitive."""

from __future__ import annotations

import secrets
import socket
import struct
import time

from .gateway_v1 import GatewayError, decode_registers, register_count


def read_input_registers(endpoint: dict, channel: dict) -> tuple[str, bytes]:
    transaction = secrets.randbelow(65536)
    count = register_count(channel)
    # Protocol ID 0, Unit + FC04 + address + quantity. FC03/write functions are
    # deliberately absent; unit zero (broadcast) is refused by profile validation.
    request = struct.pack(
        ">HHHBBHH", transaction, 0, 6, endpoint["unit_id"], 4, channel["register"], count
    )
    timeout = endpoint["timeout_ms"] / 1000
    deadline = time.monotonic() + timeout

    def remaining():
        value = deadline - time.monotonic()
        if value <= 0:
            raise TimeoutError()
        return value

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as connection:
        connection.settimeout(remaining())
        connection.connect((endpoint["host"], endpoint["port"]))
        connection.settimeout(remaining())
        connection.sendall(request)

        def receive(size):
            data = bytearray()
            while len(data) < size:
                connection.settimeout(remaining())
                part = connection.recv(size - len(data))
                if not part:
                    raise GatewayError("protocol_error")
                data.extend(part)
            return bytes(data)

        tid, protocol, length, unit = struct.unpack(">HHHB", receive(7))
        if (
            tid != transaction
            or protocol != 0
            or unit != endpoint["unit_id"]
            or length not in (3, 3 + count * 2)
        ):
            raise GatewayError("protocol_error")
        pdu = receive(length - 1)
        if pdu[0] != 4 or pdu[1] != count * 2 or len(pdu) != 2 + count * 2:
            raise GatewayError("protocol_error")
        raw = pdu[2:]
        return decode_registers(channel, raw), raw
