"use strict";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuid = v => typeof v === 'string' && UUID.test(v);
const need = v => { if (!v) throw Error('profile.invalidRequest'); };
const metadata = r => Object.fromEntries(['id','profile_id','sequence','basis_job_id','name','filename_prefix','enabled','reason','created_at','actor','hash','previous_hash','validation_json'].map(k => [k,r[k]]));
function bindProfileIpc(ipc, guard, store, worker, { open, entry, release, apply }) {
  const handle = (name, n, fn) => ipc.handle('izdar:' + name, guard((...args) => { need(args.length === n); return fn(...args); }));
  handle('profileList', 1, async facility => { need(uuid(facility)); return (await worker.run('profiles.list',[facility])).map(metadata); });
  handle('profileHistory', 2, async (facility, id) => { need(uuid(facility) && uuid(id)); return (await worker.run('profiles.history',[facility,id])).map(metadata); });
  handle('profileOpen', 3, async (facility, jobId, id) => {
    need(uuid(facility) && (uuid(jobId) || jobId === null) && (uuid(id) || id === null) && (jobId || id));
    const profile = id ? await worker.run('profiles.get',[facility,id]) : null;
    const job = store.hub.job(jobId || profile.basis_job_id, facility, true);
    if (job.import_id && (await worker.run('verifyImport',[job.import_id])).status !== 'verified') throw Error('profile.integrity');
    return open(job, profile);
  });
  handle('profileValidate', 2, async (token, input) => {
    need(uuid(token)); const e = entry(token); need(e.profileEditor);
    const checked = await worker.run('profiles.validate', [e.facilityId,e.jobId,input]);
    return { valid: true, ...checked.validation };
  });
  handle('profileSave', 2, async (token, input) => {
    need(uuid(token)); const e = entry(token); need(e.profileEditor);
    const result = await worker.run('profiles.save', [e.facilityId,e.jobId,e.profileEditor.profile_id,e.profileEditor.expected,input]);
    release(token); return metadata(result);
  });
  handle('profileApply', 2, (token, revision) => { need(uuid(token) && uuid(revision)); const e = entry(token); need(!e.profileEditor); return apply(token,e,revision); });
}
module.exports = { bindProfileIpc };
