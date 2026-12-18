<?php

declare(strict_types=1);

/**
 * Record the PHP reference's report for every harness-unsendable-results
 * case, as a run artifact (tools/row-provenance.mjs names the format).
 *
 * Each case runs the REAL runtime in a fresh application (the harness's own
 * test bootstrap: an in-memory database, no network) against core's Anthropic
 * handler over faked HTTP. The model's first step calls `alpha` then `beta`,
 * both gated by mode; both approvals are decided approved in one decide(),
 * which resumes; then one more turn is sent. alpha returns "a-ok"; beta
 * returns the case's value. Reported: the text each call's stored result
 * holds, the text each call's result is sent with in every later model
 * request, whether the run finished, and how many times each tool ran.
 *
 *   PRISM_HARNESS_AUTOLOAD=<harness>/vendor/autoload.php php tools/harness-unsendable-results/record-php.php <artifact.json>
 */
$autoload = getenv('PRISM_HARNESS_AUTOLOAD') ?: '';
if (! is_file($autoload) || ! isset($argv[1])) {
    fwrite(STDERR, "Usage: PRISM_HARNESS_AUTOLOAD=<harness>/vendor/autoload.php php record-php.php <artifact.json>\n");
    exit(3);
}

require $autoload;

use Illuminate\Support\Facades\Http;
use Prism\Harness\PrismHarness;
use Prism\Harness\Tools\ToolRegistry;
use Prism\Prism\Tool;
use Prism\Prism\ValueObjects\Artifact;
use Prism\Prism\ValueObjects\ToolApprovalRequest;
use Prism\Prism\ValueObjects\ToolApprovalResponse;
use Prism\Prism\ValueObjects\ToolOutput;

$spec = json_decode((string) file_get_contents(__DIR__.'/unsendable-results-cases.json'), true, 512, JSON_THROW_ON_ERROR);

/** beta's return value for a case kind, as PHP holds such a value. */
function betaReturns(string $kind): mixed
{
    return match ($kind) {
        'not_utf8_text' => "bad \xB1\x31",
        'resource' => new ToolOutput('bad', [new Artifact('d', 'text/plain', ['r' => fopen('php://memory', 'r')])]),
        'self_reference' => (static function (): ToolOutput {
            $metadata = ['x' => 1];
            $metadata['self'] = &$metadata;

            return new ToolOutput('bad', [new Artifact('d', 'text/plain', $metadata)]);
        })(),
        'void' => null,
        default => throw new RuntimeException("No PHP value for kind {$kind}."),
    };
}

/** @return array<string, mixed> */
function runCase(array $entry): array
{
    $app = new class('unsendable') extends Tests\TestCase
    {
        public function open(): void
        {
            $this->setUp();
        }

        public function close(): void
        {
            $this->callBeforeApplicationDestroyedCallbacks();
            Illuminate\Support\Facades\Facade::clearResolvedInstances();
            $this->app?->flush();
            $this->app = null;
        }
    };
    $app->open();
    try {
        config()->set('prism.providers.anthropic.api_key', 'offline');
        config()->set('prism-harness.agent.provider', 'anthropic');
        config()->set('prism-harness.agent.model', 'claude-sonnet-5-5');
        config()->set('prism-harness.agent.modes.chat.tools', ['alpha', 'beta']);
        config()->set('prism-harness.agent.modes.chat.requires_approval', ['alpha', 'beta']);
        $ran = ['alpha' => 0, 'beta' => 0];
        app(ToolRegistry::class)->registerMany([
            (new Tool)->as('alpha')->for('A')->withStringParameter('q', 'Q')->using(function (string $q) use (&$ran): string {
                $ran['alpha']++;

                return 'a-ok';
            }),
            (new Tool)->as('beta')->for('B')->withStringParameter('q', 'Q')->using(function (string $q) use (&$ran, $entry): mixed {
                $ran['beta']++;

                return betaReturns($entry['b_returns']);
            }),
        ]);
        $reply = static fn (array $content, string $stop): string => (string) json_encode(['id' => 'msg', 'type' => 'message', 'role' => 'assistant',
            'model' => 'claude-sonnet-5-5', 'content' => $content, 'stop_reason' => $stop, 'stop_sequence' => null, 'usage' => ['input_tokens' => 1, 'output_tokens' => 1]]);
        Http::fakeSequence()
            ->push($reply([['type' => 'tool_use', 'id' => 'call_a', 'name' => 'alpha', 'input' => ['q' => 'a']], ['type' => 'tool_use', 'id' => 'call_b', 'name' => 'beta', 'input' => ['q' => 'b']]], 'tool_use'))
            ->push($reply([['type' => 'text', 'text' => 'Done.']], 'end_turn'))
            ->push($reply([['type' => 'text', 'text' => 'Noted.']], 'end_turn'));
        $session = static fn () => app(PrismHarness::class)->for(Tests\Fixtures\Participant::query()->firstOrCreate(['name' => 'Ada']))->session('chat');

        $pending = $session()->send('go')->pendingApprovals();
        $finished = false;
        try {
            $finished = $session()->decide(array_map(static fn (ToolApprovalRequest $request): ToolApprovalResponse => new ToolApprovalResponse($request->approvalId, true), $pending))?->text() === 'Done.';
            $session()->send('Thanks.');
        } catch (Throwable) {
            $finished = false;
        }

        $stored = ['a' => null, 'b' => null];
        foreach ($session()->thread()->storedMessages()->orderBy('position')->get() as $row) {
            foreach ($row->type === 'tool_result' ? ($row->payload['tool_results'] ?? []) : [] as $result) {
                $key = ['call_a' => 'a', 'call_b' => 'b'][$result['tool_call_id']] ?? null;
                if ($key !== null && $stored[$key] === null) {
                    $stored[$key] = $result['result'];
                }
            }
        }
        $sent = [];
        foreach (Http::recorded() as $index => [$request]) {
            if ($index === 0) {
                continue;
            }
            $texts = ['a' => null, 'b' => null];
            foreach (json_decode((string) $request->body(), true)['messages'] ?? [] as $message) {
                foreach (is_array($message['content']) ? $message['content'] : [] as $block) {
                    if (($block['type'] ?? null) === 'tool_result') {
                        $key = ['call_a' => 'a', 'call_b' => 'b'][$block['tool_use_id']] ?? null;
                        if ($key !== null) {
                            $texts[$key] = is_string($block['content']) ? $block['content'] : json_encode($block['content']);
                        }
                    }
                }
            }
            $sent[] = $texts;
        }

        return ['stored' => $stored, 'sent' => $sent, 'finished' => $finished, 'ran' => $ran];
    } finally {
        $app->close();
    }
}

$rows = [];
foreach ($spec['cases'] as $entry) {
    if (isset($entry['skip']['php'])) {
        continue;
    }
    try {
        $rows[$entry['id']] = runCase($entry);
    } catch (Throwable $failure) {
        fwrite(STDERR, "{$entry['id']}: ".$failure::class.': '.$failure->getMessage()."\n");
        exit(2);
    }
}

$root = dirname($autoload, 2);
$git = static fn (string $dir, string $args): string => trim((string) shell_exec('git -C '.escapeshellarg($dir).' '.$args));
$sha = $git($root, 'rev-parse HEAD');
$dirty = $git($root, 'status --porcelain --untracked-files=no -- src');
$core = realpath($root.'/vendor/particle-academy/prism') ?: '';
$coreSha = is_dir($core.'/.git') || is_file($core.'/.git') ? $git($core, 'rev-parse HEAD') : '';
$installed = json_decode((string) file_get_contents($root.'/vendor/composer/installed.json'), true);
foreach ($installed['packages'] ?? $installed as $package) {
    if (($package['name'] ?? null) === 'particle-academy/prism' && $coreSha === '') {
        $coreSha = (string) ($package['source']['reference'] ?? '');
    }
}
if (preg_match('/^[0-9a-f]{40}$/', $sha) !== 1 || $dirty !== '' || preg_match('/^[0-9a-f]{40}$/', $coreSha) !== 1) {
    fwrite(STDERR, "The harness at {$root} and its core must be clean, identified commits to record from.\n");
    exit(3);
}
file_put_contents($argv[1], json_encode([
    'language' => 'php',
    'recorder' => 'tools/harness-unsendable-results/record-php.php',
    'repo' => 'particle-academy/prism-harness',
    'sha' => $sha,
    'dependencies' => ['particle-academy/prism' => $coreSha],
    'rows' => $rows,
], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)."\n");
fwrite(STDERR, sprintf("Recorded %d php case(s) from prism-harness %s with core %s.\n", count($rows), $sha, $coreSha));
