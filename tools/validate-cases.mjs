#!/usr/bin/env node
// G-73: a schema that nothing reads is no gate. Fail on every invalid document.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@particle-academy/fancy-schema';
import { failureUsageCaseFailures } from './streaming/failure-usage.mjs';
import { providerConfigurationFailures } from './provider-configuration/contract.mjs';
import { mcpBehaviorFailures } from './mcp-behavior/contract.mjs';
import { satellitePolicyFailures } from './satellite-policy/contract.mjs';
import { credentialScopeFailures } from './credential-scope/contract.mjs';
import { perCallUrlGuardFailures } from './per-call-url-guard/contract.mjs';
import { crossOriginRedirectFailures } from './cross-origin-redirect/contract.mjs';
import { approvalPairingFailures } from './approval-pairing/contract.mjs';
import { EXPECTED_ONLY, authoredColumnFailures } from './authored-columns.mjs';
import { threadRowsFailures, unrecordedRows } from './thread-rows/contract.mjs';

const repository = dirname(dirname(fileURLToPath(import.meta.url)));

export function validateCases(root = repository) {
  const check = compile(JSON.parse(readFileSync(join(root, 'schema/cases.schema.json'), 'utf8')));
  const suites = readdirSync(join(root, 'suites'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  if (suites.length === 0) throw new Error('No suite documents found');
  let failures = 0;
  for (const suite of suites) {
    try {
      const text = readFileSync(join(root, 'suites', suite, 'cases.json'), 'utf8');
      const document = JSON.parse(text);
      const { valid: schemaValid, errors } = check(document);
      const semantic = suite === 'stream-failure-usage' ? failureUsageCaseFailures(document)
        : suite === 'provider-configuration' ? providerConfigurationFailures(document)
          : suite === 'mcp-behavior' ? mcpBehaviorFailures(document)
            : suite === 'satellite-policy' ? satellitePolicyFailures(document)
              : suite === 'credential-scope' ? credentialScopeFailures(document)
                : suite === 'per-call-url-guard' ? perCallUrlGuardFailures(document)
                  : suite === 'cross-origin-redirect' ? crossOriginRedirectFailures(document)
                    : suite === 'harness-approval-pairing' ? approvalPairingFailures(document)
                      : suite === 'harness-thread-rows' ? threadRowsFailures(text)
                      : EXPECTED_ONLY.has(suite) ? authoredColumnFailures(document) : [];
      const valid = schemaValid && semantic.length === 0;
      // A row a language has not recorded is named, with its reason, never passed over in silence.
      if (suite === 'harness-thread-rows') for (const { id, language, reason } of unrecordedRows()) console.log(`    not recorded — ${id}/${language}: ${reason}`);
      if (valid) console.log(`  ok — ${suite}`);
      else {
        failures++;
        for (const error of errors) {
          console.error(`  FAIL — ${suite} ${error.instancePath || '/'}: ${error.message}`);
        }
        for (const problem of semantic) console.error(`  FAIL — ${suite}: ${problem}`);
      }
    } catch (error) {
      failures++;
      console.error(`  FAIL — ${suite} /: ${error.message}`);
    }
  }
  console.log(`Cases schema: ${suites.length - failures}/${suites.length} documents valid`);
  return failures === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    // Alternate root lets the standing self-test exercise the actual CLI on copies.
    if (process.argv.length > 3) throw new Error('Usage: node tools/validate-cases.mjs [root]');
    process.exitCode = validateCases(process.argv[2] ? resolve(process.argv[2]) : repository);
  } catch (error) {
    console.error(`Cases schema: FAIL — ${error.message}`);
    process.exitCode = 1;
  }
}
