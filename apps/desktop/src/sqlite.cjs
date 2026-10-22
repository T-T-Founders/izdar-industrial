"use strict";
// Electron 44 and the supported Node 22.16+ test runtime include SQLite.
// Keep the small statement adapter to open existing sql.js database files.
const { DatabaseSync } = require("node:sqlite");
// Prepared statements kept per connection (least recently used dropped first).
const STATEMENT_CACHE_LIMIT = 128;
class DiskDatabase {
  constructor(filename, options = {}) {
    this.native = new DatabaseSync(filename, options);
    this._stmts = new Map();
    try { this.native.exec("PRAGMA busy_timeout=10000; PRAGMA cache_size=-8192; PRAGMA mmap_size=0; PRAGMA foreign_keys=ON;"); }
    catch (error) { this.native.close(); throw error; }
  }
  _stmt(sql) {
    let statement = this._stmts.get(sql);
    if (statement) { this._stmts.delete(sql); this._stmts.set(sql, statement); return statement; }
    statement = this.native.prepare(sql);
    this._stmts.set(sql, statement);
    if (this._stmts.size > STATEMENT_CACHE_LIMIT) this._stmts.delete(this._stmts.keys().next().value);
    return statement;
  }
  run(sql, params = []) {
    if (params.length) return this._stmt(sql).run(...params);
    return this.native.exec(sql);
  }
  exec(sql) {
    const rows = this._stmt(sql).all();
    if (!rows.length) return [];
    const columns = Object.keys(rows[0]);
    return [{ columns, values: rows.map(row => columns.map(key => row[key])) }];
  }
  /** Every row at once, as plain objects (a cached statement: nothing iterates it meanwhile). */
  all(sql, params = []) {
    return this._stmt(sql).all(...params).map(row => ({ ...row }));
  }
  // Independent, promptly closed cursor: large evidence reads need no all-row buffer.
  *iterate(sql, params = []) {
    const statement = this.prepare(sql);
    try {
      statement.bind(params);
      while (statement.step()) yield statement.getAsObject();
    } finally { statement.free(); }
  }
  // Not cached: two open iterators of one statement would interfere.
  prepare(sql) {
    const statement = this.native.prepare(sql);
    let params = [], iterator, current;
    return {
      bind(values) { params = values; },
      step() {
        iterator ||= statement.iterate(...params);
        const next = iterator.next(); current = next.value;
        return !next.done;
      },
      getAsObject() { return { ...current }; },
      free() { iterator?.return(); },
    };
  }
  snapshot(filename) { this.native.prepare("VACUUM INTO ?").run(filename); }
  close() { this._stmts.clear(); if (this.native.isOpen) this.native.close(); }
}
module.exports = { DiskDatabase };
