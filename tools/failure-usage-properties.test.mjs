import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {failureUsageViolations} from './streaming/failure-usage.mjs';
import {failureUsageControls,failureUsageMutants} from './streaming/failure-usage-controls.mjs';

const cases=JSON.parse(readFileSync(new URL('../suites/stream-failure-usage/cases.json',import.meta.url),'utf8')).cases;
const controls=failureUsageControls(cases);
for(const row of controls) test('executed PHP output satisfies independent properties: '+row.id,()=>{
  assert.deepEqual(failureUsageViolations(row.trace,row.properties),[]);
});
for(const row of failureUsageMutants(controls)) test('actual-output mutant detected: '+row.name,()=>{
  assert.notDeepEqual(failureUsageViolations(row.trace,row.properties),[],row.name);
});

test('the late call id difference fails as soon as PHP reports the usage',()=>{
  for(const id of ['fau-0054','fau-0055']){
    const row=cases.find(x=>x.id===id),trace=JSON.parse(row.expect.result_json),expected=row.properties.attempts[0].failure_usage;
    assert.deepEqual(failureUsageViolations(trace,row.properties),[]);
    trace.attempts[0].terminal.failure_usage=expected;trace.attempts[0].terminal.serialized_error.failure_usage=expected;
    assert(failureUsageViolations(trace,row.properties).length>0);
    const closed=structuredClone(row.properties);delete closed.native_differences;
    assert.deepEqual(failureUsageViolations(trace,closed),[],'the same trace passes once the difference is removed');
  }
});
