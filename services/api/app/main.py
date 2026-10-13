"""Minimal API bootstrap. No ingestion or production-grade security exists yet."""

from fastapi import FastAPI

app = FastAPI(
    title="IZDAR Industrial API",
    description="Experimental API; not a regulatory-compliant service.",
    version="0.1.0-alpha",
)


@app.get("/health", tags=["system"])
def health() -> dict[str, str]:
    """Liveness endpoint without sensitive operational details."""
    return {"status": "ok", "service": "izdar-api"}
