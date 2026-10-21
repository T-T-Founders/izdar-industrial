"use strict";
// Named profile controls reuse the existing mapping wizard; saving a profile never imports a measurement.
(() => {
  let history = null, scope = null, opening = false, targetId = '';
  const text = key => t('profile.' + key);
  const button = (key, attrs) => '<button type="button" class="btn secondary" ' + attrs + '>' + html(text(key)) + '</button>';
  function view(profiles = []) {
    if (scope !== state.facilityId) { scope = state.facilityId; history = null; targetId = ''; }
    const items = profiles.map(p => '<article class="hub-folder"><strong>' + html(p.name) + '</strong><p>' + html(text(p.enabled ? 'enabled' : 'disabled') + ' · ' + text('revision') + ' ' + p.sequence + ' · ' + JSON.parse(p.validation_json).source_kind.toUpperCase()) + '</p><p>' + html(text('prefix') + ': ' + (p.filename_prefix || text('anyFilename'))) + '</p>' + button('edit', 'data-profile-edit="' + html(p.profile_id) + '"') + ' ' + button('history', 'data-profile-history="' + html(p.profile_id) + '"') + '</article>').join('');
    return '<section class="panel"><h2>' + html(text('title')) + '</h2><p>' + html(text('intro')) + '</p>' + (items || '<p>' + html(text('empty')) + '</p>') + '<div class="input-field"><label for="profile-target">' + html(text('target')) + '</label><select class="form-input" id="profile-target"><option value="">' + html(text('new')) + '</option>' + profiles.map(p => '<option value="' + html(p.profile_id) + '"' + (targetId === p.profile_id ? ' selected' : '') + '>' + html(p.name) + '</option>').join('') + '</select></div>' +
      (history ? '<h3>' + html(text('history')) + '</h3><p class="note">' + html(t('hub.attribution')) + '</p><ol>' + history.map(p => '<li>' + html(text('revision') + ' ' + p.sequence + ' · ' + p.name + ' · ' + p.actor + ' · ' + date(p.created_at) + ' · ' + p.reason) + techDetails([[text('hash'),p.hash],[text('sourceHash'),JSON.parse(p.validation_json).source_sha256]]) + '</li>').join('') + '</ol>' : '') + '</section>';
  }
  function fields(r) {
    const e = r.profile_editor;
    if (!e) return '';
    return '<section><h2>' + html(text(e.profile_id ? 'edit' : 'new')) + '</h2><p class="note">' + html(text('saveNote')) + '</p>' +
      '<div class="mapping-grid"><div class="input-field"><label for="profile-name">' + html(text('name')) + '</label><input class="form-input" id="profile-name" maxlength="100" required value="' + html(e.name) + '" /></div><div class="input-field"><label for="profile-prefix">' + html(text('prefix')) + '</label><input class="form-input" id="profile-prefix" maxlength="128" value="' + html(e.filename_prefix) + '" /></div></div>' +
      '<div class="input-field"><label for="profile-reason">' + html(text('reason')) + '</label><input class="form-input" id="profile-reason" maxlength="500" minlength="3" required value="' + html(e.reason) + '" /></div><label><input id="profile-enabled" type="checkbox"' + (e.enabled ? ' checked' : '') + ' /> ' + html(text('auto')) + '</label><p class="note">' + html(text('exactNote')) + '</p>' +
      button('validate', 'id="profile-validate"') + (r.profile_validation ? '<p id="profile-validation-status" role="status">' + html(text('validated') + ' · ' + r.profile_validation.rows + ' ' + text('sampleRows')) + '</p>' : '') + '</section>';
  }
  function banner(r) {
    if (r.profile_editor) return '';
    const p = r.profile_recognition;
    if (!p || p.state === 'none') return '';
    return '<section class="note"><p>' + html(text(p.state) + (p.name ? ' · ' + p.name + ' · ' + text('revision') + ' ' + p.sequence : '')) + '</p>' +
      (p.candidates.length ? '<label for="profile-choice">' + html(text('choose')) + '</label><select class="form-input" id="profile-choice"><option value="">' + html(text('manual')) + '</option>' + p.candidates.map(c => '<option value="' + html(c.id) + '"' + (c.id === p.revision_id ? ' selected' : '') + '>' + html(c.name + ' · ' + c.sequence) + '</option>').join('') + '</select>' : '') + '</section>';
  }
  const input = r => ({ name: r.profile_editor.name, reason: r.profile_editor.reason, filename_prefix: r.profile_editor.filename_prefix, enabled: r.profile_editor.enabled, mapping: r.mapping });
  async function save(r, form) {
    if (form.dataset.pending) return;
    const current = contextGuard(), controls = [...form.querySelectorAll("input,select,button")]; controls.forEach(c => { c.disabled = true; }); form.dataset.pending = 'true';
    try { await api.profileSave(r.token, input(r)); if (current()) { state.intake = null; setPage('hub'); notify(text('saved')); } }
    catch (e) { if (current()) formError(form, errorText(e,text('invalidRequest'))); }
    finally { delete form.dataset.pending; controls.forEach(c => { c.disabled = false; }); }
  }
  document.addEventListener('click', async event => {
    const target = event.target.closest('[data-profile-job],[data-profile-edit],[data-profile-history],#profile-validate');
    if (!target || state.scopeLoading || opening) return;
    const current = contextGuard(), facility = state.facilityId; opening = true;
    try {
      if (target.id === 'profile-validate') {
        const r = state.intake; if (!r?.profile_editor) return;
        const snapshot = JSON.stringify(input(r));
        const result = await api.profileValidate(r.token,input(r)); if (current() && state.intake === r && JSON.stringify(input(r)) === snapshot) { r.profile_validation = result; render(); }
      } else if (target.dataset.profileHistory) {
        const result = await api.profileHistory(facility,target.dataset.profileHistory); if (current()) { history = result; render(); }
      } else {
        const id = target.dataset.profileEdit || document.getElementById('profile-target')?.value || null;
        const result = await api.profileOpen(facility,target.dataset.profileJob || null,id);
        if (!current()) { await api.cancelImport(result.token); return; }
        state.intake = result; state.view = 'intake'; render();
      }
    } catch (e) { if (current()) notify(errorText(e,text('invalidRequest')),true); }
    finally { opening = false; }
  });
  const edit = event => {
    if (event.target.id === 'profile-target') targetId = event.target.value;
    const r = state.intake, field = { 'profile-name':'name', 'profile-prefix':'filename_prefix', 'profile-reason':'reason', 'profile-enabled':'enabled' }[event.target.id];
    if (r?.profile_editor && field) { r.profile_editor[field] = field === 'enabled' ? event.target.checked : event.target.value; r.profile_validation = null; document.getElementById('profile-validation-status')?.remove(); }
  };
  document.addEventListener('input',edit); document.addEventListener('change',edit);
  document.addEventListener('change',async event => {
    const r = state.intake;
    if (!r || event.target.id !== 'profile-choice' || !event.target.value) return;
    const current = contextGuard(), controls = [...document.querySelectorAll("#intake-form input,#intake-form select,#intake-form button")]; controls.forEach(c => { c.disabled = true; });
    try { const review = await api.profileApply(r.token,event.target.value); if (current() && state.intake === r) { state.intake = review; render(); } }
    catch (e) { if (current()) notify(errorText(e,text('changed')),true); }
    finally { controls.forEach(c => { c.disabled = false; }); }
  });
  window.ImportProfiles = Object.freeze({ view, fields, banner, save });
})();
