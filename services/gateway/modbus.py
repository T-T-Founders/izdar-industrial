"""Bounded Modbus TCP function 04 transport. No generic function/write primitive."""

from __future__ import annotations

import secrets
import socket
import struct
import time

from .gateway_v1 import GatewayError, decode_registers, register_count


class ModbusExceptionResponse(GatewayError):
    """Device answered FC04 with an exception PDU (0x84 + code).

    The public error code stays "protocol_error": the frozen quality vocabulary
    (gateway_v1.QUALITIES) and the Desktop evidence validator accept no other
    value, and failed samples must carry null raw_hex. The exception code is kept
    only on this object so the live collector can print it as a diagnostic.
    """

    def __init__(self, exception_code: int):
        super().__init__("protocol_error")
        self.exception_code = exception_code


class ModbusConnection:
    """One lazily opened TCP connection reused for sequential FC04 reads.

    Requests are strictly serial (one outstanding transaction). After ANY error
    the socket is closed, so a late or partial reply can never be mistaken for the
    answer to the next request; the next read reconnects. Not thread-safe.
    """

    def __init__(self, endpoint: dict):
        self.endpoint = endpoint
        self.socket: socket.socket | None = None
        self.connects = 0

    def close(self):
        connection, self.socket = self.socket, None
        if connection is not None:
            connection.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def read(self, channel: dict) -> tuple[str, bytes]:
        endpoint = self.endpoint
        deadline = time.monotonic() + endpoint["timeout_ms"] / 1000

        def remaining():
            value = deadline - time.monotonic()
            if value <= 0:
                raise TimeoutError()
            return value

        try:
            if self.socket is None:
                connection = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                self.socket = connection
                connection.settimeout(remaining())
                connection.connect((endpoint["host"], endpoint["port"]))
                self.connects += 1
            return self._exchange(self.socket, channel, remaining)
        except BaseException:
            self.close()
            raise

    def _exchange(self, connection, channel, remaining):
        endpoint = self.endpoint
        transaction = secrets.randbelow(65536)
        count = register_count(channel)
        # Protocol ID 0, Unit + FC04 + address + quantity. FC03/write functions are
        # deliberately absent; unit zero (broadcast) is refused by profile validation.
        request = struct.pack(
            ">HHHBBHH", transaction, 0, 6, endpoint["unit_id"], 4, channel["register"], count
        )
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
        if length == 3 and pdu[0] == 0x84:
            raise ModbusExceptionResponse(pdu[1])
        if pdu[0] != 4 or pdu[1] != count * 2 or len(pdu) != 2 + count * 2:
            raise GatewayError("protocol_error")
        raw = pdu[2:]
        return decode_registers(channel, raw), raw


def read_input_registers(endpoint: dict, channel: dict) -> tuple[str, bytes]:
    """Single read on a fresh connection that is closed afterwards."""
    with ModbusConnection(endpoint) as connection:
        return connection.read(channel)
