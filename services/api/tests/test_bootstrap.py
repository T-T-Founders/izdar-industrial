"""One-time setup must produce a usable account without quietly changing the secret."""

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import bootstrap, database
from app.models import Base, Facility, Tenant, User
from app.security import verify_password

SYNTHETIC_PASSWORD = "  Local sample with spaces  "


@pytest.fixture
def empty_store(tmp_path, monkeypatch):
    settings = {
        "IZDAR_DATABASE_URL": "sqlite+pysqlite:///" + str(tmp_path / "bootstrap.sqlite"),
        "IZDAR_BOOTSTRAP_TENANT_SLUG": "qa-synthetic",
        "IZDAR_BOOTSTRAP_TENANT_NAME": "Synthetic QA",
        "IZDAR_BOOTSTRAP_ADMIN_EMAIL": "  Operator@Example.Invalid  ",
        "IZDAR_BOOTSTRAP_ADMIN_PASSWORD": SYNTHETIC_PASSWORD,
        "IZDAR_BOOTSTRAP_FACILITY_CODE": "KZ-DEMO-A",
    }
    for key, value in settings.items():
        monkeypatch.setenv(key, value)
    database.engine.cache_clear()
    try:
        Base.metadata.create_all(database.engine())
        with Session(database.engine()) as db:
            yield db
    finally:
        database.engine().dispose()
        database.engine.cache_clear()


def test_bootstrap_normalizes_email_but_keeps_the_exact_password(empty_store, capsys):
    bootstrap.main()
    account = empty_store.scalars(select(User)).one()
    assert account.email == "operator@example.invalid"
    assert verify_password(account.password_hash, SYNTHETIC_PASSWORD)
    assert SYNTHETIC_PASSWORD.strip() not in capsys.readouterr().out


@pytest.mark.parametrize(
    "email",
    [
        "@",
        "operator@",
        "operator@example",
        "operator @example.invalid",
        "operator\x7f@example.invalid",
        "operator@@example.invalid",
        "İ" * 130 + "@example.invalid",  # Lowercasing expands the stored address past 254.
    ],
)
def test_bootstrap_rejects_an_unusable_account_before_writing(empty_store, monkeypatch, email):
    monkeypatch.setenv("IZDAR_BOOTSTRAP_ADMIN_EMAIL", email)
    with pytest.raises(SystemExit, match="Invalid email"):
        bootstrap.main()
    for model in (Tenant, User, Facility):
        assert empty_store.scalar(select(func.count()).select_from(model)) == 0


def test_bootstrap_rejects_short_password_without_echoing_it(empty_store, monkeypatch, capsys):
    short = "Test-short"
    monkeypatch.setenv("IZDAR_BOOTSTRAP_ADMIN_PASSWORD", short)
    with pytest.raises(SystemExit, match="Password length") as failure:
        bootstrap.main()
    assert short not in str(failure.value)
    assert short not in "".join(capsys.readouterr())
    assert empty_store.scalar(select(func.count()).select_from(Tenant)) == 0
