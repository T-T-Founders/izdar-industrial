"use strict";
// Queue presentation uses scoped metadata only. Files and filesystem paths are never supplied by this renderer.
(() => {
  let facility = null, data = null, page = 0, loading = false, busy = false, history = null, previousCompleted = -1, generation = 0;
  const label = key => t('hub.' + key);
  const reasons = new Set(['captured','automatic_intake','operator_confirmed_mapping','imported','recovered_after_restart','manual_retry','operator_cancelled','folder_removed']);
  const reasonText = value => reasons.has(value) ? label('reason.' + value) : errorText(value, value);
  function beforeRender() {
    if (facility === state.facilityId) return;
    facility = state.facilityId; data = null; page = 0; history = null; previousCompleted = -1; generation++; loading = false;
  }
  async function refreshImports() {
    const scope = state.facilityId, org = state.orgId;
    if (!scope || state.scopeLoading) return;
    const [imports, importIndex, audit, home] = await Promise.all([api.imports(scope), api.importIndex(scope), api.auditTrail(scope), api.homeSummary(scope, null).catch(() => null)]);
    if (state.facilityId !== scope || state.orgId !== org || state.scopeLoading) return;
    Object.assign(state, { imports, importIndex, audit, home });
    if (['imports', 'overview'].includes(state.view)) render();
  }
  async function refresh() {
    beforeRender();
    if (!facility || loading || state.scopeLoading) return;
    const scope = facility, request = generation; loading = true;
    try {
      const [result, profiles] = await Promise.all([api.hubStatus(scope, page), api.profileList(scope)]);
      result.profiles = profiles;
      if (state.facilityId !== scope || generation !== request) return;
      const changed = JSON.stringify(data) !== JSON.stringify(result);
      data = result; page = result.page;
      const completed = result.counts.find(c => c.state === 'completed')?.n || 0;
      if (completed !== previousCompleted) { previousCompleted = completed; await refreshImports(); }
      if (changed && state.view === 'hub' && state.facilityId === scope) render();
    } catch (error) { if (generation === request && state.facilityId === scope && state.view === 'hub') notify(errorText(error, label('processingFailed')), true); }
    finally { if (generation === request) loading = false; }
  }
  function view() {
    if (!state.facilityId) return empty(t('msg.addFacilityFirst'));
    const button = (text, attr, disabled = false) => '<button type="button" class="btn secondary" ' + attr + (disabled || busy ? ' disabled' : '') + '>' + html(label(text)) + '</button>';
    const intro = '<section class="panel"><h2>' + html(label('title')) + '</h2><p>' + html(label('intro')) + '</p><div class="inline-form">' + button('addFolder', 'id="hub-add"') + button('gatewayFolder', 'id="hub-gateway-add"') + button('scan', 'id="hub-scan"') + button('refresh', 'id="hub-refresh"') + '</div></section>';
    if (!data) return intro + '<p role="status">' + html(t('ux.loading')) + '</p>';
    const folders = '<section class="panel"><h2>' + html(label('folders')) + '</h2><p class="note">' + html(label(data.running ? 'running' : 'stopped')) + '</p>' +
      (data.folders.length ? data.folders.map(f => '<article class="hub-folder"><strong>' + html(f.path) + '</strong>' + (f.protocol==='gateway-evidence-v1'?'<p>'+html(label('gatewayPolicy'))+'</p>':'') + '<p>' + html(label('state.' + f.state)) + '</p>' + (f.error ? '<p role="alert">' + html(errorText(f.error, label('folderUnavailable'))) + '</p>' : '') +
        '<div class="inline-form">' + button(f.state === 'active' ? 'pause' : 'resume', 'data-hub-folder="' + html(f.id) + '" data-hub-state="' + (f.state === 'active' ? 'paused' : 'active') + '"') + button('remove', 'data-hub-folder="' + html(f.id) + '" data-hub-state="removed"') + '</div></article>').join('') : '<p>' + html(label('noFolders')) + '</p>') + '</section>';
    const counts = '<p class="hub-counts">' + data.counts.map(c => html(label('state.' + c.state) + ': ' + fmt(c.n))).join(' · ') + '</p>';
    const rows = data.jobs.map(job => '<tr><td><strong>' + html(job.filename) + '</strong><small class="muted">' + html(date(job.created_at)) + '</small>' + (job.gateway_summary?'<small>'+html(t(job.gateway_summary.synthetic?'gateway.synthetic':'gateway.deviceEvidence'))+'</small>'+job.gateway_summary.blockers.map(code=>'<small>'+html(errorText(code,code))+'</small>').join(''):'') + (job.kind === 'changed_source' ? '<small>' + html(label('changedSource')) + '</small>' : '') + '</td><td>' + html(label('state.' + job.state)) + '<small class="muted">' + html(reasonText(job.reason)) + '</small>' + (job.profile_use ? '<small>' + html(job.profile_use.name + ' · ' + job.profile_use.sequence) + '</small>' : '') + '</td><td><div class="hub-job-actions">' +
      (job.import_id ? '<button type="button" class="btn secondary" data-open="' + html(job.import_id) + '">' + html(label('open')) + '</button>' : '') +
      (job.state === 'needs_review' ? button('review', 'data-hub-review="' + html(job.id) + '"') : '') + (job.state === 'failed' ? button('retry', 'data-hub-action="retry" data-hub-job="' + html(job.id) + '"') : '') +
      (['pending', 'needs_review', 'failed'].includes(job.state) ? button('cancel', 'data-hub-action="cancel" data-hub-job="' + html(job.id) + '"') : '') + (job.protocol==='gateway-evidence-v1'?'':'<button type="button" class="btn secondary" data-profile-job="' + html(job.id) + '">' + html(t('profile.fromFile')) + '</button>') + button('history', 'data-hub-history="' + html(job.id) + '"') + '</div>' + techDetails([[label('sourceHash'), job.sha256]]) + '</td></tr>').join('');
    const queue = '<section class="panel"><h2>' + html(label('queue')) + '</h2>' + counts + '<p class="note">' + html(label('completedNote')) + '</p>' + (rows ? '<div class="table-wrap"><table><thead><tr><th>' + html(t('col.file')) + '</th><th>' + html(t('col.status')) + '</th><th>' + html(label('actions')) + '</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<p>' + html(label('noJobs')) + '</p>') +
      '<div class="inline-form">' + button('back', 'data-hub-page="prev"', page === 0) + '<span>' + fmt(page + 1) + ' / ' + fmt(Math.max(1, Math.ceil(data.count / 25))) + '</span>' + button('next', 'data-hub-page="next"', (page + 1) * 25 >= data.count) + '</div><p class="note">' + html(label('capacityNote')) + ' ' + html(fmt(data.capacity.active) + '/' + data.capacity.limits.active + ' · ' + fmt(data.capacity.bytes / 1048576) + '/' + data.capacity.limits.bytes / 1048576 + ' MiB') + '</p></section>';
    const audit = history ? '<section class="panel"><h2>' + html(label('history')) + '</h2><p class="note">' + html(label('attribution')) + '</p><ol>' + history.map(e => '<li>' + html(e.sequence + ' · ' + date(e.created_at) + ' · ' + e.actor + ' · ' + label('state.' + e.state) + ' · ' + reasonText(e.reason)) + '</li>').join('') + '</ol></section>' : '';
    return intro + window.ImportProfiles.view(data.profiles) + (data.error ? '<p role="alert">' + html(errorText(data.error, label('processingFailed'))) + '</p>' : '') + folders + queue + audit;
  }
  document.addEventListener('click', async event => {
    const target = event.target.closest('[id^="hub-"],[data-hub-folder],[data-hub-review],[data-hub-action],[data-hub-history],[data-hub-page]');
    if (!target || state.view !== 'hub' || busy || state.scopeLoading) return;
    const scope = state.facilityId, current = contextGuard(); busy = true;
    try {
      if (target.id === 'hub-add') await api.hubPickFolder(scope);
      else if(target.id==='hub-gateway-add')await api.hubPickGatewayFolder(scope);
      else if (target.id === 'hub-scan') await api.hubScan(scope);
      else if (target.dataset.hubFolder) await api.hubSetFolder(scope, target.dataset.hubFolder, target.dataset.hubState);
      else if (target.dataset.hubAction) await api.hubJobAction(scope, target.dataset.hubJob, target.dataset.hubAction);
      else if (target.dataset.hubHistory) { const result = await api.hubJobHistory(scope, target.dataset.hubHistory); if (current()) history = result; }
      else if (target.dataset.hubPage) page = Math.max(0, page + (target.dataset.hubPage === 'next' ? 1 : -1));
      else if (target.dataset.hubReview) {
        const review = await api.hubReviewJob(scope, target.dataset.hubReview);
        if (!current()) { if(review.queue_head)await api.cancelGateway(review.token);else await api.cancelImport(review.token); return; }
        if(review.queue_head){state.gatewayReview=review;state.view='gateway';render();return;}
        state.intake = { ...review, queue_job_id: target.dataset.hubReview }; state.view = 'intake'; render(); return;
      }
      if (current()) await refresh();
    } catch (error) { if (current()) notify(errorText(error, label('processingFailed')), true); }
    finally { busy = false; if (current() && state.view === 'hub') render(); }
  });
  window.DataHub = Object.freeze({ view, beforeRender, refresh, refreshImports });
  setInterval(() => { if (state.view === 'hub') refresh(); }, 3000);
})();
