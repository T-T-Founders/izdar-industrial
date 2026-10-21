"use strict";
// Non-recursive, opt-in polling while Desktop runs. One bounded snapshot and one import worker request at a time.
const fs = require('node:fs/promises');
const paths = require('./hub-paths.cjs');
class IntakeHub {
  constructor(store, worker, { files = fs, clock = Date.now, stableMs = 5000, intervalMs = 2000, isProtected = () => false } = {}) {
    this.store = store; this.worker = worker; this.files = files; this.clock = clock; this.stableMs = stableMs; this.intervalMs = intervalMs;
    this.options = { files, isProtected }; this.rounds = new Map(); this.nextRound = 0; this.cursors = new Map(); this.observed = new Map(); this.errors = new Map(); this.active = null; this.timer = null; this.pending = null; this.stopped = false;
  }
  async start() {
    if (this.timer || this.stopped) return;
    await this.store.hub.recover();
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, this.intervalMs);
    this.timer.unref?.();
  }
  async stop() {
    this.stopped = true; clearInterval(this.timer); this.timer = null;
    await this.pending;
    for (const cursor of this.cursors.values()) await cursor.close().catch(() => {});
    this.cursors.clear(); this.observed.clear(); this.rounds.clear();
  }
  async addFolder(facilityId, selected, protocol = "tabular") {
    return this.store.hub.addFolder(facilityId, await paths.approveDirectory(selected, this.options), protocol);
  }
  async setFolder(facilityId, id, status) {
    const folder = this.store.hub.folder(id, facilityId);
    if (status === 'active') await paths.verifyDirectory(folder, this.options);
    if (status === 'removed' && this.active && this.store.hub.job(this.active).folder_id === id) throw Error('hub.busy');
    return this.store.hub.setFolder(facilityId, id, status);
  }
  async status(facilityId, page = 0) {
    const result = this.store.hub.list(facilityId, page);
    result.jobs = await this.worker.run('profiles.decorateJobs',[facilityId,result.jobs.map(job => job.id)]);
    return { ...result, folders: this.store.hub.folders(facilityId).map(f => ({ ...f, error: this.errors.get(f.id) || null })), running: Boolean(this.timer), error: this.globalError || null };
  }
  tick() {
    if (this.stopped) return Promise.resolve();
    if (this.pending) return this.pending;
    const run = async () => {
      try {
        const folders = this.store.hub.folders(), activeIds = new Set(folders.filter(f => f.state === 'active').map(f => f.id));
        for (const [id, cursor] of this.cursors) if (!activeIds.has(id)) { await cursor.close().catch(() => {}); this.cursors.delete(id); this.observed.delete(id); this.rounds.delete(id); this.errors.delete(id); }
        for (const id of this.observed.keys()) if (!activeIds.has(id)) { this.observed.delete(id); this.rounds.delete(id); this.errors.delete(id); }
        for (const folder of folders.filter(f => f.state === 'active')) {
          try { await this.scan(folder); }
          catch (error) { this.errors.set(folder.id, /^(hub|gateway)\./.test(error.message) ? error.message : 'hub.folderUnavailable'); await this.cursors.get(folder.id)?.close().catch(() => {}); this.cursors.delete(folder.id); }
        }
        for (let i = 0; i < 4 && !this.stopped; i++) {
          const id = this.store.hub.next();
          if (!id) break;
          this.active = id;
          try { await this.worker.run('hub.process', [id]); }
          catch (error) { await this.store.hub.interrupted(id); this.errors.set(this.store.hub.job(id).folder_id, error.message==='hub.capacity'?'hub.capacity':'hub.processingFailed'); break; }
          finally { this.active = null; }
        }
      } catch { this.globalError = 'hub.integrityMismatch'; }
    };
    this.pending = run().finally(() => { this.pending = null; });
    return this.pending;
  }
  async scan(folder) {
    await paths.verifyDirectory(folder, this.options);
    let cursor = this.cursors.get(folder.id);
    if (!cursor) { cursor = await this.files.opendir(folder.path); this.cursors.set(folder.id, cursor); this.rounds.set(folder.id, ++this.nextRound); this.errors.delete(folder.id); }
    let candidates = this.observed.get(folder.id);
    if (!candidates) this.observed.set(folder.id, candidates = new Map());
    for (let i = 0; i < 64 && !this.stopped; i++) {
      const entry = await cursor.read();
      if (!entry) {
        await cursor.close(); this.cursors.delete(folder.id);
        // Only ephemeral discovery candidates are removed. Durable jobs/evidence stay intact.
        for(const [name,value] of candidates)if(value.round!==this.rounds.get(folder.id))candidates.delete(name);
        break;
      }
      if (!(folder.protocol==='gateway-evidence-v1'?/\.json$/i:/\.(csv|xlsx)$/i).test(entry.name)) continue;
      try {
        const checked = await paths.inspectFile(folder, entry.name, this.options);
        if (this.store.hub.seen(folder.id, entry.name, checked.fingerprint)) { candidates.delete(entry.name); continue; }
        const seen = candidates.get(entry.name), clock = this.clock();
        if(seen)seen.round=this.rounds.get(folder.id);
        if (!seen || seen.fingerprint !== checked.fingerprint) {
          // Keep unsettled candidates through a full directory traversal. Evicting them
          // on every new entry would starve directories with more than 512 files.
          if (candidates.size >= 512) {
            const done = [...candidates].find(([, value]) => value.done);
            if (done) candidates.delete(done[0]); else continue;
          }
          candidates.set(entry.name, { fingerprint: checked.fingerprint, since: clock, round:this.rounds.get(folder.id) }); continue;
        }
        if (seen.done) { if(seen.error)this.errors.set(folder.id,seen.error); continue; }
        if (clock - seen.since < this.stableMs || clock - Number(checked.stat.mtimeMs) < this.stableMs) continue;
        // Do not repeatedly read large originals when capture cannot accept them.
        // enqueue rechecks under the write lock, since an operator may retry meanwhile.
        const used = this.store.hub.capacity();
        if (used.jobs >= used.limits.jobs || used.active >= used.limits.active || used.bytes + Number(checked.stat.size) > used.limits.bytes) {
          this.errors.set(folder.id, 'hub.capacity'); break;
        }
        const bytes = await paths.readSnapshot(folder, entry.name, seen.fingerprint, this.options);
        const queued = folder.protocol==='gateway-evidence-v1' ? await this.worker.run('hub.gatewayCapture',[folder.id,entry.name,bytes,seen.fingerprint]) : await this.store.hub.enqueue(folder.id, entry.name, bytes, seen.fingerprint);
        if (queued) seen.done = true;
      } catch (error) {
        if (error.code === 'ENOENT' || error.message === 'hub.fileIncomplete') { candidates.delete(entry.name); continue; }
        // Deterministically rejected, uncaptured bytes must not occupy every discovery
        // slot forever. A changed fingerprint is inspected again; transient errors retry.
        if(error.message==='gateway.invalidEvidence') {
          const rejected=candidates.get(entry.name);
          if(rejected){rejected.done=true;rejected.error=error.message;}
        }
        this.errors.set(folder.id, /^(hub|gateway)\./.test(error.message) ? error.message : 'hub.folderUnavailable');
      }
    }
  }
}
module.exports = { IntakeHub };
