"""Frozen, independent gateway SQLite schema. Never opens a Desktop database."""

APPLICATION_ID = 0x495A4757
SCHEMA_VERSION = 1
SCHEMA = (
    "CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id=1), max_ticks INTEGER NOT NULL CHECK(max_ticks BETWEEN 1 AND 1000000))",
    "CREATE TABLE runs (id TEXT PRIMARY KEY, profile_json TEXT NOT NULL, profile_sha256 TEXT NOT NULL, created_at TEXT NOT NULL)",
    "CREATE TABLE ticks (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), sequence INTEGER NOT NULL CHECK(sequence>=0), planned_at TEXT NOT NULL, UNIQUE(run_id,sequence))",
    "CREATE TABLE results (position INTEGER PRIMARY KEY, tick_id TEXT NOT NULL UNIQUE REFERENCES ticks(id), manifest_json TEXT NOT NULL, sha256 TEXT NOT NULL UNIQUE, previous_sha256 TEXT)",
    "CREATE TRIGGER results_chain BEFORE INSERT ON results BEGIN SELECT CASE WHEN NEW.position != COALESCE((SELECT MAX(position)+1 FROM results),1) OR NEW.previous_sha256 IS NOT (SELECT sha256 FROM results ORDER BY position DESC LIMIT 1) THEN RAISE(ABORT,'gateway chain mismatch') END; END",
) + tuple(
    f"CREATE TRIGGER {table}_no_{op.lower()} BEFORE {op} ON {table} BEGIN SELECT RAISE(ABORT,'gateway evidence is append-only'); END"
    for table in ("settings", "runs", "ticks", "results")
    for op in ("UPDATE", "DELETE")
)
