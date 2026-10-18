"use strict";
// Import policy over gateway-evidence-v1 packages. Not a replay boundary: it never
// changes the canonical CSV, so it may evolve without freezing. The frozen reader
// verifies one package in isolation; this layer adds what one package cannot prove:
// that the chain head it declares is a record we hold, that a later page of a run
// continues the page stored before it, and that every link into another run points
// at a record we hold.
//
// Positions are global to a gateway spool and runs interleave, so a record's
// predecessor may belong to another run. A link is verified only when a stored
// record with exactly that previous_sha256 digest sits at the preceding position.
// A package carries no spool identity, so a stored record of another run at the
// same position with another digest may come from a second gateway (or from
// tampering): it is counted as a collision, never silently accepted, when it can
// belong to the same journal: the same run or profile, or chained by
// previous_sha256 (through stored records) to a record of this package. Two
// independent spools (two sites of one company, each starting at position 1)
// share positions but no record, run or profile, and never collide. Unverified
// links and collisions need an explicit acknowledgement to import, and the status
// is recomputed as more records are stored. Packages are not signed: these checks
// detect truncation, mis-ordering and journal mix-ups, not forgery.
const { digest } = require("./gateway-evidence-v1.cjs");

const VERSION = "gateway-chain-v3";
// Every value assess() can report; the UI translates each (see test/i18n.test.cjs).
const HEADS = ["verified", "pending", "unverified", "conflict"];
const LINKS = ["genesis", "verified", "unverified", "conflict", "none"];
const BLOCKERS = ["gateway.unverifiedHead", "gateway.missingPreviousPage", "gateway.chainConflict"];

/** Compact, immutable view of a stored package: all the policy ever needs. */
function summarize(p) {
  return {
    run_id: p.run_id, profile_sha256: p.profile_sha256, chain_snapshot: { ...p.chain_snapshot },
    records: p.entries.map(e => ({ position: e.position, sequence: e.sequence, sha256: digest(e), previous_sha256: e.previous_sha256 })),
  };
}

/** digest -> position, position -> digests, and digest -> journal facts over stored summaries. */
function recordIndex(summaries) {
  const bySha = new Map(), byPosition = new Map(), journal = new Map();
  for (const s of summaries) for (const r of s.records) {
    bySha.set(r.sha256, r.position);
    if (!byPosition.has(r.position)) byPosition.set(r.position, new Set());
    byPosition.get(r.position).add(r.sha256);
    journal.set(r.sha256, { run_id: s.run_id, profile_sha256: s.profile_sha256, previous_sha256: r.previous_sha256 });
  }
  return { bySha, byPosition, journal };
}
/**
 * Whether a stored record may belong to the journal of package `p`: same run or profile, or connected to
 * one of its records through previous_sha256 links (stored records and the package's own). A record whose
 * journal facts are unknown is treated as related (never a silent pass).
 */
function relatedTo(p, self, journal = new Map()) {
  const parent = new Map();
  const root = x => { let r = x; while (parent.has(r)) r = parent.get(r); while (parent.has(x)) { const n = parent.get(x); parent.set(x, r); x = n; } return r; };
  // Position 1 has no predecessor (null): genesis never joins two spools.
  const join = (a, b) => { if (typeof b !== "string") return; const ra = root(a), rb = root(b); if (ra !== rb) parent.set(ra, rb); };
  for (const [sha, facts] of journal) join(sha, facts.previous_sha256);
  p.entries.forEach((e, i) => join(self.records[i].sha256, e.previous_sha256));
  const mine = new Set(self.records.map(r => root(r.sha256)));
  return sha => {
    const facts = journal.get(sha);
    return !facts || facts.run_id === p.run_id || facts.profile_sha256 === p.profile_sha256 || mine.has(root(sha));
  };
}

/** Same-run records from stored summaries, keyed by position and sequence. */
function runIndex(p, history) {
  const byPosition = new Map(), bySequence = new Map(), anchors = [];
  for (const prior of history) {
    if (prior.run_id !== p.run_id || prior.profile_sha256 !== p.profile_sha256) continue;
    anchors.push(prior.chain_snapshot);
    for (const r of prior.records) { byPosition.set(r.position, r); bySequence.set(r.sequence, r); }
  }
  return { byPosition, bySequence, anchors };
}

/**
 * Assesses chain coverage of a parsed package. `history` holds summaries stored for
 * the same site (run continuity); `index` (recordIndex) covers the stored records
 * that may witness links and heads (the same organization). Neither may include
 * the package itself.
 */
function assess(p, history, index = recordIndex(history)) {
  const blockers = [], run = runIndex(p, history), { bySha, byPosition, journal } = index;
  const block = code => { if (!blockers.includes(code)) blockers.push(code); };
  const self = summarize(p), entries = p.entries, first = entries[0], anchor = p.chain_snapshot;
  const links = { verified: 0, unverified: 0 };
  if (!first) return { version: VERSION, head: "unverified", link: "none", previous_page: "none", links, gaps: 0, collisions: 0, blockers };
  const related = relatedTo(p, self, journal);
  const foreign = (position, sha) => [...(byPosition.get(position) || [])].some(other => other !== sha && related(other));

  // Links whose predecessor is not in this package: the first entry, and each entry
  // after a position gap. Adjacent pairs were verified by the frozen reader.
  const witnessed = e => e.position === 1 || bySha.get(e.previous_sha256) === e.position - 1;
  let gaps = 0, collisions = 0;
  entries.forEach((e, i) => {
    if (i && entries[i - 1].position === e.position - 1) return;
    if (i) gaps++;
    if (witnessed(e)) links.verified++; else links.unverified++;
    // A different stored record right before this one: two journals, or tampering.
    if (!witnessed(e) && [...(byPosition.get(e.position - 1) || [])].some(related)) collisions++;
  });
  // Another stored record already occupies a position this package claims.
  self.records.forEach(r => { if (foreign(r.position, r.sha256)) collisions++; });
  let link = first.position === 1 ? "genesis" : witnessed(first) ? "verified" : "unverified";

  // A later page of a run needs the stored page before it; adjacent records must chain.
  let previousPage = "not_needed";
  if (p.after !== -1) {
    const previous = run.bySequence.get(p.after);
    if (!previous) { previousPage = "missing"; link = "unverified"; block("gateway.missingPreviousPage"); }
    else {
      previousPage = "present";
      if (previous.position >= first.position || previous.position === first.position - 1 && previous.sha256 !== first.previous_sha256) {
        link = "conflict"; block("gateway.chainConflict");
      }
    }
  }
  // A record already stored for this run at a position this package covers must match.
  for (const r of self.records) {
    const stored = run.byPosition.get(r.position);
    if (stored && stored.sha256 !== r.sha256) block("gateway.chainConflict");
  }

  // The declared head must be a record we hold (in this package or stored by any
  // run: the spool head is global), unless a later page of this run will carry it.
  let head;
  const sameRunHead = run.byPosition.get(anchor.result_count);
  if (entries.some(e => e.position === anchor.result_count)) head = "verified"; // digest checked by the frozen reader
  else if (bySha.get(anchor.chain_head_sha256) === anchor.result_count) head = "verified";
  else if (sameRunHead) { head = "conflict"; block("gateway.chainConflict"); }
  else if (p.next_after !== null) head = "pending";
  else { head = "unverified"; block("gateway.unverifiedHead"); }

  // Heads declared by earlier pages of this run that this package now covers.
  for (const prior of run.anchors) {
    const r = self.records.find(x => x.position === prior.result_count);
    if (r && r.sha256 !== prior.chain_head_sha256) block("gateway.chainConflict");
  }
  return { version: VERSION, head, link, previous_page: previousPage, links, gaps, collisions, blockers };
}

/** True when importing needs the operator's explicit acknowledgement. */
const needsAcknowledgement = chain => Boolean(chain && (chain.links.unverified || chain.collisions));

module.exports = { VERSION, HEADS, LINKS, BLOCKERS, summarize, recordIndex, assess, needsAcknowledgement };
