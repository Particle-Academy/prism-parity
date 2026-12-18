<?php

declare(strict_types=1);

/**
 * Record the PHP reference's skill-declaration digest for every
 * declaration-digest case, as a run artifact (tools/row-provenance.mjs names
 * the format), by calling the harness's own Thread::declarationDigest.
 *
 *   PRISM_HARNESS_AUTOLOAD=<harness>/vendor/autoload.php php tools/harness-skill-held/record-digest-php.php <artifact.json>
 */
$autoload = getenv('PRISM_HARNESS_AUTOLOAD') ?: '';
if (! is_file($autoload) || ! isset($argv[1])) {
    fwrite(STDERR, "Usage: PRISM_HARNESS_AUTOLOAD=<harness>/vendor/autoload.php php record-digest-php.php <artifact.json>\n");
    exit(3);
}

require $autoload;

use Prism\Harness\Models\Thread;

$spec = json_decode((string) file_get_contents(__DIR__.'/declaration-digest-cases.json'), true, 512, JSON_THROW_ON_ERROR);

$rows = [];
foreach ($spec['cases'] as $entry) {
    $rows[$entry['id']] = Thread::declarationDigest($entry['tools']);
}

$root = dirname($autoload, 2);
$git = static fn (string $args): string => trim((string) shell_exec('git -C '.escapeshellarg($root).' '.$args));
$sha = $git('rev-parse HEAD');
if (preg_match('/^[0-9a-f]{40}$/', $sha) !== 1 || $git('status --porcelain --untracked-files=no -- src') !== '') {
    fwrite(STDERR, "The harness at {$root} must be a clean, identified commit to record from.\n");
    exit(3);
}
file_put_contents($argv[1], json_encode([
    'language' => 'php',
    'recorder' => 'tools/harness-skill-held/record-digest-php.php',
    'repo' => 'particle-academy/prism-harness',
    'sha' => $sha,
    'rows' => $rows,
], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)."\n");
fwrite(STDERR, sprintf("Recorded %d php digest(s) from prism-harness %s.\n", count($rows), $sha));
