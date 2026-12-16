import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// The script reads its lockfile from beside itself, so each case gets a private
// copy of it with a lock written for that case.
const script = fileURLToPath(new URL('./factcheck.mjs', import.meta.url));

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};

// `recorded` is the version the lock holds; the repo is at a different one.
function run({ tagged, published, readme = '', recordedCensus = {}, strict = true }) {
  const root = mkdtempSync(join(tmpdir(), 'factcheck-'));
  try {
    const parity = join(root, 'parity');
    mkdirSync(join(parity, 'tools'), { recursive: true });
    copyFileSync(script, join(parity, 'tools', 'factcheck.mjs'));

    const repo = join(root, 'demo');
    mkdirSync(repo);
    writeFileSync(join(repo, 'composer.json'), JSON.stringify({ name: 'particle-academy/demo' }));
    writeFileSync(join(repo, 'README.md'), readme);
    git(repo, 'init', '-q');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'one');
    if (tagged) git(repo, 'tag', 'v2.0.0');

    writeFileSync(
      join(parity, 'tools', 'factcheck.lock.json'),
      JSON.stringify({ contract: '1.0', packages: { 'particle-academy/demo': { published } }, repos: { demo: { version: tagged ? 'v1.0.0' : 'deadbee', census: recordedCensus } } }),
    );

    const r = spawnSync(process.execPath, [join(parity, 'tools', 'factcheck.mjs'), '--repo', repo, '--json', ...(strict ? ['--strict'] : [])], { encoding: 'utf8' });
    return JSON.parse(r.stdout);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const stale = (out) => out.findings.filter((f) => f.kind === 'staleness');

test('an untagged, unpublished repo with SHA drift produces no staleness finding', () => {
  const out = run({ tagged: false, published: false });
  assert.deepEqual(stale(out), []);
  assert.equal(out.ok, true);
});

test('a tagged repo with drift still errors under --strict, even when unpublished', () => {
  for (const published of [true, false]) {
    const out = run({ tagged: true, published });
    assert.equal(stale(out).length, 1);
    assert.equal(stale(out)[0].severity, 'error');
    assert.equal(out.ok, false);
  }
});

test('an untagged repo marked published still errors, so forgetting a tag is no escape', () => {
  const out = run({ tagged: false, published: true });
  assert.equal(stale(out).length, 1);
  assert.equal(stale(out)[0].severity, 'error');
  assert.equal(out.ok, false);
});

test('the census blind-check still fires for the exempt repo', () => {
  const out = run({ tagged: false, published: false, recordedCensus: { link: 3 } });
  assert.deepEqual(stale(out), []);
  const blind = out.findings.filter((f) => f.kind === 'blind-check');
  assert.equal(blind.length, 1);
  assert.equal(blind[0].severity, 'error');
  assert.equal(out.ok, false);
});
