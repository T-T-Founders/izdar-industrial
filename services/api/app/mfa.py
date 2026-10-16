"""RFC 6238 TOTP, recovery codes, and AEAD-encrypted credential storage.

Zero leakage of secrets, OTPs or recovery codes into logs or audit metadata.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
import struct
import time
from urllib.parse import quote

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi import HTTPException

MFA_KEY_ENV = "IZDAR_MFA_ENCRYPTION_KEY"
TOTP_STEP_SECONDS = 30
TOTP_DIGITS = 6
NUM_RECOVERY_CODES = 8

# Key versions. v1 used sha256(master) directly for both AES-GCM and the recovery
# HMAC. v2 derives purpose-separated keys with HKDF. v1 rows keep verifying; new
# secrets and recovery digests are written as v2.
LEGACY_KEY_VERSION = 1
CURRENT_KEY_VERSION = 2
HKDF_INFO_TOTP = b"izdar/totp-aesgcm/v1"
HKDF_INFO_RECOVERY = b"izdar/recovery-hmac/v1"
RECOVERY_V2_PREFIX = "v2:"


def get_mfa_encryption_key() -> bytes:
    key_str = os.getenv(MFA_KEY_ENV, "")
    if len(key_str) < 32:
        raise HTTPException(
            status_code=503,
            detail="MFA security encryption settings are not configured (minimum 32 chars)",
        )
    return hashlib.sha256(key_str.encode("utf-8")).digest()


def _hkdf(info: bytes) -> bytes:
    key_str = os.getenv(MFA_KEY_ENV, "")
    if len(key_str) < 32:
        raise HTTPException(
            status_code=503,
            detail="MFA security encryption settings are not configured (minimum 32 chars)",
        )
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=info).derive(
        key_str.encode("utf-8")
    )


def _totp_key(key_version: int) -> bytes:
    if key_version == LEGACY_KEY_VERSION:
        return get_mfa_encryption_key()
    if key_version == CURRENT_KEY_VERSION:
        return _hkdf(HKDF_INFO_TOTP)
    raise ValueError(f"Unsupported MFA key version: {key_version}")


def token_key_version(token: str) -> int:
    """Key version recorded in an encrypted secret (authenticated through the AAD)."""
    head = token.split(":", 1)[0]
    if not (head.startswith("v") and head[1:].isdigit()):
        raise ValueError("Invalid encrypted secret format")
    return int(head[1:])


def encrypt_totp_secret(
    secret: str, tenant_id: str, user_id: str, key_version: int = CURRENT_KEY_VERSION
) -> str:
    key = _totp_key(key_version)
    aesgcm = AESGCM(key)
    nonce = os.urandom(12)
    aad = f"{tenant_id}:{user_id}:v{key_version}".encode("utf-8")
    ct = aesgcm.encrypt(nonce, secret.encode("utf-8"), aad)
    nonce_b64 = base64.urlsafe_b64encode(nonce).decode("ascii")
    ct_b64 = base64.urlsafe_b64encode(ct).decode("ascii")
    return f"v{key_version}:{nonce_b64}:{ct_b64}"


def decrypt_totp_secret(
    token: str, tenant_id: str, user_id: str, key_version: int | None = None
) -> str:
    """Decrypt using the version recorded in the token.

    When `key_version` is given (the user's stored version) it must match.
    """
    parts = token.split(":")
    if len(parts) != 3:
        raise ValueError("Invalid encrypted secret format")
    ver_str, nonce_b64, ct_b64 = parts
    key_version = token_key_version(token) if key_version is None else key_version
    if ver_str != f"v{key_version}":
        raise ValueError(f"Mismatched MFA key version: {ver_str}")
    try:
        nonce = base64.urlsafe_b64decode(nonce_b64)
        ct = base64.urlsafe_b64decode(ct_b64)
        aad = f"{tenant_id}:{user_id}:v{key_version}".encode("utf-8")
        key = _totp_key(key_version)
        aesgcm = AESGCM(key)
        return aesgcm.decrypt(nonce, ct, aad).decode("utf-8")
    except (InvalidTag, ValueError) as exc:
        raise ValueError("MFA credential decryption or authenticity check failed") from exc


def generate_totp_secret() -> str:
    """Generate 20 cryptographically random bytes encoded as RFC 3548 Base32."""
    raw = secrets.token_bytes(20)
    return base64.b32encode(raw).decode("ascii").rstrip("=")


def get_otpauth_uri(secret_b32: str, email: str, issuer: str = "IZDAR Industrial") -> str:
    quoted_issuer = quote(issuer)
    quoted_email = quote(email)
    return (
        f"otpauth://totp/{quoted_issuer}:{quoted_email}?"
        f"secret={secret_b32}&issuer={quoted_issuer}&algorithm=SHA1&digits={TOTP_DIGITS}&period={TOTP_STEP_SECONDS}"
    )


def compute_totp(secret_b32: str, step: int) -> str:
    padding = "=" * ((8 - len(secret_b32) % 8) % 8)
    key = base64.b32decode(secret_b32.upper() + padding)
    msg = struct.pack(">Q", step)
    h = hmac.new(key, msg, hashlib.sha1).digest()
    offset = h[-1] & 0x0F
    code = (
        ((h[offset] & 0x7F) << 24)
        | ((h[offset + 1] & 0xFF) << 16)
        | ((h[offset + 2] & 0xFF) << 8)
        | (h[offset + 3] & 0xFF)
    )
    return str(code % (10**TOTP_DIGITS)).zfill(TOTP_DIGITS)


def current_time_step() -> int:
    return int(time.time()) // TOTP_STEP_SECONDS


def verify_totp_code(
    secret_b32: str, code: str, last_used_step: int | None = None
) -> tuple[bool, int | None]:
    """Verify 6-digit TOTP code within [-1, +1] step window. Replayed steps are rejected."""
    code_clean = code.strip()
    if not code_clean.isascii() or not code_clean.isdigit() or len(code_clean) != TOTP_DIGITS:
        return False, None
    now_step = current_time_step()
    for delta in (0, -1, 1):
        step = now_step + delta
        if last_used_step is not None and step <= last_used_step:
            continue
        expected = compute_totp(secret_b32, step)
        if secrets.compare_digest(code_clean, expected):
            return True, step
    return False, None


def normalize_recovery_code(code: str) -> str:
    return code.replace("-", "").replace(" ", "").strip().upper()


def _recovery_digests(code: str) -> tuple[str, str]:
    """(v2 digest with prefix, legacy v1 digest) for the same normalized code."""
    norm = normalize_recovery_code(code).encode("utf-8")
    v2 = hmac.new(_hkdf(HKDF_INFO_RECOVERY), norm, hashlib.sha256).hexdigest()
    v1 = hmac.new(get_mfa_encryption_key(), norm, hashlib.sha256).hexdigest()
    return RECOVERY_V2_PREFIX + v2, v1


def hash_recovery_code(code: str) -> str:
    """Current (v2, HKDF-separated) digest; stored with a version prefix."""
    return _recovery_digests(code)[0]


def generate_recovery_codes() -> tuple[list[str], list[str]]:
    """Generate 128-bit CSPRNG single-use recovery codes and their HMAC-SHA256 digests."""
    plain = []
    hashed = []
    for _ in range(NUM_RECOVERY_CODES):
        token = secrets.token_hex(16).upper()
        code = f"{token[0:8]}-{token[8:16]}-{token[16:24]}-{token[24:32]}"
        plain.append(code)
        hashed.append(hash_recovery_code(code))
    return plain, hashed


def verify_and_consume_recovery_code(
    entered: str, hashed_codes: list[str] | None
) -> tuple[bool, list[str]]:
    if not hashed_codes:
        return False, []
    digest_v2, digest_v1 = _recovery_digests(entered)
    for idx, item in enumerate(hashed_codes):
        # Unprefixed entries are legacy v1 rows created before key separation.
        expected = digest_v2 if item.startswith(RECOVERY_V2_PREFIX) else digest_v1
        if secrets.compare_digest(expected, item):
            remaining = hashed_codes[:idx] + hashed_codes[idx + 1 :]
            return True, remaining
    return False, hashed_codes
