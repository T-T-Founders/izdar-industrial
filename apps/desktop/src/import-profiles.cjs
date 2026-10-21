"use strict";
const { randomUUID } = require('node:crypto'), os = require('node:os');
const intake = require('./intake-v4.cjs');
const { assertSupportedCells } = require('./xlsx-cell-types.cjs');
const { canonicalJson, sha256Hex } = require('./rules/canonical.cjs');
const LIMITS = Object.freeze({ profiles: 64, revisions: 64, jsonBytes: 16384 });
const GENESIS = '0'.repeat(64), stamp = () => new Date().toISOString(), actor = () => os.userInfo().username;
const seal = (value, domain) => sha256Hex(canonicalJson({ domain, ...value }));
const plain = v => v && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
function form(input) {
  if (!plain(input) || Object.keys(input).some(k => !['name','reason','filename_prefix','enabled','mapping'].includes(k)) || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100 || /[\x00-\x1f]/.test(input.name) || typeof input.reason !== 'string' || input.reason.trim().length < 3 || input.reason.length > 500 || typeof input.filename_prefix !== 'string' || input.filename_prefix.length > 128 || /[\\/:\x00-\x1f*?]/.test(input.filename_prefix) || typeof input.enabled !== 'boolean' || !plain(input.mapping) || Buffer.byteLength(JSON.stringify(input.mapping)) > LIMITS.jsonBytes) throw Error('profile.invalidRequest');
  if (input.mapping.v !== intake.VERSION || !Array.isArray(input.mapping.headers) || ['source_names', 'skipped_rows'].some(k => Object.hasOwn(input.mapping, k))) throw Error('profile.invalidRequest');
  return { ...input, name: input.name.trim(), reason: input.reason.trim() };
}
function signature(source, mapping) {
  intake.validateMapping(mapping, source);
  const sheet = source.sheets[mapping.sheet];
  const value = { version: 'format-v1', kind: source.kind, delimiter: sheet.delimiter || null, sheet: mapping.sheet, header_row: mapping.header_row,
    headers: sheet.rows[mapping.header_row].map(v => String(v).trim()),
    merges: sheet.merges || [],
    header_band: sheet.rows.slice(mapping.header_row, Math.max(mapping.header_row, ...(sheet.merges || []).filter(m => m[0] <= mapping.header_row).map(m => m[2])) + 1),
    sheets: source.sheets.map(s => ({ name: s.name, hidden: Boolean(s.hidden), unusable: s.unusable || null })),
    hidden_columns: [...(sheet.hiddenColumns || [])].sort((a,b) => a-b) };
  const json = canonicalJson(value);
  if (Buffer.byteLength(json) > LIMITS.jsonBytes) throw Error('profile.invalidRequest');
  return json;
}
class ImportProfiles {
  constructor(store) { this.store = store; this.db = store.db; }
  root(id, facility) {
    const row = this.db.all('SELECT * FROM import_profiles WHERE id=?', [id])[0];
    if (!row || row.facility_id !== facility) throw Error('profile.notFound');
    const { hash, ...body } = row; if (seal(body, 'import-profile-v1') !== hash) throw Error('profile.integrity');
    return row;
  }
  history(facility, id) {
    this.root(id, facility);
    const rows = this.db.all('SELECT * FROM import_profile_revisions WHERE profile_id=? ORDER BY sequence', [id]); let prior = GENESIS;
    if (!rows.length || rows.length > LIMITS.revisions) throw Error('profile.integrity');
    for (const [index, row] of rows.entries()) {
      const { hash, ...body } = row;
      if (body.sequence !== index + 1 || body.previous_hash !== prior || seal(body, 'import-profile-revision-v1') !== hash || this.store.hub.job(body.basis_job_id, facility).sha256 !== JSON.parse(body.validation_json).source_sha256) throw Error('profile.integrity');
      prior = hash;
    }
    return rows;
  }
  get(facility, id) { return this.history(facility, id).at(-1); }
  revision(facility, id) {
    const row = this.db.all('SELECT profile_id FROM import_profile_revisions WHERE id=?', [id])[0];
    if (!row) throw Error('profile.notFound');
    const revision = this.history(facility, row.profile_id).find(r => r.id === id);
    if (!revision) throw Error('profile.notFound'); return revision;
  }
  list(facility) {
    this.store._facilityForIntake(facility);
    return this.db.all('SELECT id FROM import_profiles WHERE facility_id=? ORDER BY created_at,id', [facility]).map(r => this.get(facility, r.id));
  }
  source(facility, jobId) {
    const job = this.store.hub.job(jobId, facility, true);
    if (job.import_id && this.store.verifyImport(job.import_id).status !== "verified") throw Error("profile.integrity");
    assertSupportedCells(job.source_bytes, job.filename);
    return { job, source: intake.readSource(job.source_bytes, job.filename) };
  }
  preview(facility, jobId, profileId) {
    const { job, source } = this.source(facility, jobId);
    const review = this.store.previewIntake(facility, job.filename, job.source_bytes, null, { skipProfiles: true });
    if (profileId) {
      const profile = this.get(facility, profileId), mapping = JSON.parse(profile.mapping_json);
      let same = false;
      try { same = signature(source, mapping) === profile.signature_json; } catch { /* Changed headers need fresh explicit mapping. */ }
      if (same) { review.mapping = mapping; review.preview = this.store.previewMapping(facility, job.filename, job.source_bytes, mapping); }
    }
    return review;
  }
  validate(facility, jobId, input) {
    input = form(input);
    const { job, source } = this.source(facility, jobId);
    const preview = this.store.previewMapping(facility, job.filename, job.source_bytes, input.mapping);
    if (preview.error) throw Error(preview.error);
    const canonical = intake.convert(source, input.mapping, this.store._facilityForIntake(facility).code);
    const signatureJson = signature(source, input.mapping);
    if (!job.filename.startsWith(input.filename_prefix)) throw Error('profile.prefixMismatch');
    return { input, signatureJson, validation: { version: 'profile-validation-v1', converter: intake.VERSION, source_kind: source.kind, source_sha256: job.sha256, facility_values: intake.facilityValues(source, input.mapping),
      canonical_sha256: sha256Hex(canonical), rows: intake.inspect(source, input.mapping, this.store._facilityForIntake(facility).code).rows.length, format_sha256: sha256Hex(signatureJson) } };
  }
  async save(facility, jobId, profileId, expected, input) {
    const checked = this.validate(facility, jobId, input);
    return this.store._mutate(() => {
      const prior = profileId ? this.get(facility, profileId) : null;
      if ((prior?.id || null) !== expected) throw Error('profile.stale');
      if (prior?.sequence >= LIMITS.revisions || !prior && this.db.all('SELECT count(*) AS n FROM import_profiles')[0].n >= LIMITS.profiles) throw Error('profile.capacity');
      const nameKey = checked.input.name.normalize('NFKC').toLowerCase();
      if (this.list(facility).some(r => r.profile_id !== profileId && r.name_key === nameKey)) throw Error('profile.nameExists');
      const id = profileId || randomUUID();
      if (!prior) this.insert('import_profiles', { id, facility_id: facility, created_at: stamp(), actor: actor() }, 'import-profile-v1');
      this.insert('import_profile_revisions', { id: randomUUID(), profile_id: id, sequence: (prior?.sequence || 0) + 1, basis_job_id: jobId,
        name: checked.input.name, name_key: nameKey, filename_prefix: checked.input.filename_prefix, enabled: Number(checked.input.enabled),
        mapping_json: canonicalJson(checked.input.mapping), signature_json: checked.signatureJson, validation_json: canonicalJson(checked.validation),
        reason: checked.input.reason, created_at: stamp(), actor: actor(), previous_hash: prior?.hash || GENESIS }, 'import-profile-revision-v1');
      return this.get(facility, id);
    });
  }
  insert(table, body, domain) {
    const row = { ...body, hash: seal(body, domain) }, keys = Object.keys(row);
    this.db.run(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, keys.map(k => row[k]));
  }
  recognize(facility, filename, source, sheet = null, selected = null) {
    const profiles = this.list(facility);
    const matches = profiles.filter(r => r.enabled && filename.startsWith(r.filename_prefix) && (sheet === null || JSON.parse(r.mapping_json).sheet === sheet)).filter(r => {
      try { return signature(source, JSON.parse(r.mapping_json)) === r.signature_json; } catch { return false; }
    });
    if (selected) {
      const chosen = this.revision(facility, selected);
      if (this.get(facility, chosen.profile_id).id !== selected) throw Error('profile.stale');
      if (!matches.some(r => r.id === selected)) throw Error('profile.changed');
      return { state: 'matched', selected: chosen, candidates: matches };
    }
    return { state: !profiles.length ? 'none' : matches.length === 1 ? 'matched' : matches.length > 1 ? 'ambiguous' : 'changed', selected: matches.length === 1 ? matches[0] : null, candidates: matches };
  }
  layout(revision, source) {
    const mapping = JSON.parse(revision.mapping_json);
    return { ...mapping, facility_values: JSON.parse(revision.validation_json).facility_values, source_kind: source.kind, sheet_name: source.sheets[mapping.sheet].name };
  }
  bind(importId, revisionId, facility, sourceSha, mapping, mode) {
    const revision = this.revision(facility, revisionId);
    if (this.get(facility, revision.profile_id).id !== revisionId || !revision.enabled) throw Error('profile.stale');
    this.insert('import_profile_uses', { import_id: importId, revision_id: revisionId, facility_id: facility, source_sha256: sourceSha,
      mapping_sha256: sha256Hex(canonicalJson(mapping)), recognition_version: 'format-v1', mode, created_at: stamp(), actor: actor() }, 'import-profile-use-v1');
  }
  decorateJobs(facility, ids) {
    if (!Array.isArray(ids) || ids.length > 25) throw Error('profile.invalidRequest');
    return ids.map(id => {
      const job = this.store.hub.job(id, facility);
      let gateway_summary=null;
      if(job.protocol==='gateway-evidence-v1'){
        const gateway=require('./gateway-evidence-v1.cjs');
        const inspected=gateway.inspect(gateway.readSource(this.store.hub.job(id,facility,true).source_bytes),this.store._facilityForIntake(facility).code);
        gateway_summary={synthetic:inspected.synthetic,run_id:inspected.run_id,sample_count:inspected.sample_count,blockers:inspected.blockers};
      }
      return { ...job, gateway_summary, profile_use: job.import_id ? this.use(facility, job.import_id) : null };
    });
  }
  use(facility, importId) {
    const row = this.db.all('SELECT * FROM import_profile_uses WHERE import_id=?', [importId])[0];
    if (!row) return null;
    if (row.facility_id !== facility) throw Error('profile.notFound');
    const { hash, ...body } = row, revision = this.revision(facility, row.revision_id);
    const imported = this.db.all('SELECT sha256,intake_mapping_json FROM imports WHERE id=? AND facility_id=?', [importId, facility])[0];
    if (!imported || seal(body, 'import-profile-use-v1') !== hash || imported.sha256 !== row.source_sha256 || sha256Hex(canonicalJson(JSON.parse(imported.intake_mapping_json))) !== row.mapping_sha256) throw Error('profile.integrity');
    return { ...row, name: revision.name, sequence: revision.sequence };
  }
}
module.exports = { ImportProfiles, LIMITS, signature, form };
