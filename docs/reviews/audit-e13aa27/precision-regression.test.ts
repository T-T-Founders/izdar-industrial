import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { mockApi, mockFacilities } from '/workspace/izdar-review/e13aa27/apps/web/lib/mock';
import { readUnitValue, readable, valueText } from '/workspace/izdar-review/e13aa27/apps/web/components/fix/fix-model';

test('WEB-PRECISION: the confirmed unit conversion keeps the exact converted amount', async () => {
  const login = await mockApi.login('engineering-review@example.invalid', 'synthetic-password');
  const facility = mockFacilities[0];
  const csv = 'observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n' +
    `PREC,${facility.code},REVIEW-ONLY,2026-10-03T21:00:00Z,CO2,1.234567 g,kg,raw\n`;
  const before = await mockApi.createImport(login.access_token, facility.id, new File([csv], 'synthetic-precision.csv', { type: 'text/csv' }));
  const snapshot = structuredClone(before);
  const reading = readUnitValue(before.records[0].value, before.records[0].unit)!;
  // Current FixScreen expressions at lines 142 and 216.
  const prompt = readable(reading.result, 'en') + ' kg';
  const saved = valueText(reading.result);
  const after = await mockApi.remediateImport(login.access_token, before.id, {row_number:before.records[0].row,action:'replace',new_value:saved,reason:'Synthetic unit conversion review'});
  writeFileSync('/workspace/izdar-review/evidence-e13aa27/web_ux/precision-fixture.json', JSON.stringify({login,facility,before:snapshot,after},null,2));
  console.log(JSON.stringify({probe:'WEB-PRECISION',input:'1.234567 g',prompt,saved,record:after.records[0],expectedKg:0.001234567}));
  assert.equal(Number(after.records[0].value.replace(',', '.')), 0.001234567, 'The confirmed converted amount must survive the remediation request');
});
