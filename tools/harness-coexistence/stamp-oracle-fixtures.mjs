#!/usr/bin/env node
// Stamp the oracle fixtures with the case contract they were recorded against.
// Run it ONLY after re-recording every fixture in fixtures/ with this commit's
// runners: the stamp is what coexistence-oracle.test.mjs checks, and stamping
// stale fixtures would make that check say something false.
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const digest = text => 'sha256:' + createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
const read = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
const names = fs.readdirSync(new URL('./fixtures/', import.meta.url)).filter(name => /^oracle-.*\.jsonl?$/.test(name) && name !== 'oracle-fixtures.json').sort();
const stamp = { cases: digest(read('./coexistence-cases.json')), fixtures: Object.fromEntries(names.map(name => [name, digest(read('./fixtures/' + name))])) };
fs.writeFileSync(new URL('./fixtures/oracle-fixtures.json', import.meta.url), JSON.stringify(stamp, null, 2) + '\n');
console.log(JSON.stringify(stamp));
