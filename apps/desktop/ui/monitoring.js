"use strict";
// Offline read-only monitoring; edits open the established audited file workflow.
(() => {
  const L=(key,args)=>t('monitor.'+key,args), blank=()=>({source:'',substance:'',parameter:'',start:null,end:null,quality:'all',page:0,gap_page:0});
  let facility=null, filter=blank(), data=null, generation=0, loading=false, busy=false, error='', history=null;
  function beforeRender() {
    if(facility!==state.facilityId){facility=state.facilityId;filter=blank();data=null;history=null;error='';loading=false;generation++;}
    if(state.view==='monitoring' && facility && !data && !loading && !error && !state.scopeLoading)queueMicrotask(refresh);
  }
  async function refresh() {
    beforeRender(); if(!facility||state.scopeLoading||loading)return;
    const scope=facility, request=++generation;loading=true;error='';if(state.view==='monitoring')render();
    try {const result=await api.monitorQuery(scope,filter);if(request!==generation||scope!==state.facilityId)return;data=result;filter={...filter,...result.range,page:result.page,gap_page:result.gap_page};}
    catch(e){if(request===generation&&scope===state.facilityId)error=errorText(e,L('failed'));}
    finally{if(request===generation){loading=false;if(state.view==='monitoring'&&scope===state.facilityId)render();}}
  }
  const button=(id,key,disabled=false)=>'<button type="button" class="btn secondary" '+id+(disabled||loading||busy?' disabled':'')+'>'+html(L(key))+'</button>';
  const field=(name,control)=>'<label class="field"><span>'+html(L(name))+'</span>'+control+'</label>';
  const input=(id,value,extra='')=>'<input class="form-input" id="monitor-'+id+'" value="'+html(value??'')+'" '+extra+'>';
  function select(name,values,selected,labels=v=>v) {
    return field(name,'<select class="form-input" id="monitor-'+name+'"><option value="">'+html(L('all'))+'</option>'+values.map(v=>'<option value="'+html(v)+'"'+(v===selected?' selected':'')+'>'+html(labels(v))+'</option>').join('')+'</select>');
  }
  const utcDate=value=>value?date(value,'UTC'):L('unknownTime');
  const quality=key=>L('quality.'+key);
  function flag(code){const known=['duplicate','threshold','change','zero_baseline','not_exact'];return known.includes(code)?L('flag.'+code):(['scale_suspect','relative_outlier','relative_drop','flatline'].includes(code)?L('heuristic')+': ':'')+I18N.issueText(code,L('existingFlag')+': '+code);}
  function chart() {
    const c=data.chart;
    if(!c.stream)return '<p>'+html(L('chooseStream'))+'</p>';
    if(!c.points.length)return '<p>'+html(L('noPoints'))+'</p>';
    const points=c.points.map(p=>({p,x:Date.parse(p.observed_at_utc),y:Number(p.normalized.exact.numerator)/Number(p.normalized.exact.denominator)})).filter(p=>Number.isFinite(p.y));
    if(!points.length)return '<p>'+html(L('noPoints'))+'</p>';
    const minX=Date.parse(data.range.start),maxX=Date.parse(data.range.end),maxY=Math.max(...points.map(p=>p.y),1e-30);
    const svg=points.map(({p,x,y})=>'<circle cx="'+(48+(x-minX)/(maxX-minX)*690).toFixed(2)+'" cy="'+(175-y/maxY*145).toFixed(2)+'" r="4" class="monitor-point"><title>'+html(utcDate(p.observed_at_utc)+' · '+p.value+' '+p.unit+' · '+p.filename+' · '+L('row')+' '+(p.file_row??'?'))+'</title></circle>').join('');
    return '<figure class="monitor-chart"><figcaption>'+html(c.stream.source+' · '+c.stream.substance+' · '+L('parameter.'+c.stream.parameter)+' ('+c.stream.unit+')')+'</figcaption><svg viewBox="0 0 760 225" role="img" aria-label="'+html(L('chartDescription'))+'"><path d="M48 25V175H740" class="monitor-axis"/>'+svg+'<text x="48" y="18">'+html(String(Number(maxY.toPrecision(5)))+' '+c.stream.unit)+'</text><text x="48" y="205">'+html(data.range.start.slice(0,10))+'</text><text x="740" y="205" text-anchor="end">'+html(data.range.end.slice(0,10))+'</text></svg><p class="note">'+html(L('chartCoverage',{shown:c.shown,total:c.total}))+'</p></figure>';
  }
  function configuration() {
    const stream=data.chart.stream;if(!stream||stream.parameter==='unclassified')return '<p>'+html(L('chooseSettings'))+'</p>';
    const config=data.settings.find(s=>s.stream===stream.key),p=config?.payload??{interval_minutes:null,maximum:null,unit:stream.unit,change_percent:null};
    return '<details class="panel" id="monitor-settings"><summary>'+html(L('settings'))+'</summary><p class="note">'+html(L('intervalHelp'))+'</p><form id="monitor-settings-form" class="inline-form">'+
      field('interval',input('interval',p.interval_minutes,'type="number" min="1" max="525600" step="1"'))+
      field('maximum',input('maximum',p.maximum,'maxlength="80" inputmode="decimal"'))+'<strong>'+html(stream.unit)+'</strong>'+
      field('percent',input('percent',p.change_percent,'maxlength="80" inputmode="decimal"'))+
      field('reason',input('reason','','required minlength="3" maxlength="1000"'))+'<button class="btn" type="submit"'+(busy?' disabled':'')+'>'+html(L('save'))+'</button></form>'+button('id="monitor-history"','history',busy)+
      (history?'<ol>'+history.map(r=>'<li>'+html(r.sequence+' · '+utcDate(r.created_at)+' · '+r.actor+' · '+r.reason)+'<small class="muted">'+html(L('interval')+': '+(r.payload.interval_minutes??'—')+' · '+L('maximum')+': '+(r.payload.maximum??'—')+' '+r.payload.unit+' · '+L('percent')+': '+(r.payload.change_percent??'—'))+'</small></li>').join('')+'</ol>':'')+'</details>';
  }
  function view() {
    if(!state.facilityId)return empty(t('msg.addFacilityFirst'));
    const intro='<section class="panel"><h2>'+html(L('title'))+'</h2><p>'+html(L('intro'))+'</p><p class="note">'+html(L('semantics'))+'</p>'+button('id="monitor-refresh"','refresh',loading)+'</section>';
    const banner=error?'<p role="alert">'+html(error)+'</p>':'';
    if(!data)return intro+banner+(loading?'<p role="status">'+html(t('ux.loading'))+'</p>':'');
    const distinct=key=>[...new Set(data.streams.map(s=>s[key]))].sort();
    const filters='<section class="panel"><form id="monitor-filter-form" class="inline-form">'+select('source',distinct('source'),filter.source)+select('substance',distinct('substance'),filter.substance)+select('parameter',distinct('parameter'),filter.parameter,v=>L('parameter.'+v))+
      field('start',input('start',filter.start?.slice(0,16),'type="datetime-local" required step="60"'))+field('end',input('end',filter.end?.slice(0,16),'type="datetime-local" required step="60"'))+
      field('quality','<select class="form-input" id="monitor-quality">'+['all','ok','warning','error','duplicate'].map(q=>'<option value="'+q+'"'+(q===filter.quality?' selected':'')+'>'+html(quality(q))+'</option>').join('')+'</select>')+'<button type="submit" class="btn secondary"'+(loading?' disabled':'')+'>'+html(L('apply'))+'</button></form><p class="note">'+html(L('utc'))+'</p></section>';
    const s=data.summary,summary='<section class="panel"><h2>'+html(L('overview'))+'</h2><p role="status">'+html(L('counts',{n:s.observations,eligible:s.eligible,errors:s.errors,warnings:s.warnings,duplicates:s.duplicate_groups,missing:s.missing_intervals}))+'</p>'+(s.unknown_times?'<p class="note">'+html(L('unknownTimes',{n:s.unknown_times}))+'</p>':'')+(data.excluded_imports.length?'<p role="alert">'+html(L('excluded',{n:data.excluded_imports.length}))+'</p>':'')+chart()+'</section>';
    const rows=data.rows.map((r,i)=>'<tr><td>'+html(utcDate(r.observed_at_utc))+'<small class="muted">UTC</small></td><td>'+html(r.source)+'<small>'+html(r.substance)+' · '+html(L('parameter.'+r.parameter))+'</small></td><td>'+html(r.value+' '+r.unit)+(r.remediated?'<small>'+html(L('remediated'))+'</small>':'')+'<small class="muted">'+html(r.normalized?r.normalized.value+' '+r.normalized.unit+' (≈)':'—')+'</small></td><td>'+html(quality(r.status))+'<small>'+html([...new Set(r.flags)].map(flag).join(' · '))+'</small>'+ (r.previous?'<small>'+html(L('previous')+': '+r.previous.value+' '+r.previous.unit+' · '+utcDate(r.previous.at))+'</small>':'')+'</td><td>'+html(r.filename)+'<small>'+html(L('row')+': '+(r.file_row??L('unmapped')))+'</small>'+button('data-monitor-row="'+i+'"','open',r.file_row===null)+techDetails([[L('importId'),r.import_id],[L('sourceHash'),r.source_sha256],[L('auditHash'),r.remediation_head],[L('canonicalRow'),r.row],...(r.normalized?[[L('exact'),r.normalized.exact.numerator+'/'+r.normalized.exact.denominator+' '+r.normalized.unit]]:[])])+'</td></tr>').join('');
    const records='<section class="panel"><h2>'+html(L('records'))+'</h2>'+(rows?'<div class="table-wrap"><table><thead><tr>'+['time','measurement','value','quality','evidence'].map(k=>'<th scope="col">'+html(L(k))+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>':'<p role="status">'+html(L('empty'))+'</p>')+'<div class="inline-form">'+button('data-monitor-page="prev"','prev',data.page===0)+'<span>'+html((data.page+1)+' / '+Math.max(1,Math.ceil(data.count/25))+' · '+data.count)+'</span>'+button('data-monitor-page="next"','next',(data.page+1)*25>=data.count)+'</div></section>';
    const gaps='<section class="panel"><h2>'+html(L('missing'))+'</h2>'+(data.gaps.length?'<ul>'+data.gaps.map(g=>{const st=data.streams.find(s=>s.key===g.stream);return '<li>'+html(st.source+' · '+st.substance+' · '+L('parameter.'+st.parameter)+' · '+utcDate(g.start_utc)+' — '+utcDate(g.end_utc)+' · '+g.count)+'</li>';}).join('')+'</ul>':'<p>'+html(L('noGaps'))+'</p>')+'<div class="inline-form">'+button('data-monitor-gap="prev"','prev',data.gap_page===0)+button('data-monitor-gap="next"','next',(data.gap_page+1)*25>=data.gap_ranges)+'</div></section>';
    return intro+banner+filters+(error?'':summary+configuration()+records+gaps+techDetails([[L('snapshot'),data.snapshot_sha256],[L('algorithm'),data.version+' · '+data.quantity_version+' · '+data.rules_engine_version]]));
  }
  document.addEventListener('submit',async event=>{
    if(!['monitor-filter-form','monitor-settings-form'].includes(event.target.id)||state.view!=='monitoring')return;
    event.preventDefault();if(busy||loading||state.scopeLoading)return;
    const current=contextGuard(),scope=facility;busy=true;
    try {
      if(event.target.id==='monitor-filter-form') {
        filter={source:$('#monitor-source').value,substance:$('#monitor-substance').value,parameter:$('#monitor-parameter').value,start:new Date($('#monitor-start').value+'Z').toISOString(),end:new Date($('#monitor-end').value+'Z').toISOString(),quality:$('#monitor-quality').value,page:0,gap_page:0};history=null;
      } else {
        const st=data.chart.stream,prior=data.settings.find(s=>s.stream===st.key),get=id=>$('#monitor-'+id).value.trim();
        const payload={interval_minutes:get('interval')===''?null:Number(get('interval')),maximum:get('maximum')||null,unit:st.unit,change_percent:get('percent')||null};
        await api.monitorSave(scope,st.key,prior?.hash??null,payload,get('reason'));history=null;
      }
      if(current())await refresh();
    }catch(e){if(current())notify(errorText(e,L('failed')),true);}
    finally{busy=false;if(current()&&state.view==='monitoring')render();}
  });
  document.addEventListener('click',async event=>{
    const target=event.target.closest('#monitor-refresh,#monitor-history,[data-monitor-page],[data-monitor-gap],[data-monitor-row]');
    if(!target||state.view!=='monitoring'||busy||loading||state.scopeLoading)return;
    const current=contextGuard();
    try {
      if(target.dataset.monitorRow!==undefined){const r=data.rows[Number(target.dataset.monitorRow)];if(!r||r.file_row===null)return;await openDetails(r.import_id);if(state.detail?.id===r.import_id&&state.facilityId===facility){fileTab.history=false;fixState.filter={errors:false,date:null,sub:null,subName:''};render();showFixRow(r.row,true);}return;}
      if(target.id==='monitor-history'){const found=await api.monitorHistory(facility,data.chart.stream.key);if(current()){history=found;render();$('#monitor-history')?.focus();}return;}
      if(target.dataset.monitorPage)filter.page=Math.max(0,filter.page+(target.dataset.monitorPage==='next'?1:-1));
      if(target.dataset.monitorGap)filter.gap_page=Math.max(0,filter.gap_page+(target.dataset.monitorGap==='next'?1:-1));
      await refresh();if(current())$('#monitor-refresh')?.focus();
    }catch(e){if(current())notify(errorText(e,L('failed')),true);}
  });
  window.Monitoring=Object.freeze({beforeRender,view,refresh});
})();
