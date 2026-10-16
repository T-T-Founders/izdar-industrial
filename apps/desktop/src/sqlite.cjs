"use strict";
// Electron 44 and the supported Node 22.16+ test runtime include SQLite.
// Keep the small statement adapter to open existing sql.js database files.
const { DatabaseSync } = require("node:sqlite");
class DiskDatabase {
  constructor(filename, options = {}) {
    this.native = new DatabaseSync(filename, options);
    try { this.native.exec("PRAGMA busy_timeout=10000; PRAGMA cache_size=-8192; PRAGMA mmap_size=0; PRAGMA foreign_keys=ON;"); }
    catch (error) { this.native.close(); throw error; }
  }
  run(sql, params = []) {
    if (params.length) return this.native.prepare(sql).run(...params);
    return this.native.exec(sql);
  }
  exec(sql) {
    const rows = this.native.prepare(sql).all();
    if (!rows.length) return [];
    const columns = Object.keys(rows[0]);
    return [{ columns, values: rows.map(row => columns.map(key => row[key])) }];
  }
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
  close() { if (this.native.isOpen) this.native.close(); }
}
module.exports = { DiskDatabase };
