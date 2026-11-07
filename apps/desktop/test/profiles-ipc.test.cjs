"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {guardIpc}=require('../src/security.cjs'),{bindProfileIpc}=require('../src/profile-ipc.cjs'),{pathToFileURL}=require('node:url');
test('profile IPC is fixed-arity, main-frame-only and never accepts renderer source bytes or facility overrides',async()=>{
 const handlers=new Map(),entry=path.resolve(__dirname,'../ui/index.html'),frame={},sender={mainFrame:frame,getURL:()=>pathToFileURL(entry).href},win={webContents:sender,isDestroyed:()=>false};
 let touched=0;bindProfileIpc({handle:(n,f)=>handlers.set(n,f)},fn=>guardIpc(fn,()=>win,entry),{profiles:{list:()=>{touched++;return[];}}},{},{entry:()=>{throw Error('expired');}});
 const trusted={sender,senderFrame:frame};for(const handler of handlers.values()){await assert.rejects(async()=>handler({sender:{},senderFrame:frame}),/IPC|trusted|Недоверенный/);await assert.rejects(async()=>handler(trusted,...Array(9).fill('x')),/profile.invalidRequest/);}
 await assert.rejects(async()=>handlers.get('izdar:profileList')(trusted,{facility_id:'fake'}),/profile.invalidRequest/);assert.equal(touched,0);
});
test('every profile UI/domain key is present in RU/KK/EN',()=>{
 const sandbox={window:{},document:{documentElement:{}},Intl},source=fs.readFileSync(path.resolve(__dirname,'../ui/i18n.js'),'utf8');vm.runInNewContext(source,sandbox);
 const keys=[...new Set([...source.matchAll(/"(profile\.[A-Za-z.]+)"\s*:/g)].map(m=>m[1]))];assert.ok(keys.length>30);
 for(const language of ['ru','kk','en']){sandbox.window.I18N.setLanguage(language);for(const key of keys)assert.notEqual(sandbox.window.I18N.t(key),key);}
});
