"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { serializeFeedback, MAX_BYTES } = require("../src/pilot-feedback.cjs");
const meta = {version:"1.1.0",electron:"44.7.1",arch:"x64",platform:"win32",language:"kk",home:"/home/secret",username:"private"};
const input = {category:"validation",description:"Finding is hard to understand",steps:"Open a sample",expected:"Show an explanation",diagnosticsApproved:false};

test("feedback serializes only allowed fields and selected diagnostic status", () => {
  const serialized = serializeFeedback(input, meta), result = JSON.parse(serialized);
  assert.deepEqual(Object.keys(result), ["format","application_version","desktop","os_family","language","category","diagnostics_approved","description","reproduction_steps","expected_behavior"]);
  assert.deepEqual(result.desktop, {electron:"44.7.1",architecture:"x64"});
  assert.equal(result.language,"kk"); assert.equal(result.diagnostics_approved,false);
  assert.doesNotMatch(serialized, /secret|username|home|facility|audit/i);
  assert.ok(Buffer.byteLength(serialized) <= MAX_BYTES);
  assert.equal(JSON.parse(serializeFeedback({...input,diagnosticsApproved:true},meta)).diagnostics_approved,true);
  assert.equal(JSON.parse(serializeFeedback(input,{...meta,version:"/private/path",language:"xx"})).application_version,"unknown");
});

test("invalid, unexpected, oversized and suspicious free text is refused", () => {
  for (const value of [null, [], {}, {...input, facility_id:"private"}, {...input,category:"other ",}, {...input,diagnosticsApproved:"yes"},
    {...input,description:""}, {...input,description:"x".repeat(501)}, {...input,steps:"x".repeat(2001)}, {...input,expected:"a\u0000b"},
    {...input,description:"password=secret"}, {...input,description:"C:\\Users\\alice\\file"}, {...input,description:"/home/alice/file"},
    {...input,description:"alice@example.com"}, {...input,description:"Bearer abcdefghijkl"}, {...input,description:"ghp_0123456789abcdef"}]) {
    assert.throws(() => serializeFeedback(value,meta), /feedback\.(invalidRequest|sensitiveText)/);
  }
});
