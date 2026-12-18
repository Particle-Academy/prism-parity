<?php

declare(strict_types=1);

/**
 * Regenerate the PHP rows in suites/harness-thread-rows/cases.json.
 *
 * Driven through prism-harness's own MessageMapper, the mapper Thread::record()
 * stores with, and ToolResultRuns::fold(), the fold Thread::messages() replays
 * with, over Prism's own value objects, and (G-387) the `ended_by_start` rows
 * through AgentRuntime::endedCallsOf() and Thread::rowPayload(), and (G-387 round 13) the
 * `read` cases through Thread::endedByStartIn(), and (G-387 round 15) the `place` cases through
 * Thread::placedRows() then the fold, the `started` row through Thread::startedPayload() and a
 * bound step through StepRows::withBoundRequests(), and (G-387 round 16) the `answer` row through
 * Thread::answerPayload() and the `call_outcomes` / `approval_reads` reads through
 * Thread::callOutcomesIn() / Thread::approvalReadsIn(), (0.9.0) a `model_call` row through
 * core's own ToolCall and MessageMapper, and (0.10.0) an `in_run` case by running the real
 * runtime against a faked provider. A generator that re-implemented the
 * shape would pin what the generator believes rather than what the harness
 * stores.
 *
 * Each output is the rows encoded as compact JSON, in the order the harness
 * wrote the keys. The case file is rewritten by replacing each case's `"php"`
 * string in the TEXT, never by decoding and re-encoding the document (trust
 * rubric, criterion 7), and `agrees` is recomputed beside it.
 *
 *   PRISM_HARNESS_AUTOLOAD=../prism-harness/vendor/autoload.php php tools/generate-thread-rows.php
 *   PRISM_HARNESS_AUTOLOAD=... php tools/generate-thread-rows.php --check
 *   PRISM_HARNESS_AUTOLOAD=... php tools/generate-thread-rows.php --record <artifact.json>
 *
 * `--record` writes a run artifact for tools/row-provenance.mjs and leaves the
 * case file alone. The autoloader must be a clean checkout's (with its dev
 * dependencies: an in_run case boots the harness's own test application).
 */
$autoload = getenv('PRISM_HARNESS_AUTOLOAD') ?: __DIR__.'/../../prism-harness/vendor/autoload.php';

if (! is_file($autoload)) {
    fwrite(STDERR, "No prism-harness autoloader at {$autoload}. Set PRISM_HARNESS_AUTOLOAD.\n");
    exit(3);
}

require $autoload;

use Prism\Harness\AgentRuntime;
use Prism\Harness\Models\Thread;
use Prism\Harness\Support\MessageMapper;
use Prism\Harness\Support\StepRows;
use Prism\Harness\Support\ToolResultRuns;
use Prism\Harness\PrismHarness;
use Prism\Harness\Tools\ToolRegistry;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Http;
use Prism\Prism\Contracts\Message;
use Prism\Prism\Events\Telemetry\GenerationStarted;
use Prism\Prism\Text\Request as TextRequest;
use Prism\Prism\Tool;
use Prism\Prism\ValueObjects\Messages\AssistantMessage;
use Prism\Prism\ValueObjects\Messages\ToolResultMessage;
use Prism\Prism\ValueObjects\ToolApprovalRequest;
use Prism\Prism\ValueObjects\ToolApprovalResponse;
use Prism\Prism\ValueObjects\ToolCall;
use Prism\Prism\ValueObjects\ToolResult;

$check = in_array('--check', $argv, true);
$recordAt = array_search('--record', $argv, true);
$recordTo = $recordAt === false ? null : ($argv[$recordAt + 1] ?? throw new RuntimeException('--record takes the artifact path.'));
$path = __DIR__.'/../suites/harness-thread-rows/cases.json';
$raw = (string) file_get_contents($path);
$document = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);

/** @return array<string, mixed> */
function row(Message $message): array
{
    return ['type' => MessageMapper::typeOf($message), ...MessageMapper::toArray($message)];
}

/**
 * @param  list<array<string, mixed>>  $calls
 * @return list<ToolCall>
 */
function toolCalls(array $calls): array
{
    return array_map(fn (array $call): ToolCall => new ToolCall(
        id: $call['id'],
        name: $call['name'],
        arguments: $call['arguments'],
        resultId: $call['result_id'] ?? null,
        reasoningId: $call['reasoning_id'] ?? null,
        reasoningSummary: $call['reasoning_summary'] ?? null,
    ), $calls);
}

/**
 * @param  list<array<string, mixed>>  $requests
 * @return list<ToolApprovalRequest>
 */
function approvalRequests(array $requests): array
{
    return array_map(
        fn (array $request): ToolApprovalRequest => new ToolApprovalRequest($request['approval_id'], $request['tool_call_id']),
        $requests,
    );
}

/**
 * The row a runner start records when it ends the calls a child was parked
 * on (G-387). The input is the parked step (its calls and approval requests);
 * the HARNESS decides which calls it ends, with what result, and how the row
 * is marked: AgentRuntime::endedCallsOf() builds the row, Thread::rowPayload()
 * is the payload Thread::record() stores, harness metadata included.
 *
 * @param  array<string, mixed>  $input
 * @return array<string, mixed>
 */
function endedRow(array $input): array
{
    $step = new AssistantMessage('', toolCalls($input['tool_calls']), [], approvalRequests($input['approval_requests']));
    $ended = AgentRuntime::endedCallsOf([$step]) ?? throw new RuntimeException('The harness ended no call.');

    return ['type' => MessageMapper::typeOf($ended['message']), ...Thread::rowPayload($ended['message'], endedApprovals: $ended['approvals'])];
}

/**
 * @param  array<string, mixed>  $input
 * @return list<array<string, mixed>>
 */
function answerRow(array $input): array
{
    $payload = Thread::answerPayload(storedRows($input['stored']), $input['position'],
        written(['write' => 'tool_result', 'results' => $input['results'], 'decisions' => $input['decisions']]));

    return $payload === null ? [] : [['type' => MessageMapper::TYPE_TOOL_RESULT, ...$payload]];
}

/** @param array<string, mixed> $input */
function written(array $input): Message
{
    return match ($input['write']) {
        'assistant' => new AssistantMessage(
            content: $input['content'],
            toolCalls: toolCalls($input['tool_calls']),
            additionalContent: $input['additional_content'],
            toolApprovalRequests: approvalRequests($input['approval_requests']),
        ),
        'tool_result' => new ToolResultMessage(
            array_map(fn (array $result): ToolResult => new ToolResult(
                toolCallId: $result['tool_call_id'],
                toolName: $result['tool_name'],
                args: $result['args'],
                result: $result['result'],
                toolCallResultId: $result['tool_call_result_id'] ?? null,
            ), $input['results']),
            array_map(
                fn (array $decision): ToolApprovalResponse => new ToolApprovalResponse($decision['approval_id'], $decision['approved'], $decision['reason']),
                $input['decisions'],
            ),
        ),
        default => throw new RuntimeException('Unknown row to write: '.$input['write']),
    };
}

/**
 * How each approval READS over rows as stored (0.4.0, G-387 round 13):
 * whether a runner start ended its call, decided by the harness's own
 * reader, Thread::endedByStartIn(), the rule Thread::endedByStart() applies
 * to a stored thread.
 *
 * @param  array<string, mixed>  $case
 * @return list<array{approval_id: string, ended_by_start: bool}>
 */
function readings(array $case): array
{
    return match ($case['read']) {
        'approval_states' => array_map(
            fn (string $id): array => ['approval_id' => $id, 'ended_by_start' => Thread::endedByStartIn($case['stored'], $id)],
            $case['approvals'],
        ),
        // 0.6.0 (G-387 round 16): whether each call of the step at `step`
        // has an outcome (Thread::callOutcomesIn()), and what each approval
        // reads: pending, and the decision that stands (Thread::approvalReadsIn()).
        'call_outcomes' => Thread::callOutcomesIn(storedRows($case['stored']), $case['step']),
        'approval_reads' => Thread::approvalReadsIn(storedRows($case['stored']), $case['approvals']),
        default => throw new RuntimeException('Unknown read: '.$case['read']),
    };
}

/**
 * Rows AS STORED (0.5.1): each with its `type`, `harness: true` on a row the
 * harness wrote; a `run_id` is carried and is never a trust signal (0.6.0).
 * Positions are 1-based.
 *
 * @param  list<array<string, mixed>>  $stored
 * @return list<array<string, mixed>>
 */
function storedRows(array $stored): array
{
    $rows = [];
    foreach ($stored as $index => $row) {
        $type = $row['type'];
        $harness = ($row['harness'] ?? false) === true;
        $runId = is_string($row['run_id'] ?? null) ? $row['run_id'] : null;
        unset($row['type'], $row['harness'], $row['run_id']);
        $rows[] = ['position' => $index + 1, 'type' => $type, 'run_id' => $runId, 'harness' => $harness, 'payload' => $row];
    }

    return $rows;
}

/**
 * @param  array<string, mixed>  $case
 * @return list<array<string, mixed>>
 */
function rows(array $case): array
{
    if (isset($case['read'])) {
        return readings($case);
    }
    if (isset($case['place'])) {
        // Rows as stored, each with its `type` and, for a row the harness
        // wrote, `harness: true`; positions are 1-based (0.5.1, G-387 round
        // 15): placed as the replay places them, then folded.
        // 0.10.0: what the runtime SENDS, Thread::requestView() (placed,
        // folded, and every call under a wire id no earlier message of the
        // request used). A build without it is read as before: placed, folded.
        // A request the harness refuses to send is recorded as the refusal,
        // {"refused": "<code>"}: a stored row set is always a JSON list, so
        // the two cannot be confused.
        if (method_exists(Thread::class, 'requestView')) {
            try {
                return array_map(row(...), Thread::requestView(storedRows($case['place'])));
            } catch (\Prism\Harness\Contracts\HasErrorCode $refused) {
                // Only the refusal a request view makes is recorded; any other error stops the run.
                if ($refused->code() !== 'duplicate_tool_call_id') {
                    throw $refused;
                }

                return ['refused' => $refused->code()];
            }
        }
        $messages = array_map(static fn (array $row): Message => MessageMapper::fromArray($row['type'], $row['payload']),
            Thread::placedRows(storedRows($case['place'])));

        return array_map(row(...), iterator_to_array(ToolResultRuns::fold($messages), false));
    }
    if (isset($case['in_run'])) {
        return inRun($case['in_run']);
    }
    if (isset($case['input'])) {
        return match (true) {
            // 0.9.0: a model's call with its raw arguments, as the
            // provider sent them: the row it is stored as, then core's own
            // decision, whether it runs and the object its handler gets. The
            // reference's own corpus test makes the same conversion.
            $case['input']['write'] === 'model_call' => modelCall($case['input']),
            $case['input']['write'] === 'ended_by_start' => [endedRow($case['input'])],
            // The row the runtime stores when it answers the step at
            // `position` (0.6.0, G-387 round 16): Thread::answerPayload().
            $case['input']['write'] === 'answer' => answerRow($case['input']),
            // The write-ahead started row (0.5.1, G-387 round 15): Thread::startedPayload().
            $case['input']['write'] === 'started' => [['type' => MessageMapper::TYPE_TOOL_RESULT, ...Thread::startedPayload(
                $case['input']['tool_call_id'], $case['input']['tool_name'], $case['input']['approval_id'], $case['input']['position'])]],
            // A step as stored, each request bound to its call (0.5.1): StepRows::withBoundRequests().
            ($case['input']['bind'] ?? false) === true => [['type' => MessageMapper::TYPE_ASSISTANT,
                ...StepRows::withBoundRequests(MessageMapper::toArray(written($case['input'])))]],
            default => [row(written($case['input']))],
        };
    }

    $messages = array_map(function (array $stored): Message {
        $type = $stored['type'];
        unset($stored['type']);

        return MessageMapper::fromArray($type, $stored);
    }, $case['fold']);

    return array_map(row(...), iterator_to_array(ToolResultRuns::fold($messages), false));
}

/**
 * @param  array<string, mixed>  $input
 * @return list<array<string, mixed>>
 */
function modelCall(array $input): array
{
    $call = new ToolCall($input['id'], $input['tool'], $input['arguments'], $input['result_id']);
    $step = new AssistantMessage('', [$call], ['output_items' => [[
        'id' => $input['id'], 'type' => 'function_call', 'status' => 'completed',
        'arguments' => $input['arguments'], 'call_id' => $input['result_id'], 'name' => $input['tool'],
    ]]]);
    $runs = ! $call->hasMalformedArguments();

    return [row($step), ['runs' => $runs, 'runs_with' => $runs ? $call->argumentsAsObject() : null]];
}

/**
 * An `in_run` case (0.10.0): the REAL runtime runs a prompt against a model
 * that answers with the case's steps, in a fresh application (the harness's
 * own test bootstrap: an in-memory database, no network), each tool answering
 * with the case's result for its `city`. Observed: the model request numbered
 * `request`, its messages written as rows, or (`observe: stored_ids`) the
 * call ids of the stored assistant rows and the tool_call_id of each stored
 * approval request, in stored order.
 *
 * @param  array<string, mixed>  $spec
 * @return array<array-key, mixed>
 */
function inRun(array $spec): array
{
    $app = new class('in_run') extends Tests\TestCase
    {
        public function open(): void
        {
            $this->setUp();
        }

        /** PHPUnit's own tearDown needs a running PHPUnit; each case opens a fresh application instead. */
        public function close(): void
        {
            // The database refresh rolls its transaction back here.
            $this->callBeforeApplicationDestroyedCallbacks();
            Illuminate\Support\Facades\Facade::clearResolvedInstances();
            $this->app?->flush();
            $this->app = null;
        }
    };
    $app->open();
    try {
        $names = array_values(array_unique(array_merge(...array_map(
            static fn (array $step): array => array_map(static fn (array $call): string => $call['name'], $step['tool_calls']),
            $spec['model_steps'],
        ))));
        foreach ($names as $name) {
            app(ToolRegistry::class)->register((new Tool)->as($name)->for($name)->withStringParameter('city', 'A city')
                ->using(static fn (string $city): string => $spec['tool_results'][$city] ?? ''));
        }
        config()->set('prism-harness.agent.modes.chat.tools', $names);
        config()->set('prism-harness.agent.modes.chat.requires_approval', $spec['approval_required'] ?? []);
        config()->set('prism-harness.agent.modes.chat.max_steps', count($spec['model_steps']) + 2);
        // Through a real core handler, over faked HTTP, so core's own step
        // loop runs the tools between requests (a faked Prism response
        // returns all its steps at once and runs nothing). Groq's Chat
        // Completions handler: a call carries no result id and a step no
        // provider content, as the case's steps say. Each reply is the next
        // model step's calls, then the text "Done.". The request a reply
        // answers is read as core holds it when it is sent: the messages of
        // the request object the generation started with (core adds each
        // step's messages to that object).
        config()->set('prism-harness.agent.provider', 'groq');
        config()->set('prism-harness.agent.model', 'corpus-model');
        config()->set('prism.providers.groq.api_key', 'corpus-offline');
        config()->set('prism.telemetry.enabled', true);
        config()->set('prism.telemetry.capture_content', true);
        $started = null;
        Event::listen(GenerationStarted::class, static function (GenerationStarted $event) use (&$started): void {
            $started = $event->request;
        });
        $requests = [];
        $steps = $spec['model_steps'];
        Http::fake(static function () use (&$started, &$requests, &$steps) {
            $requests[] = $started instanceof TextRequest ? $started->messages() : null;
            $step = array_shift($steps);
            $message = $step === null
                ? ['role' => 'assistant', 'content' => 'Done.']
                : ['role' => 'assistant', 'content' => null, 'tool_calls' => array_map(static fn (array $call): array => [
                    'id' => $call['id'], 'type' => 'function',
                    'function' => ['name' => $call['name'], 'arguments' => json_encode((object) $call['arguments'], JSON_THROW_ON_ERROR)],
                ], $step['tool_calls'])];

            return Http::response(['id' => 'chatcmpl-'.count($requests), 'object' => 'chat.completion', 'model' => 'corpus-model',
                'choices' => [['index' => 0, 'message' => $message, 'finish_reason' => $step === null ? 'stop' : 'tool_calls']],
                'usage' => ['prompt_tokens' => 1, 'completion_tokens' => 1, 'total_tokens' => 2]]);
        });
        $participant = Tests\Fixtures\Participant::create(['name' => 'Corpus']);
        $session = app(PrismHarness::class)->for($participant)->session('corpus');
        $session->send($spec['prompt']);

        if (($spec['observe'] ?? 'request') === 'stored_ids') {
            $stored = $session->thread()->storedMessages()->orderBy('position')->get()
                ->filter(static fn ($row): bool => $row->type === MessageMapper::TYPE_ASSISTANT)
                ->map(static fn ($row): array => $row->payload)->values()->all();

            return [
                'call_ids' => array_merge([], ...array_map(static fn (array $row): array => array_map(static fn (array $call): string => $call['id'], $row['tool_calls'] ?? []), $stored)),
                'approval_tool_call_ids' => array_merge([], ...array_map(static fn (array $row): array => array_map(static fn (array $request): string => $request['tool_call_id'], $row['tool_approval_requests'] ?? []), $stored)),
            ];
        }

        $at = ($spec['request'] ?? 1) - 1;
        $messages = $requests[$at] ?? throw new RuntimeException('The run made no request numbered '.($at + 1).' that core reported.');

        return array_map(row(...), $messages);
    } finally {
        $app->close();
    }
}

/** The offset just past the JSON string literal that starts at $quote. */
function stringEnd(string $raw, int $quote): int
{
    for ($i = $quote + 1, $n = strlen($raw); $i < $n; $i++) {
        if ($raw[$i] === '\\') {
            $i++;
        } elseif ($raw[$i] === '"') {
            return $i + 1;
        }
    }

    throw new RuntimeException('Unterminated string in the case file.');
}

$stale = [];
$recorded = [];

foreach ($document['cases'] as $case) {
    try {
        $output = rows($case);
    } catch (Throwable $failure) {
        // Caught here, not left to the handler an in_run application
        // installs: Laravel's console handler reports and exits 0.
        fwrite(STDERR, "{$case['id']}: ".$failure::class.': '.$failure->getMessage()."\n");
        exit(2);
    }
    $produced = json_encode($output, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    $recorded[$case['id']] = $produced;

    if ($case['rows']['php'] !== $produced) {
        $stale[] = $case['id'];
    }

    $at = strpos($raw, '"id": "'.$case['id'].'"');
    $key = strpos($raw, '"php": ', $at);
    $quote = $key + strlen('"php": ');
    $literal = json_encode($produced, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    $raw = substr($raw, 0, $quote).$literal.substr($raw, stringEnd($raw, $quote));

    $agrees = $produced === $case['rows']['ts'] && $produced === $case['rows']['py'] ? 'true' : 'false';
    $agreesAt = strpos($raw, '"agrees": ', $at);
    $valueAt = $agreesAt + strlen('"agrees": ');
    $valueEnd = str_starts_with(substr($raw, $valueAt, 4), 'true') ? $valueAt + 4 : $valueAt + 5;
    $raw = substr($raw, 0, $valueAt).$agrees.substr($raw, $valueEnd);
}

if ($recordTo !== null) {
    // A run artifact (tools/row-provenance.mjs): what this build produced
    // for every row, named by the commit it was produced from. The case file
    // is not touched; tools/apply-recordings.mjs takes values from here.
    $root = dirname($autoload, 2);
    $sha = trim((string) shell_exec('git -C '.escapeshellarg($root).' rev-parse HEAD'));
    $dirty = trim((string) shell_exec('git -C '.escapeshellarg($root).' status --porcelain --untracked-files=no -- src'));
    $repo = (json_decode((string) file_get_contents($root.'/composer.json'), true)['name'] ?? '');
    if (preg_match('/^[0-9a-f]{40}$/', $sha) !== 1 || $dirty !== '' || $repo === '') {
        fwrite(STDERR, "The harness at {$root} must be a clean git checkout of a named package to record from.\n");
        exit(3);
    }
    file_put_contents($recordTo, json_encode([
        'language' => 'php',
        'recorder' => 'tools/generate-thread-rows.php --record',
        'repo' => $repo,
        'sha' => $sha,
        'rows' => $recorded,
    ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)."\n");
    fwrite(STDERR, sprintf("Recorded %d php row set(s) from %s %s.\n", count($recorded), $repo, $sha));
    exit(0);
}

if ($check) {
    if ($stale !== []) {
        fwrite(STDERR, 'Stale php rows: '.implode(', ', $stale)."\n");
        exit(1);
    }

    fwrite(STDERR, "PHP rows current.\n");
    exit(0);
}

file_put_contents($path, $raw);
fwrite(STDERR, sprintf("Wrote %d php row set(s); %d changed.\n", count($document['cases']), count($stale)));
