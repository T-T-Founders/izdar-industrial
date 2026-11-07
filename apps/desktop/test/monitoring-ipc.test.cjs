"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),{bindMonitoringIpc}=require('../src/monitoring-ipc.cjs');
test('monitor IPC enforces arity, facility IDs and bounded inputs before worker dispatch',()=>{
 const handlers=new Map(),calls=[],site='10000000-0000-4000-8000-000000000001';
 bindMonitoringIpc({handle:(n,f)=>handlers.set(n,f)},f=>f,{run:(...args)=>calls.push(args)});
 for(const [name,args] of [['monitorQuery',[site,{}]],['monitorSave',[site,'stream',null,{},'reason']],['monitorHistory',[site,'stream']]]){
  const fn=handlers.get('izdar:'+name);fn(...args);assert.throws(()=>fn(...args,'extra'),/invalidRequest/);assert.throws(()=>fn('foreign',...args.slice(1)),/invalidRequest/);
 }
 assert.equal(calls.length,3);assert.throws(()=>handlers.get('izdar:monitorQuery')(site,{x:'a'.repeat(9000)}),/invalidRequest/);
});
