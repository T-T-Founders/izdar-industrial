"""IZDAR demo-only API. Deliberately has no persistent storage or authentication."""

from __future__ import annotations

import os

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from .validation import MAX_BYTES, CSVValidationError, validate_csv_bytes

app = FastAPI(title="IZDAR Industrial API", version="0.2.0-alpha", description="Ephemeral data quality demo; not for production industrial data")
origins = [x.strip() for x in os.getenv("IZDAR_CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",") if x.strip()]
app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST"], allow_headers=["Content-Type"])


@app.get("/health", tags=["system"])
def health() -> dict[str, str]:
    return {"status": "ok", "service": "izdar-api"}


@app.post("/api/v1/validate", tags=["demo"])
async def validate_upload(file: UploadFile = File(...)) -> dict:
    """Read and check an uploaded CSV in memory; never persist the file."""
    if not file.filename:
        raise HTTPException(status_code=400, detail="CSV filename is required")
    try:
        content = await file.read(MAX_BYTES + 1)
        return validate_csv_bytes(content, file.filename)
    except CSVValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    finally:
        await file.close()
