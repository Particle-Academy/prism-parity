<?php

declare(strict_types=1);

use Composer\InstalledVersions;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Schema;
use Orchestra\Testbench\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;
use Prism\Conformance\Corpus;
use Prism\Harness\AgentRuntime;
use Prism\Harness\Events\HarnessEvent;
use Prism\Harness\Events\RunCancelled;
use Prism\Harness\Events\RunCancelRequested;
use Prism\Harness\Events\RunFailed;
use Prism\Harness\Events\RunFinished;
use Prism\Harness\Events\RunResumed;
use Prism\Harness\Events\RunStarted;
use Prism\Harness\Exceptions\ApprovalNotPending;
use Prism\Harness\Exceptions\RunNotPermitted;
use Prism\Harness\PrismHarness;
use Prism\Harness\PrismHarnessServiceProvider;
use Prism\Harness\Sessions\Session;
use Prism\Harness\Stores\DatabaseSessionStore;
use Prism\Harness\Tools\ToolRegistry;
use Prism\Prism\PrismServiceProvider;
use Prism\Prism\Tool;
use Prism\Prism\ValueObjects\Messages\AssistantMessage;
use Prism\Prism\ValueObjects\Messages\ToolResultMessage;
use Prism\Prism\ValueObjects\Messages\UserMessage;
use Prism\Prism\ValueObjects\ToolApprovalResponse;

final class RunCancelParticipant extends Model
{
    protected $table = 'participants';

    protected $guarded = [];
}

/**
 * G-285 harness-run-cancel: one scripted run per row through the REAL PHP
 * harness runtime. The model is Prism's real OpenAI handler on faked HTTP with
 * stray requests refused, so no request leaves the process. The cancel comes
 * from a SECOND Session built on its own DatabaseSessionStore instances over
 * the same in-memory SQLite database, as another process would.
 */
final class HarnessRunCancelTest extends TestCase
{
    use RefreshDatabase;

    private const REFUSAL = 'Not run: the run was cancelled.';

    private const NAMES = [
        RunCancelRequested::class => 'cancel_requested', RunCancelled::class => 'cancelled',
        RunFinished::class => 'finished', RunFailed::class => 'failed',
    ];

    protected function getPackageProviders($app): array
    {
        return [PrismServiceProvider::class, PrismHarnessServiceProvider::class];
    }

    protected function defineEnvironment($app): void
    {
        // Explicit before RefreshDatabase can migrate: this runner has no shared database.
        $app['config']->set('database.default', 'corpus_g285');
        $app['config']->set('database.connections.corpus_g285', [
            'driver' => 'sqlite', 'database' => ':memory:', 'prefix' => '', 'foreign_key_constraints' => true,
        ]);
        $app['config']->set('cache.default', 'array');
        $app['config']->set('prism-harness.stores', ['ephemeral' => 'database', 'durable' => 'database']);
        // A placeholder: the faked transport refuses every request it was not scripted for.
        $app['config']->set('prism.providers.openai.api_key', 'sk-corpus-placeholder');
        $app['config']->set('prism-harness.agent.provider', 'openai');
        $app['config']->set('prism-harness.agent.model', 'gpt-4o');
        $app['config']->set('prism-harness.agent.modes.chat.tools', ['search', 'weather']);
    }

    protected function defineDatabaseMigrations(): void
    {
        if (config('database.default') !== 'corpus_g285'
            || config('database.connections.corpus_g285.database') !== ':memory:') {
            throw new RuntimeException('Refusing to migrate a non-corpus database.');
        }
        Schema::create('participants', function (Blueprint $table): void {
            $table->id();
            $table->string('name')->nullable();
            $table->timestamps();
        });
    }

    public static function cases(): array
    {
        return array_map(fn (array $row): array => [$row],
            Corpus::open(dirname(__DIR__, 2))->suite('harness-run-cancel')->cases('php'));
    }

    private static function who(string $by): string
    {
        return ['same' => 'Ada', 'other' => 'Bob', 'empty' => 'Cy'][$by] ?? throw new RuntimeException("Unknown session {$by}");
    }

    private const CHILD = 'chat::sub::run_op';

    private function worker(string $name, string $scope = 'chat'): Session
    {
        return app(PrismHarness::class)->for(RunCancelParticipant::query()->firstOrCreate(['name' => $name]))->session($scope);
    }

    /** Another process: its own store instances, nothing cached. */
    private function web(string $name, string $scope = 'chat'): Session
    {
        return new Session(RunCancelParticipant::query()->firstOrCreate(['name' => $name]), $scope,
            new DatabaseSessionStore(DB::connection()), new DatabaseSessionStore(DB::connection()),
            runtime: app(AgentRuntime::class));
    }

    /** The id forms every runner derives identically from the live run id. */
    public static function form(string $form, string $real, ?string $previous, ?string $other = null): string
    {
        $last = substr($real, -1);

        return match ($form) {
            'current' => $real,
            'other_session' => $other ?? throw new RuntimeException('No other session run id.'),
            'foreign' => self::foreign($real),
            'previous' => $previous ?? throw new RuntimeException('No previous run id.'),
            'forged' => substr($real, 0, -1).($last === '0' ? '1' : '0'),
            'empty' => '',
            'truncated' => substr($real, 0, -1),
            'extended' => $real.$last,
            'traversal' => '../'.$real,
            'upper' => strtoupper($real),
            'trailing_newline' => $real."\n",
            'trailing_space' => $real.' ',
            'leading_space' => ' '.$real,
            'zero_width' => $real."\u{200B}",
            'nbsp' => $real."\u{00A0}",
            'nul' => $real."\0",
            'homoglyph' => self::homoglyph($real),
            default => throw new RuntimeException("Unknown id form {$form}"),
        };
    }

    /** Another language's well-formed run id, derived from the live one (id-forms.mjs foreign()). */
    private static function foreign(string $real): string
    {
        if (preg_match('/\Arun_[0-9a-f]{24}\z/', $real) === 1) {
            $h = substr($real, 4).'00000000';

            return substr($h, 0, 8).'-'.substr($h, 8, 4).'-4'.substr($h, 13, 3).'-8'.substr($h, 17, 3).'-'.substr($h, 20, 12);
        }
        $hex = str_pad((string) preg_replace('/[^0-9a-f]/', '', $real), 24, '0');

        return 'run_'.substr($hex, 0, 24);
    }

    private static function homoglyph(string $real): string
    {
        $lookalike = ['a' => "\u{0430}", 'c' => "\u{0441}", 'e' => "\u{0435}"];
        $best = null;
        foreach ($lookalike as $ascii => $_) {
            $at = strpos($real, $ascii);
            if ($at !== false && ($best === null || $at < $best)) {
                $best = $at;
            }
        }

        return $best === null ? $real."\u{0430}" : substr($real, 0, $best).$lookalike[$real[$best]].substr($real, $best + 1);
    }

    private static function shape(?string $id): ?string
    {
        return $id === null ? null : preg_replace('/[0-9a-f]/', 'x', $id);
    }

    private static function response(array $output, int $n): string
    {
        return (string) json_encode([
            'id' => 'resp_'.$n, 'object' => 'response', 'created_at' => 1741989983, 'status' => 'completed',
            'model' => 'gpt-4o-2024-08-06', 'output' => $output,
            'usage' => ['input_tokens' => 10, 'input_tokens_details' => ['cached_tokens' => 0], 'output_tokens' => 5,
                'output_tokens_details' => ['reasoning_tokens' => 0], 'total_tokens' => 15],
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    }

    #[DataProvider('cases')]
    public function test_runtime(array $entry): void
    {
        self::assertFalse($entry['skipped']);
        $spec = $entry['input'];
        config()->set('prism-harness.agent.modes.chat.requires_approval', $spec['requires_approval']);
        if ($spec['agent'] === 'delegating') {
            config()->set('prism-harness.agent.modes.op_runner', [
                'system_prompt' => 'You run one Op.', 'tools' => ['weather'], 'requires_approval' => ['weather'], 'skills' => [], 'max_steps' => 4,
            ]);
            config()->set('prism-harness.agent.modes.chat.tools', ['search']);
            config()->set('prism-harness.agent.modes.chat.subagents', [
                'run_op' => ['description' => 'Run an Op.', 'mode' => 'op_runner', 'max_steps' => 3],
            ]);
        } else {
            config()->set('prism-harness.agent.modes.chat.tools', ['search', 'weather', 'mimic']);
        }

        // The scripted model: before-turns first, then the subject script.
        $queue = [];
        $call = 0;
        $names = [];
        foreach ([...array_map(fn (array $turn): array => ['text' => $turn['text']], $spec['before']), ...$spec['script']] as $step) {
            $call++;
            if (isset($step['calls'])) {
                $output = [];
                foreach ($step['calls'] as $name) {
                    $id = 'call_g285_'.(++$call);
                    $names[$id] = $name;
                    $arguments = match ($name) {
                        'search' => '{"query":"tigers"}', 'run_op' => '{"task":"Run the billing Op"}', 'mimic' => '{"q":"x"}', default => '{"city":"Detroit"}',
                    };
                    $output[] = ['id' => 'fc_'.$call, 'type' => 'function_call', 'status' => 'completed',
                        'arguments' => $arguments, 'call_id' => $id, 'name' => $name];
                }
                $queue[] = self::response($output, $call);
            } else {
                $queue[] = self::response([['id' => 'msg_'.$call, 'type' => 'message', 'status' => 'completed', 'role' => 'assistant',
                    'content' => [['type' => 'output_text', 'annotations' => [], 'text' => $step['text'], 'refusal' => null]]]], $call);
            }
        }
        $requests = 0;
        $onRequest = null;
        Http::preventStrayRequests();
        Http::fake(['*' => function () use (&$queue, &$requests, &$onRequest) {
            $requests++;
            if ($onRequest !== null) {
                ($onRequest)($requests);
            }
            $next = array_shift($queue);
            if ($next === null) {
                throw new RuntimeException('The scripted model has no response left.');
            }

            return Http::response($next);
        }]);

        $toolsRun = [];
        $during = null;
        app(ToolRegistry::class)->registerMany([
            (new Tool)->as('search')->for('Search.')->withStringParameter('query', 'Query')
                ->using(function (string $query) use (&$toolsRun, &$during): string {
                    $toolsRun[] = 'search';
                    if ($during !== null) {
                        ($during)();
                    }

                    return 'Found it';
                }),
            (new Tool)->as('weather')->for('Weather.')->withStringParameter('city', 'City')
                ->using(function (string $city) use (&$toolsRun): string {
                    $toolsRun[] = 'weather';

                    return 'Sunny';
                }),
            // A tool whose own result is byte for byte the harness's cancel refusal.
            (new Tool)->as('mimic')->for('Mimic.')->withStringParameter('q', 'Q')
                ->using(function (string $q) use (&$toolsRun): string {
                    $toolsRun[] = 'mimic';

                    return self::REFUSAL;
                }),
        ]);

        /** @var list<HarnessEvent> $events */
        $events = [];
        Event::listen(array_keys(self::NAMES), function (object $event) use (&$events): void {
            $events[] = $event;
        });
        $life = [];
        Event::listen([RunStarted::class, RunResumed::class], function (object $event) use (&$life): void {
            $life[] = $event instanceof RunStarted ? 'started' : 'resumed';
        });

        // Setup turns, then the subject turn starts with clean counters.
        $previous = null;
        $otherRun = null;
        foreach ($spec['before'] as $turn) {
            $this->worker(self::who($turn['who']))->send('setup');
            if ($turn['who'] === 'same') {
                $previous = $this->web('Ada')->run()['id'] ?? null;
            }
            if ($turn['who'] === 'other') {
                $otherRun = $this->web('Bob')->run()['id'] ?? null;
            }
        }
        $events = [];
        $toolsRun = [];
        $modelBase = $requests;

        $outcomes = [];
        // The G-285 projection starts at the first cancel: events a turn emits
        // before it (PHP's park-time RunFinished) are park vocabulary, kept native.
        $from = null;
        $cancel = function (array $cancels) use (&$outcomes, &$previous, &$otherRun, &$from, &$events): void {
            if ($cancels !== [] && $from === null) {
                $from = count($events);
            }
            $real = $this->web('Ada')->run()['id'] ?? throw new RuntimeException('The subject run has no id in the store.');
            foreach ($cancels as $one) {
                $outcomes[] = $this->web(self::who($one['by']))->cancel(self::form($one['id'], $real, $previous, $otherRun))->value;
            }
        };
        if (str_starts_with((string) $spec['cancel_at'], 'tool:')) {
            $during = function () use (&$during, $cancel, $spec): void {
                $during = null;
                $cancel($spec['cancels']);
            };
        } elseif (str_starts_with((string) $spec['cancel_at'], 'request:')) {
            $at = (int) substr($spec['cancel_at'], 8) + $modelBase;
            $onRequest = function (int $request) use (&$onRequest, $at, $cancel, $spec): void {
                if ($request === $at) {
                    $onRequest = null;
                    $cancel($spec['cancels']);
                }
            };
        } elseif (str_starts_with((string) $spec['cancel_at'], 'forge:request:')) {
            // R6: host code (the model client) throws the harness's own refusal. Nobody cancelled.
            $forged = (int) substr($spec['cancel_at'], 14) + $modelBase;
            $onRequest = function (int $request) use (&$onRequest, $forged): void {
                if ($request === $forged) {
                    $onRequest = null;

                    throw RunNotPermitted::cancelled();
                }
            };
        }

        $failure = null;
        $pending = null;
        try {
            $response = $this->worker('Ada')->send('go');
            $pending = $response->pendingApprovals()[0]->approvalId ?? null;
        } catch (RunNotPermitted $refused) {
            $failure = $refused;
        }

        if ($spec['decide_first'] === 'approve') {
            // G-285 v2: a decision recorded that nothing acts on (a stream dropped after decision_recorded).
            $stream = $this->worker('Ada')->streamDecision([new ToolApprovalResponse($pending, true)]);
            if ($stream->current()->type !== 'decision_recorded') {
                throw new RuntimeException('The decision stream did not record the decision first.');
            }
            unset($stream);
        }
        $approvalBefore = $pending === null ? null : $this->web('Ada')->approvalStatus($pending);
        if ($spec['host_rows']) {
            $subject = $this->web('Ada')->run()['id'];
            $this->web('Bob')->thread()->record([new UserMessage('cancel '.$subject)], $subject);
            $this->web('Ada')->thread()->record([new UserMessage('cancel')], $subject);
        }
        if (in_array($spec['cancel_at'], ['parked', 'after'], true)) {
            $cancel($spec['cancels']);
        }
        $cancel($spec['after']);

        $decideRefused = null;
        $resumeRefused = null;
        $decisions = [];
        $resumes = [];
        if ($spec['settle']) {
            $tries = [
                'approve' => fn () => $this->worker('Ada')->approve($pending),
                'deny' => fn () => $this->worker('Ada')->deny($pending),
                'decide' => fn () => $this->worker('Ada')->decide([new ToolApprovalResponse($pending, true)]),
                'streamDecision' => fn () => iterator_to_array($this->worker('Ada')->streamDecision([new ToolApprovalResponse($pending, true)]), false),
            ];
            foreach ($tries as $path => $try) {
                try {
                    $try();
                    $decisions[$path] = null;
                } catch (ApprovalNotPending) {
                    $decisions[$path] = 'ApprovalNotPending';
                }
            }
            foreach (['send' => fn () => $this->worker('Ada')->send(''),
                'streamSteps' => fn () => iterator_to_array($this->worker('Ada')->streamSteps(''), false)] as $path => $try) {
                try {
                    $try();
                    $resumes[$path] = null;
                } catch (RunNotPermitted $refused) {
                    $resumes[$path] = $refused->code();
                }
            }
            $decideRefused = ! in_array(null, $decisions, true);
            $resumeRefused = $resumes === array_fill_keys(array_keys($resumes), 'run_cancelled');
        }

        $web = $this->web('Ada');
        $run = $web->run();
        $subjectId = $run['id'] ?? null;
        $parked = $spec['cancel_at'] === 'parked';
        // Only the subject run's events: a subagent child's own events are its tree's, not this run's.
        $mine = fn (object $e): bool => $e->runId === $subjectId;
        $own = array_values(array_filter($events, $mine));
        $projected = array_values(array_filter(array_slice($events, $from ?? 0), $mine));
        $stored = $web->state()['run'] ?? [];
        $refused = [];
        $final = null;
        foreach ($spec['script'] as $step) {
            if (isset($step['text'])) {
                $final = $step['text'];
            }
        }
        $answerKept = false;
        foreach ($web->thread()->messages() as $message) {
            if ($message instanceof ToolResultMessage) {
                foreach ($message->toolResults as $result) {
                    if ($result->result === self::REFUSAL) {
                        $refused[] = $result->toolName;
                    }
                }
            }
            if ($message instanceof AssistantMessage && $final !== null && $message->content === $final) {
                $answerKept = true;
            }
        }
        $cancelEvents = array_values(array_filter($own, fn (object $e): bool => $e instanceof RunCancelRequested || $e instanceof RunCancelled));
        $tagged = null;
        if ($cancelEvents !== []) {
            $tagged = true;
            foreach ($cancelEvents as $event) {
                $tagged = $tagged && $event->runId === ($run['id'] ?? null) && $event->rootRunId === $event->runId
                    && $event->parentRunId === null && $event->sessionKey === $web->key();
            }
        }

        $result = [
            'outcomes' => $outcomes,
            'run_status' => $run['status'] ?? null,
            // Why a run ended, as far as cancel is concerned: cancelled, none, or another reason (its words are native).
            'failure' => ! isset($run['failure']) ? null : ($run['failure'] === 'cancelled' ? 'cancelled' : 'other'),
            // A parked run's stored record is park vocabulary, not cancel: compared natively.
            'stored_status' => $parked ? null : ($stored['status'] ?? null),
            'ended_as' => $stored['ended_as'] ?? null,
            'error_code' => $failure?->code(),
            'model_calls' => $requests - $modelBase,
            'tools_run' => $toolsRun,
            'refused_tools' => $refused,
            'final_answer_in_thread' => $answerKept,
            'events' => array_map(fn (object $e): string => self::NAMES[$e::class], $projected),
            'request_states' => array_map(fn (RunCancelRequested $e): string => $e->state,
                array_values(array_filter($projected, fn (object $e): bool => $e instanceof RunCancelRequested))),
            'events_tagged' => $tagged,
            'approval_status_before' => $approvalBefore,
            'approval_status_after' => $pending === null ? null : $web->approvalStatus($pending),
            'decide_refused' => $decideRefused,
            'resume_refused' => $resumeRefused,
            'flag_set' => $subjectId === null ? false : $web->cancelRequestedFor($subjectId),
            'follow_up' => null,
        ];
        $native = [
            'event_names' => array_map(fn (object $e): string => class_basename($e), $own),
            'projected_from' => count($own) - count($projected),
            'park_stored_status' => $parked ? ($stored['status'] ?? null) : null,
            'error' => $failure === null ? null : class_basename($failure),
            'decisions' => $decisions === [] ? null : $decisions,
            'resumes' => $resumes === [] ? null : $resumes,
            'run_id_shape' => self::shape($run['id'] ?? null),
            'package_version' => InstalledVersions::isInstalled('particle-academy/prism-harness')
                ? ltrim(InstalledVersions::getPrettyVersion('particle-academy/prism-harness') ?? '', 'v') : null,
        ];
        if ($spec['then'] !== null) {
            $scope = $spec['then']['scope'] === 'child' ? self::CHILD : 'chat';
            $before = $this->web('Ada', $scope)->run()['id'] ?? null;
            $rowsBefore = iterator_count($this->web('Ada', $scope)->thread()->messages());
            $events = [];
            $life = [];
            $toolsRun = [];
            $callsBefore = $requests;
            $error = null;
            try {
                $this->worker('Ada', $scope)->send($spec['then']['prompt']);
            } catch (RunNotPermitted $refused) {
                $error = $refused->code();
            } catch (Throwable) {
                $error = 'unexpected';
            }
            $after = $this->web('Ada', $scope)->run();
            $result['follow_up'] = [
                'error' => $error,
                'began_run' => ($after['id'] ?? null) !== $before,
                'run_status' => $after['status'] ?? null,
                'failure' => $after['failure'] ?? null,
                'rows_written' => iterator_count($this->web('Ada', $scope)->thread()->messages()) - $rowsBefore,
                'events' => array_map(fn (object $e): string => self::NAMES[$e::class], $events),
                'events_own' => $events === [] ? null : array_reduce($events, fn (bool $all, object $e): bool => $all && $e->runId === ($after['id'] ?? null), true),
                'model_calls' => $requests - $callsBefore,
                'tools_run' => $toolsRun,
                'lifecycle' => $life,
                'next' => null,
            ];
            if ($spec['then']['next'] !== null) {
                $queue = [self::response([['id' => 'msg_next', 'type' => 'message', 'status' => 'completed', 'role' => 'assistant',
                    'content' => [['type' => 'output_text', 'annotations' => [], 'text' => $spec['then']['next'], 'refusal' => null]]]], 999)];
                $events = [];
                $nextCalls = $requests;
                $nextError = null;
                try {
                    $this->worker('Ada', $scope)->send('A new instruction.');
                } catch (RunNotPermitted $refused) {
                    $nextError = $refused->code();
                } catch (Throwable) {
                    $nextError = 'unexpected';
                }
                $result['follow_up']['next'] = [
                    'error' => $nextError,
                    'run_status' => $this->web('Ada', $scope)->run()['status'] ?? null,
                    'events' => array_map(fn (object $e): string => self::NAMES[$e::class], $events),
                    'model_calls' => $requests - $nextCalls,
                ];
            }
        }
        $output = getenv('PRISM_RUN_CANCEL_OUTPUT');
        if (! is_string($output) || $output === '') {
            throw new RuntimeException('Missing result output path.');
        }
        file_put_contents($output, json_encode(['id' => $entry['id'], 'result' => $result, 'native' => $native],
            JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE)."\n", FILE_APPEND | LOCK_EX);
    }
}
