import assert from 'node:assert/strict';

// Judges what each language OBSERVED: the stored digests, the refusal and the
// events. It never restates the fence's rule, and it compares digests within
// one language only.
const DIGEST = /^sha256:[0-9a-f]{64}$/;

// A's writes to the row's key (never B's), counted inside and outside the
// fence's write() call. Entering the fence is not enough: a site that writes
// once fenced and once unfenced must fail.
function judgeKeyWrites(seen, where, landed) {
  const counts = seen.key_writes;
  assert.ok(counts && Number.isInteger(counts.inside) && Number.isInteger(counts.outside), `${where}: the writes to the key inside and outside the fence must be counted`);
  assert.equal(counts.outside, 0, `${where}: A wrote the key outside the fence ${counts.outside} time(s)`);
  if (landed) assert.ok(counts.inside >= 1, `${where}: the key's change must happen inside the fence's write`);
}

function judgeFenced(spec, language, row, write, at, report) {
  const code = spec.lease_lost_code;
  const announces = row.announces[language];
  assert.ok(Array.isArray(announces), `${at}: the events that announce this write are not recorded for ${language}`);
  for (const variant of spec.variants) {
    const where = `${at}/${variant}`;
    const seen = report?.[variant];
    assert.ok(seen && typeof seen === 'object', `${where}: no report`);
    assert.equal(seen.reached_fence, true, `${where}: A's write never reached the fence, so this row proves nothing`);
    assert.ok(DIGEST.test(seen.before) && DIGEST.test(seen.after), `${where}: the key's digests before and after A must be reported`);
    assert.equal(seen.refused, true, `${where}: a write whose lease was lost must be refused`);
    assert.equal(seen.code, code, `${where}: the refusal must be the lease-lost refusal (${code}); got ${seen.code}`);
    if (variant === 'takeover') {
      assert.ok(DIGEST.test(seen.b), `${where}: B's digest must be reported`);
      assert.notEqual(seen.b, seen.before, `${where}: B's write must change the key, or the row cannot tell B's bytes from A's`);
      assert.equal(seen.after, seen.b, `${where}: the key must hold exactly what B left`);
      if (row.takeover_expected) assert.deepEqual(seen.takeover_extra ?? null, row.takeover_expected, `${where}: run_b must be left as it was and complete; got ${JSON.stringify(seen.takeover_extra ?? null)}`);
    } else {
      assert.equal(seen.b, null, `${where}: nobody takes the session in the expiry variant`);
      assert.equal(seen.after, seen.before, `${where}: the key must hold exactly what it held before A began`);
    }
    judgeKeyWrites(seen, where, false);
    const announced = (seen.events ?? []).filter(name => announces.includes(name));
    assert.deepEqual(announced, [], `${where}: no event may announce A's write; dispatched ${announced.join(', ')}`);
    // A language that cannot have an observable (see expected_by_language_note)
    // is not asked for it; every other language still is.
    assert.deepEqual(seen.extra ?? {}, row.expected_by_language?.[language] ?? row.expected, `${where}: got ${JSON.stringify(seen.extra)}`);
  }
  const control = report?.control;
  const where = `${at}/control`;
  assert.ok(control && typeof control === 'object', `${where}: no report`);
  assert.equal(control.reached_fence, true, `${where}: the control write never reached the fence`);
  assert.equal(control.refused, false, `${where}: the same write with the lease held must land; it was refused`);
  assert.ok(DIGEST.test(control.before) && DIGEST.test(control.after), `${where}: the key's digests must be reported`);
  assert.notEqual(control.after, control.before, `${where}: the same write with the lease held must change the key`);
  judgeKeyWrites(control, where, true);
  if (announces.length > 0) {
    assert.ok((control.events ?? []).some(name => announces.includes(name)), `${where}: the landed write must be announced (${announces.join(' or ')}), or the event check above is vacuous`);
  }
  assert.deepEqual(control.extra ?? {}, row.control_expected, `${where}: got ${JSON.stringify(control.extra)}`);
}

// Renewal, on an injected clock: judged on the stored bytes, the run's status
// and the error code, with the clock readings the runner observed.
function judgeRenewal(spec, language, report) {
  const code = spec.lease_lost_code;
  const variant = name => {
    const where = `${language}/${spec.renewal.id}/${name}`;
    const seen = report?.[name];
    assert.ok(seen && typeof seen === 'object', `${where}: no report`);
    return [seen, where];
  };
  const [renewed, renewedAt] = variant('renewed-at-boundaries');
  assert.equal(renewed.refused, false, `${renewedAt}: a turn renewed at every boundary must not be refused; got ${renewed.code}`);
  assert.equal(renewed.run_status, 'completed', `${renewedAt}: a turn renewed at every boundary must complete; got ${renewed.run_status}`);
  assert.ok(Number.isInteger(renewed.ttl_ms) && renewed.ttl_ms > 0, `${renewedAt}: the TTL must be reported`);
  assert.ok(Number.isInteger(renewed.boundaries) && renewed.boundaries >= 2, `${renewedAt}: the turn must cross at least two boundaries; crossed ${renewed.boundaries}`);
  assert.ok(renewed.elapsed_ms > renewed.ttl_ms, `${renewedAt}: the turn must outlast one TTL in total, or renewal is not exercised; ${renewed.elapsed_ms}ms against ${renewed.ttl_ms}ms`);
  assert.ok(renewed.max_gap_ms < renewed.ttl_ms, `${renewedAt}: no gap between boundaries may reach the TTL; the longest was ${renewed.max_gap_ms}ms`);
  assert.ok(DIGEST.test(renewed.before) && DIGEST.test(renewed.after), `${renewedAt}: the key's digests must be reported`);
  assert.notEqual(renewed.after, renewed.before, `${renewedAt}: the turn's rows must land`);

  const [stalled, stalledAt] = variant('stalled');
  assert.equal(stalled.refused, true, `${stalledAt}: a run stalled past the TTL must be refused on its next own write`);
  assert.equal(stalled.code, code, `${stalledAt}: the refusal must be ${code}; got ${stalled.code}`);
  assert.ok(Number.isInteger(stalled.ttl_ms) && stalled.stalled_ms > stalled.ttl_ms, `${stalledAt}: the stall must pass the TTL; ${stalled.stalled_ms}ms against ${stalled.ttl_ms}ms`);
  assert.ok(DIGEST.test(stalled.before) && DIGEST.test(stalled.after), `${stalledAt}: the key's digests must be reported`);
  assert.equal(stalled.after, stalled.before, `${stalledAt}: the key must hold exactly what it held before the stalled write`);

  const [retake, retakeAt] = variant('renew-after-retake');
  assert.equal(retake.refused, true, `${retakeAt}: a renewal after the lease was retaken must be refused`);
  assert.equal(retake.code, code, `${retakeAt}: the refusal must be ${code}; got ${retake.code}`);
  assert.ok(DIGEST.test(retake.holder_lease_before) && DIGEST.test(retake.holder_lease_after), `${retakeAt}: the new holder's lease digests must be reported`);
  assert.equal(retake.holder_lease_after, retake.holder_lease_before, `${retakeAt}: the new holder's lease must be unchanged`);
}

// Chained renewal: a child's step renews its ancestors' leases first. Judged
// on run status, provider calls, stored digests and the refusal code.
function judgeChainedRenewal(spec, language, report) {
  const row = spec.chained_renewal;
  const code = spec.lease_lost_code;
  const variant = name => {
    const where = `${language}/${row.id}/${name}`;
    const seen = report?.[name];
    assert.ok(seen && typeof seen === 'object', `${where}: no report`);
    return [seen, where];
  };
  const [chain, chainAt] = variant('chain-completes');
  assert.equal(chain.refused, false, `${chainAt}: a child renewing its ancestors at every step must not be refused; got ${chain.code}`);
  assert.deepEqual([chain.parent_status, chain.child_status], ['completed', 'completed'], `${chainAt}: the parent and the child must both complete; got ${chain.parent_status}, ${chain.child_status}`);
  assert.equal(chain.parent_ttl_ms, row.parent_ttl_s * 1000, `${chainAt}: the parent's TTL must be the contract's ${row.parent_ttl_s}s`);
  assert.deepEqual(chain.child_calls_ms, row.child_calls_s.map(seconds => seconds * 1000), `${chainAt}: the child must make the contract's calls (${row.child_calls_s.join('s, ')}s)`);
  assert.ok(chain.elapsed_ms > chain.parent_ttl_ms, `${chainAt}: the run must outlast the parent's TTL, or the chain is not exercised; ${chain.elapsed_ms}ms against ${chain.parent_ttl_ms}ms`);
  assert.ok(DIGEST.test(chain.before) && DIGEST.test(chain.after), `${chainAt}: the key's digests must be reported`);
  assert.notEqual(chain.after, chain.before, `${chainAt}: the run's rows must land`);
  for (const name of ['parent-retaken', 'parent-lapsed']) {
    const [seen, where] = variant(name);
    assert.equal(seen.refused, true, `${where}: the child's next step must be refused`);
    assert.equal(seen.code, code, `${where}: the refusal must be ${code}; got ${seen.code}`);
    assert.equal(seen.provider_requests, 0, `${where}: no provider call may be made after the parent's lease is lost; made ${seen.provider_requests}`);
    assert.ok(DIGEST.test(seen.before) && DIGEST.test(seen.after), `${where}: the key's digests must be reported`);
    assert.equal(seen.after, seen.before, `${where}: no row may be written`);
    if (name === 'parent-retaken') {
      assert.ok(DIGEST.test(seen.holder_lease_before) && DIGEST.test(seen.holder_lease_after), `${where}: the other worker's lease digests must be reported`);
      assert.equal(seen.holder_lease_after, seen.holder_lease_before, `${where}: the other worker's lease must be kept`);
    }
  }
}

export function judgeLanguage(spec, language, report) {
  assert.ok(report && typeof report === 'object', `${language}: no report`);
  const codeRow = spec.refusal_code;
  const codeAt = `${language}/${codeRow.id}/${codeRow.write}`;
  const emitted = report[codeRow.id];
  assert.ok(emitted && typeof emitted === 'object', `${codeAt}: no report`);
  assert.equal(emitted.code, codeRow.expected.code, `${codeAt}: a lost lease must be refused with exactly ${codeRow.expected.code}; got ${emitted.code}`);
  assert.equal(typeof emitted.native?.class, 'string', `${codeAt}: retain the native refusal`);
  judgeRenewal(spec, language, report[spec.renewal.id]);
  judgeChainedRenewal(spec, language, report[spec.chained_renewal.id]);
  for (const row of spec.rows) {
    for (const write of row.write) judgeFenced(spec, language, row, write, `${language}/${row.id}/${write}`, report[row.id]?.[write]);
    if (row.debit) {
      const where = `${language}/${row.id}/debit`;
      const debit = report[row.id]?.debit;
      assert.ok(debit && typeof debit === 'object', `${where}: no report`);
      assert.equal(debit.reached_fence, true, `${where}: the stale debit never reached the ledger write`);
      assert.equal(debit.refused, row.debit.expected.refused, `${where}: a stale debit lands, because over-counting fails safe`);
      assert.ok(Number.isInteger(debit.spent_b) && Number.isInteger(debit.spent_after), `${where}: the ledger's spent counts must be reported`);
      assert.equal(debit.spent_after - debit.spent_b, row.debit.amount, `${where}: the stale debit must add ${row.debit.amount} to what B left; went ${debit.spent_b} -> ${debit.spent_after}`);
    }
  }
  for (const control of spec.controls) {
    const writes = control.writes ?? [control.write];
    for (const write of writes) {
      const where = `${language}/${control.id}/${write}`;
      const seen = control.writes ? report[control.id]?.[write] : report[control.id];
      assert.ok(seen && typeof seen === 'object', `${where}: no report`);
      const { native, ...observed } = seen;
      if (control.announces) {
        const announces = control.announces[language];
        assert.ok(Array.isArray(announces), `${where}: the events that announce this write are not recorded for ${language}`);
        const announced = (seen.events ?? []).filter(name => announces.includes(name)).length;
        assert.deepEqual({ refused: seen.refused, flag_set: seen.flag_set, announced }, control.expected, `${where}: got ${JSON.stringify(observed)}`);
      } else {
        assert.ok(DIGEST.test(seen.before) && DIGEST.test(seen.after), `${where}: the key's digests must be reported`);
        assert.deepEqual({ refused: seen.refused, landed: seen.after !== seen.before }, control.expected, `${where}: a write outside any run must land; got ${JSON.stringify(observed)}`);
      }
    }
  }
}

// Every language is judged; one failing never hides another's verdict.
export function judgeWriteFence(spec, reports) {
  const verdicts = {};
  for (const language of spec.languages) {
    try {
      judgeLanguage(spec, language, reports[language]);
      verdicts[language] = null;
    } catch (error) {
      verdicts[language] = error;
    }
  }
  return verdicts;
}

export function verdictLines(verdicts) {
  return Object.entries(verdicts).map(([language, error]) => error === null ? `${language}: WRITE-FENCE PASS` : `${language}: WRITE-FENCE FAIL ${String(error.message).split('\n')[0]}`);
}

export function validateWriteFence(spec, reports) {
  const verdicts = judgeWriteFence(spec, reports);
  const failed = Object.values(verdicts).filter(error => error !== null);
  if (failed.length > 0) {
    const error = new Error(`Write-fence oracle: ${failed.length} of ${spec.languages.length} languages failed\n${verdictLines(verdicts).join('\n')}\n\n${failed.map(entry => entry.message).join('\n\n')}`);
    error.verdicts = verdicts;
    throw error;
  }
  return { languages: spec.languages.length, fencedWrites: spec.rows.reduce((sum, row) => sum + row.write.length, 0) * spec.variants.length * spec.languages.length, debits: spec.rows.filter(row => row.debit).length * spec.languages.length, controls: spec.controls.reduce((sum, control) => sum + (control.writes ?? [control.write]).length, 0) * spec.languages.length, refusalCodes: spec.languages.length, renewals: spec.renewal.variants.length * spec.languages.length, chainedRenewals: spec.chained_renewal.variants.length * spec.languages.length };
}

// Canonical JSON for every language's digests: object keys sorted by code
// point at every depth, no whitespace.
export function canonicalJson(value) {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
