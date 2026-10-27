"use strict";
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const { canonicalJson, sha256Hex } = require('./rules/canonical.cjs');
const { userFacing } = require('./security.cjs');
const handoff = require('./gateway-handoff.cjs');
const gatewayVerify = bytes => require('./gateway-evidence-v1.cjs').readSource(bytes);
const GENESIS = '0'.repeat(64);
const LIMITS = Object.freeze({ events: 1000, folders: 16, active: 100, jobs: 10000, bytes: 256 * 1024 * 1024, fileBytes: 2097152 });
const now = () => new Date().toISOString();
const actor = () => os.userInfo().username;
const digest = (value, domain = 'hub-event-v1') => sha256Hex(canonicalJson({ domain, ...value }));
const one = (db, sql, args = []) => db.all(sql, args)[0] || null;
const latest = (table, key) => `(SELECT state FROM ${table} e WHERE e.${key}=x.id ORDER BY sequence DESC LIMIT 1)`;
const folderState = latest('hub_folder_events', 'folder_id');
const jobState = latest('hub_job_events', 'job_id');

class HubStore {
  constructor(store) { this.store = store; this.db = store.db; }
  facility(id) { return this.store._facilityForIntake(id); }
  _events(kind, id) { return this.db.all(`SELECT * FROM hub_${kind}_events WHERE ${kind}_id=? ORDER BY sequence`, [id]); }
  _verifyEvents(kind, id) {
    const events = this._events(kind, id); let previous = GENESIS;
    for (const [i, { hash, ...body }] of events.entries()) {
      if (body.sequence !== i + 1 || body.previous_hash !== previous || body[kind + '_id'] !== id || digest(body) !== hash) throw Error('hub.integrityMismatch');
      previous = hash;
    }
    if (!events.length) throw Error('hub.integrityMismatch');
    return events.at(-1);
  }
  _append(kind, id, state, reason, importId = null) {
    const prior = this._events(kind, id).at(-1);
    if (prior) this._verifyEvents(kind, id);
    // One terminal escape for pre-existing exhausted jobs; never resume or rewrite them.
    const terminalEscape = kind === 'job' && prior?.sequence === LIMITS.events &&
      (state === 'cancelled' && ['pending','needs_review','failed'].includes(prior.state) || state === 'failed' && prior.state === 'processing');
    if (prior?.sequence >= LIMITS.events && !terminalEscape) throw Error('hub.capacity');
    const body = { id: randomUUID(), [kind + '_id']: id, sequence: (prior?.sequence || 0) + 1, state, reason,
      ...(kind === 'job' ? { import_id: importId } : {}), created_at: now(), actor: actor(), previous_hash: prior?.hash || GENESIS };
    const row = { ...body, hash: digest(body) }, keys = Object.keys(row);
    this.db.run(`INSERT INTO hub_${kind}_events(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, keys.map(k => row[k]));
    return row;
  }
  folder(id, facilityId = null) {
    const row = one(this.db, 'SELECT * FROM hub_folders WHERE id=?', [id]);
    if (!row || facilityId && row.facility_id !== facilityId) throw Error('hub.notFound');
    const { config_hash, ...body } = row;
    if (digest(body, 'hub-folder-v1') !== config_hash) throw Error('hub.integrityMismatch');
    return { ...row, protocol: handoff.protocol(this,row), state: this._verifyEvents('folder', id).state };
  }
  folders(facilityId = null) {
    if (facilityId) this.facility(facilityId);
    return this.db.all('SELECT id FROM hub_folders x WHERE ' + folderState + "<>'removed'" + (facilityId ? ' AND facility_id=?' : '') + ' ORDER BY created_at,id', facilityId ? [facilityId] : []).map(r => this.folder(r.id));
  }
  async addFolder(facilityId, approved, protocol = "tabular") {
    if(!["tabular",handoff.PROTOCOL].includes(protocol))throw Error("hub.invalidRequest");
    this.facility(facilityId);
    return this.store._mutate(() => {
      const folders = this.folders();
      if (folders.length >= LIMITS.folders) throw Error('hub.capacity');
      if (folders.some(f => f.path.toLowerCase() === approved.path.toLowerCase() || f.device === approved.device && f.inode === approved.inode)) throw Error('hub.folderExists');
      const body = { id: randomUUID(), facility_id: facilityId, path: approved.path, device: approved.device, inode: approved.inode, created_at: now(), actor: actor() };
      const row = { ...body, config_hash: digest(body, 'hub-folder-v1') }, keys = Object.keys(row);
      this.db.run(`INSERT INTO hub_folders(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, keys.map(k => row[k]));
      this._append('folder', row.id, 'active', 'approved_local_folder');
      if(protocol===handoff.PROTOCOL)handoff.approve(this,row);
      return this.folder(row.id);
    });
  }
  async setFolder(facilityId, id, state) {
    if (!['active', 'paused', 'removed'].includes(state)) throw Error('hub.invalidRequest');
    return this.store._mutate(() => {
      const folder = this.folder(id, facilityId);
      if (folder.state === 'removed') throw Error('hub.notFound');
      if (state !== folder.state) this._append('folder', id, state, 'operator_' + state);
      if (state === 'removed') for (const job of this.db.all("SELECT id FROM hub_jobs x WHERE folder_id=? AND " + jobState + " IN ('pending','needs_review','failed')", [id])) this._append('job', job.id, 'cancelled', 'folder_removed');
      return this.folder(id);
    });
  }
  seen(folderId, filename, fingerprint) {
    return Boolean(one(this.db, 'SELECT id FROM hub_jobs WHERE folder_id=? AND filename=? AND fingerprint=?', [folderId, filename, fingerprint]));
  }
  capacity() {
    const used = one(this.db, 'SELECT count(*) AS jobs,coalesce(sum(length(source_bytes)),0) AS bytes FROM hub_jobs');
    used.active = one(this.db, "SELECT count(*) AS n FROM hub_jobs x WHERE " + jobState + " IN ('pending','processing','needs_review')").n;
    return { ...used, limits: LIMITS };
  }
  async enqueue(folderId, filename, bytes, fingerprint) {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > LIMITS.fileBytes || typeof filename !== 'string' || filename.length > 240 || /[\\/:\x00-\x1f]/.test(filename) || !/\.(csv|xlsx|json)$/i.test(filename)) throw Error('hub.invalidRequest');
    const sha = sha256Hex(bytes);
    return this.store._mutate(() => {
      const folder = this.folder(folderId);
      if (folder.state !== 'active') return null;
      const isGateway=folder.protocol===handoff.PROTOCOL;
      if(isGateway?!/\.json$/i.test(filename):!/\.(csv|xlsx)$/i.test(filename))throw Error('hub.invalidRequest');
      if(isGateway)gatewayVerify(bytes);
      const prior = one(this.db, 'SELECT id FROM hub_jobs WHERE folder_id=? AND filename=? AND sha256=?', [folderId, filename, sha]);
      if (prior) return { id: prior.id, known: true };
      const used = this.capacity();
      if (used.jobs >= LIMITS.jobs || used.active >= LIMITS.active || used.bytes + bytes.length > LIMITS.bytes) throw Error('hub.capacity');
      const changed = one(this.db, 'SELECT id FROM hub_jobs WHERE folder_id=? AND filename=? LIMIT 1', [folderId, filename]);
      const body = { id: randomUUID(), folder_id: folderId, facility_id: folder.facility_id, filename, fingerprint, sha256: sha,
        source_bytes: bytes, kind: changed ? 'changed_source' : 'new_source', created_at: now(), actor: actor() };
      const row = { ...body, input_hash: digest(Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'source_bytes')), 'hub-job-v1') }, keys = Object.keys(row);
      this.db.run(`INSERT INTO hub_jobs(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, keys.map(k => row[k]));
      this._append('job', row.id, changed || isGateway ? 'needs_review' : 'pending', changed ? 'hub.changedSource' : isGateway ? 'hub.gatewayReview' : 'captured');
      return { id: row.id, known: false };
    });
  }
  job(id, facilityId = null, source = false) {
    const row = one(this.db, 'SELECT ' + (source ? '*' : 'id,folder_id,facility_id,filename,fingerprint,sha256,kind,created_at,actor,input_hash') + ' FROM hub_jobs WHERE id=?', [id]);
    if (!row || facilityId && row.facility_id !== facilityId) throw Error('hub.notFound');
    const { source_bytes, input_hash, ...body } = row;
    if (digest(body, 'hub-job-v1') !== input_hash || this.folder(row.folder_id).facility_id !== row.facility_id) throw Error('hub.integrityMismatch');
    const event = this._verifyEvents('job', id);
    if (source) { row.source_bytes = Buffer.from(row.source_bytes); if (sha256Hex(row.source_bytes) !== row.sha256) throw Error('hub.integrityMismatch'); }
    const result={ ...row, protocol:this.folder(row.folder_id).protocol, state: event.state, reason: event.reason, import_id: event.import_id };
    if(result.protocol===handoff.PROTOCOL&&result.state==='completed')result.gateway_receipt=handoff.verifyReceipt(this,result);
    return result;
  }
  list(facilityId, page = 0) {
    this.facility(facilityId);
    if (!Number.isInteger(page) || page < 0 || page > 10000) throw Error('hub.invalidRequest');
    const count = one(this.db, 'SELECT count(*) AS n FROM hub_jobs WHERE facility_id=?', [facilityId]).n;
    const safePage = Math.min(page, Math.max(0, Math.ceil(count / 25) - 1));
    return { jobs: this.db.all('SELECT id FROM hub_jobs WHERE facility_id=? ORDER BY created_at DESC,id DESC LIMIT 25 OFFSET ?', [facilityId, safePage * 25]).map(row => this.job(row.id)), count, page: safePage,
      counts: this.db.all('SELECT ' + jobState + ' AS state,count(*) AS n FROM hub_jobs x WHERE facility_id=? GROUP BY state', [facilityId]), capacity: this.capacity() };
  }
  history(facilityId, id) { this.job(id, facilityId); return this._events('job', id); }
  async transition(facilityId, id, state) {
    return this.store._mutate(() => {
      const job = this.job(id, facilityId);
      const allowed = state === 'pending' ? job.state === 'failed' : state === 'cancelled' && ['pending', 'needs_review', 'failed'].includes(job.state);
      if (!allowed) throw Error('hub.busy');
      if (state === 'pending' && this.folder(job.folder_id).state !== 'active') throw Error('hub.folderPaused');
      if (state === 'pending' && this.capacity().active >= LIMITS.active) throw Error('hub.capacity');
      this._append('job', id, state, state === 'pending' ? 'manual_retry' : 'operator_cancelled');
      return this.job(id);
    });
  }
  next() {
    return one(this.db, "SELECT x.id FROM hub_jobs x JOIN hub_folders f ON f.id=x.folder_id WHERE " + jobState + "='pending' AND (SELECT state FROM hub_folder_events WHERE folder_id=f.id ORDER BY sequence DESC LIMIT 1)='active' ORDER BY x.created_at,x.id LIMIT 1")?.id || null;
  }
  async recover() {
    if (!one(this.db, "SELECT id FROM hub_jobs x WHERE " + jobState + "='processing' LIMIT 1")) return;
    return this.store._mutate(() => {
      for (const row of this.db.all("SELECT id FROM hub_jobs x WHERE " + jobState + "='processing'")) {
        const exhausted=this._verifyEvents('job',row.id).sequence>=LIMITS.events;
        this._append('job', row.id, exhausted?'failed':'pending', exhausted?'hub.capacity':'recovered_after_restart');
      }
    });
  }
  reserveProcessing(id) {
    // Processing, crash recovery and operator cancellation must all remain appendable.
    if(this._verifyEvents('job',id).sequence+3>LIMITS.events)throw Error('hub.capacity');
  }
  assertProcessing(id, facilityId, sha) {
    const job = this.job(id, facilityId);
    if (job.sha256 !== sha || job.state !== 'processing') throw Error('hub.integrityMismatch');
  }
  complete(id, importId, reason) { this._append('job', id, 'completed', reason, importId); }
  async process(id, mapping = null, confirmed = false, profileRevisionId = null) {
    let job = this.job(id, null, true);
    if (confirmed ? job.state !== 'needs_review' : job.state !== 'pending') throw Error('hub.busy');
    if (this.folder(job.folder_id).state !== 'active') throw Error('hub.folderPaused');
    await this.store._mutate(() => {
      job = this.job(id, null, true);
      if (confirmed ? job.state !== 'needs_review' : job.state !== 'pending') throw Error('hub.busy');
      this.reserveProcessing(id);
      this._append('job', id, 'processing', confirmed ? 'operator_confirmed_mapping' : 'automatic_intake');
    });
    try {
      if(job.protocol===handoff.PROTOCOL){await this.store._mutate(()=>this._append('job',id,'needs_review','hub.gatewayReview'));return {id,state:'needs_review'};}
      const duplicate = one(this.db, 'SELECT id FROM imports WHERE facility_id=? AND sha256=?', [job.facility_id, job.sha256]);
      if (duplicate) return await this.store._mutate(() => {
        const report = this.store.getImport(duplicate.id);
        if (report.integrity.status !== 'verified') throw Error('hub.integrityMismatch');
        this.complete(id, duplicate.id, 'hub.exactDuplicate'); return { id, import_id: duplicate.id };
      });
      if (!confirmed) {
        // A changed source waits for the operator again after a retry or a restart; never import it on the automatic mapping.
        if (job.kind === 'changed_source') {
          await this.store._mutate(() => this._append('job', id, 'needs_review', 'hub.changedSource'));
          return { id, state: 'needs_review' };
        }
        const preview = this.store.previewIntake(job.facility_id, job.filename, job.source_bytes);
        if (preview.needsReview || preview.preview.error) {
          await this.store._mutate(() => this._append('job', id, 'needs_review', preview.preview.error || 'hub.mappingReview'));
          return { id, state: 'needs_review' };
        }
        mapping = preview.mapping;
        profileRevisionId = preview.profile_recognition.revision_id;
      }
      const report = await this.store.importMapped(job.facility_id, job.filename, job.source_bytes, mapping, { queueJobId: id, holdOverlaps: !confirmed, profileRevisionId, profileMode: confirmed ? "confirmed" : "automatic" });
      return { id, import_id: report.id };
    } catch (error) {
      const message = String(error?.message || error), reason = userFacing(message) ? message.slice(0, 500) : 'hub.processingFailed';
      await this.store._mutate(() => {
        if (this.job(id).state === 'processing') this._append('job', id, message === 'hub.overlapReview' ? 'needs_review' : 'failed', reason);
      });
      return { id, state: this.job(id).state };
    }
  }
  async interrupted(id) {
    return this.store._mutate(() => { if (this.job(id).state === 'processing') this._append('job', id, 'failed', 'hub.processingFailed'); });
  }
  gatewayCapture(folderId,filename,bytes,fingerprint){return this.enqueue(folderId,filename,bytes,fingerprint);}
  gatewayPreview(facility,id){return handoff.preview(this,facility,id);}
  commitGateway(...args){return handoff.commit(this,...args);}
  commit(id, mapping, profileRevisionId = null) { return this.process(id, mapping, true, profileRevisionId); }
}
module.exports = { HubStore, LIMITS, digest, GENESIS };
