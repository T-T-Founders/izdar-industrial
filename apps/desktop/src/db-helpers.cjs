"use strict";

/**
 * Execute a read query through DiskDatabase's LRU statement cache when available,
 * falling back to one-shot prepare/bind/step/free on sql.js-compatible handles.
 */
function selectAll(db, sql, args = []) {
  const params = args || [];
  if (typeof db.all === "function") return db.all(sql, params);
  const statement = db.prepare(sql);
  try {
    if (params.length) statement.bind(params);
    const rows = [];
    while (statement.step()) rows.push(statement.getAsObject());
    return rows;
  } finally {
    statement.free();
  }
}

/** Execute a read query and return the first row, or null when empty. */
function selectOne(db, sql, args = []) {
  return selectAll(db, sql, args)[0] || null;
}

module.exports = { selectAll, selectOne };
