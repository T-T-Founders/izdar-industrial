"use strict";
// Display-only selection over the existing, facility-scoped import summaries.
// Never replay, aggregate measurements, or change a saved validation verdict here.
(() => {
  const FILTERS = Object.freeze(["all", "errors", "warnings", "integrity"]);
  const PAGE_SIZE = 25;
  const count = value => Number.isSafeInteger(value) && value >= 0;

  function quality(file) {
    const summary = file?.summary;
    const mismatch = file?.integrity?.status === "mismatch" || summary?.damaged === true;
    const available = Boolean(summary && !mismatch && count(summary.rows) && count(summary.accepted_rows) &&
      summary.accepted_rows <= summary.rows && count(summary.errors) && count(summary.warnings));
    return { mismatch, available, errors: available ? summary.errors : 0, warnings: available ? summary.warnings : 0 };
  }

  function select(files, options = {}) {
    const query = (typeof options.query === "string" ? options.query : "").slice(0, 160).trim().normalize("NFKC").toLowerCase();
    const filter = FILTERS.includes(options.filter) ? options.filter : "all";
    const counts = { all: 0, errors: 0, warnings: 0, integrity: 0 }, matches = [];
    for (const file of files) {
      if (!String(file.dataset?.filename ?? "").normalize("NFKC").toLowerCase().includes(query)) continue;
      const q = quality(file), belongs = { all: true, errors: q.errors > 0, warnings: q.warnings > 0, integrity: q.mismatch };
      for (const key of FILTERS) if (belongs[key]) counts[key]++;
      if (belongs[filter]) matches.push(file);
    }
    const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    const requestedPage = Number.isSafeInteger(options.page) ? options.page : 0;
    const page = Math.min(pages - 1, Math.max(0, requestedPage)), start = page * PAGE_SIZE;
    return { counts, filter, page, pages, total: files.length, matched: matches.length,
      from: matches.length ? start + 1 : 0, to: Math.min(start + PAGE_SIZE, matches.length), items: matches.slice(start, start + PAGE_SIZE) };
  }

  window.EnvironmentalWorkspace = Object.freeze({ FILTERS, PAGE_SIZE, quality, select });
})();
