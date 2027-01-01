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

test('a refused late call id keeps the reported usage in the executed PHP output',()=>{
  for(const id of ['fau-0054','fau-0055']){
    const row=cases.find(x=>x.id===id),trace=JSON.parse(row.expect.result_json);
    assert.deepEqual(failureUsageViolations(trace,row.properties),[]);
    for(const drop of [t=>{t.failure_usage=null;},t=>{delete t.serialized_error.failure_usage;},t=>{t.failure_usage.usage.completion_tokens++;}]){
      const changed=structuredClone(trace);drop(changed.attempts[0].terminal);
      assert(failureUsageViolations(changed,row.properties).length>0);
    }
  }
});
