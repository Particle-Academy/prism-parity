<?php

declare(strict_types=1);

/**
 * Record the PHP reference's report for every harness-skill-held case, as a
 * run artifact (tools/row-provenance.mjs names the format).
 *
 * Each case runs the REAL runtime in a fresh application (the harness's own
 * test bootstrap: an in-memory database, no network) against core's OpenAI
 * handler over faked HTTP, scripted by the harness's own G360 test support.
 * The skills are this directory's skills/. The executor is built in a fresh
 * process after the park: the mode's skills are reconfigured and every
 * resolved runtime is forgotten. Decisions are recorded with no resume
 * through the session's decision path, as the approval-pairing corpus does.
 *
 *   PRISM_HARNESS_AUTOLOAD=<harness>/vendor/autoload.php php tools/harness-skill-held/record-php.php <artifact.json>
 */
$autoload = getenv('PRISM_HARNESS_AUTOLOAD') ?: '';
if (! is_file($autoload) || ! isset($argv[1])) {
    fwrite(STDERR, "Usage: PRISM_HARNESS_AUTOLOAD=<harness>/vendor/autoload.php php record-php.php <artifact.json>\n");
    exit(3);
}

require $autoload;

use Illuminate\Support\Facades\Http;
use Prism\Harness\AgentRuntime;
use Prism\Harness\Exceptions\RunNotPermitted;
use Prism\Harness\Modes\ModeRegistry;
use Prism\Harness\PrismHarness;
use Prism\Harness\Sessions\Session;
use Prism\Harness\Skills\SkillRegistry;
use Prism\Harness\Subagents\SubagentRunner;
use Prism\Harness\Tools\ToolRegistry;
use Prism\Prism\Tool;
use Prism\Prism\ValueObjects\Messages\AssistantMessage;
use Prism\Prism\ValueObjects\Messages\UserMessage;
use Prism\Prism\ValueObjects\ToolApprovalRequest;
use Prism\Prism\ValueObjects\ToolApprovalResponse;
use Prism\Prism\ValueObjects\ToolCall;
use Tests\Support\G360;

$spec = json_decode((string) file_get_contents(__DIR__.'/skill-held-cases.json'), true, 512, JSON_THROW_ON_ERROR);

function skillHeldSession(): Session
{
    return G360::session();
}

/** A fresh process: nothing a previous run resolved is still in memory. */
function skillHeldFresh(): void
{
    foreach ([ModeRegistry::class, AgentRuntime::class, PrismHarness::class, SubagentRunner::class] as $bound) {
        app()->forgetInstance($bound);
    }
}

/** @return array<string, mixed> */
function runSkillHeldCase(array $entry): array
{
    $app = new class('skill-held') extends Tests\TestCase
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
        G360::reset();
        app()->instance(SkillRegistry::class, new SkillRegistry(__DIR__.'/skills'));
        foreach ([ToolRegistry::class, AgentRuntime::class, PrismHarness::class, SubagentRunner::class] as $bound) {
            app()->forgetInstance($bound);
        }
        config()->set('prism.providers.openai.api_key', 'offline');
        config()->set('prism-harness.agent.provider', 'openai');
        config()->set('prism-harness.agent.model', 'gpt-5');
        config()->set('prism-harness.agent.modes.chat.tools', ['search', 'booking']);
        config()->set('prism-harness.agent.modes.chat.requires_approval', ['booking']);
        $ran = ['search' => 0, 'booking' => 0];
        foreach (array_keys($ran) as $name) {
            app(ToolRegistry::class)->register((new Tool)->as($name)->for('The '.$name.' tool.')->withStringParameter('query', 'Query')
                ->using(function (string $query) use (&$ran, $name): string {
                    $ran[$name]++;

                    return $name.' done';
                }));
        }

        foreach ($entry['steps'] as $step) {
            G360::calls($step);
        }
        for ($i = 0; $i < 8; $i++) {
            G360::text('Done.');
        }

        if ($entry['host_step']) {
            config()->set('prism-harness.agent.modes.chat.skills', $entry['executor_skills']);
            skillHeldSession()->thread()->record([new UserMessage('q'), new AssistantMessage('', [new ToolCall('hb', 'booking', ['query' => 'Rome'], 'hb')], [],
                [new ToolApprovalRequest('apr_hb', 'hb')])]);
        } else {
            config()->set('prism-harness.agent.modes.chat.skills', $entry['parker_skills']);
            skillHeldSession()->send('go');
        }

        // The executor, in a fresh process.
        config()->set('prism-harness.agent.modes.chat.skills', $entry['executor_skills']);
        skillHeldFresh();
        $decisionRefusals = [];
        $resumeRefusals = [];
        $pending = skillHeldSession()->thread()->pendingApprovalIds();
        $session = skillHeldSession();
        if ($pending !== []) {
            try {
                (fn () => $this->recordDecisions(array_map(fn (string $id): ToolApprovalResponse => new ToolApprovalResponse($id, true), $pending)))->call($session);
            } catch (RunNotPermitted $refused) {
                $decisionRefusals[] = $refused->code();
            }
        }
        skillHeldFresh();
        try {
            skillHeldSession()->send('');
        } catch (RunNotPermitted $refused) {
            $resumeRefusals[] = $refused->code();
        }

        $offered = [];
        foreach (Http::recorded()->keys() as $index) {
            $offered[] = in_array('booking', G360::offered($index), true);
        }
        $results = [];
        foreach (skillHeldSession()->thread()->storedMessages()->orderBy('position')->get() as $row) {
            foreach ($row->type === 'tool_result' ? ($row->payload['tool_results'] ?? []) : [] as $result) {
                if (($result['tool_name'] ?? null) === 'booking') {
                    $results[] = $result['result'];
                }
            }
        }

        return [
            'offered' => $offered,
            'ran' => $ran['booking'],
            'results' => $results,
            'decision_refusals' => $decisionRefusals,
            'resume_refusals' => $resumeRefusals,
            'pending' => count(skillHeldSession()->thread()->pendingApprovalIds()),
        ];
    } finally {
        $app->close();
    }
}

$rows = [];
foreach ($spec['cases'] as $entry) {
    try {
        $rows[$entry['id']] = runSkillHeldCase($entry);
    } catch (Throwable $failure) {
        fwrite(STDERR, "{$entry['id']}: ".$failure::class.': '.$failure->getMessage()."\n");
        exit(2);
    }
}

$root = dirname($autoload, 2);
$git = static fn (string $dir, string $args): string => trim((string) shell_exec('git -C '.escapeshellarg($dir).' '.$args));
$sha = $git($root, 'rev-parse HEAD');
$dirty = $git($root, 'status --porcelain --untracked-files=no -- src');
$coreSha = '';
$installed = json_decode((string) file_get_contents($root.'/vendor/composer/installed.json'), true);
foreach ($installed['packages'] ?? $installed as $package) {
    if (($package['name'] ?? null) === 'particle-academy/prism') {
        $coreSha = (string) ($package['source']['reference'] ?? $package['dist']['reference'] ?? '');
    }
}
if (preg_match('/^[0-9a-f]{40}$/', $sha) !== 1 || $dirty !== '' || preg_match('/^[0-9a-f]{40}$/', $coreSha) !== 1) {
    fwrite(STDERR, "The harness at {$root} and its core must be clean, identified commits to record from.\n");
    exit(3);
}
file_put_contents($argv[1], json_encode([
    'language' => 'php',
    'recorder' => 'tools/harness-skill-held/record-php.php',
    'repo' => 'particle-academy/prism-harness',
    'sha' => $sha,
    'dependencies' => ['particle-academy/prism' => $coreSha],
    'rows' => $rows,
], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)."\n");
fwrite(STDERR, sprintf("Recorded %d php case(s) from prism-harness %s with core %s.\n", count($rows), $sha, $coreSha));
