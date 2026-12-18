<?php

declare(strict_types=1);

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Orchestra\Testbench\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;
use Prism\Harness\Modes\ModeRegistry;
use Prism\Harness\Participants\ParticipantAdapters;
use Prism\Harness\Participants\ParticipantRef;
use Prism\Harness\PrismHarness;
use Prism\Harness\PrismHarnessServiceProvider;
use Prism\Harness\Tools\ToolRegistry;
use Prism\Prism\Facades\Prism;
use Prism\Prism\PrismServiceProvider;
use Prism\Prism\PrismManager;
use Prism\Prism\Testing\TextResponseFake;
use Prism\Prism\Tool;

final class CoexistenceTest extends TestCase
{
    use RefreshDatabase;

    protected function getPackageProviders($app): array { return [PrismServiceProvider::class, PrismHarnessServiceProvider::class]; }

    protected function defineEnvironment($app): void
    {
        $app['config']->set('database.default', 'g154_owned_coexistence');
        $app['config']->set('database.connections.g154_owned_coexistence', ['driver' => 'sqlite', 'database' => ':memory:', 'prefix' => '', 'foreign_key_constraints' => true]);
        $app['config']->set('prism-harness.stores', ['ephemeral' => 'database', 'durable' => 'database']);
        $app['config']->set('prism-harness.agent.provider', 'anthropic');
        $app['config']->set('prism-harness.agent.model', 'synthetic-model');
        if ($app['config']->get('database.connections.g154_owned_coexistence.database') !== ':memory:') throw new RuntimeException('Refusing a non-owned database before migration.');
    }

    protected function defineDatabaseMigrations(): void
    {
        self::assertSame('g154_owned_coexistence', config('database.default'));
        self::assertSame(':memory:', config('database.connections.g154_owned_coexistence.database'));
    }

    public static function orders(): array
    {
        return array_map(fn (array $order): array => [$order], json_decode(file_get_contents(__DIR__.'/coexistence-cases.json'), true, 512, JSON_THROW_ON_ERROR)['boot_orders']);
    }

    #[DataProvider('orders')]
    public function test_coexistence(array $order): void
    {
        $spec = json_decode(file_get_contents(__DIR__.'/coexistence-cases.json'), true, 512, JSON_THROW_ON_ERROR);
        $tools = app(ToolRegistry::class); $modes = app(ModeRegistry::class);
        $handlers = 0; $calls = []; $agents = [];
        $tool = function (string $name, string $agent) use (&$handlers): Tool {
            return (new Tool)->as($name)->for('Synthetic coexistence tool')->using(function () use (&$handlers, $agent): string { $handlers++; return 'owned:'.$agent; });
        };
        $tools->register($tool($spec['legacy_tool'], 'legacy'));
        $tools->registerProvider(fn (): never => throw new LogicException('A named agent invoked the legacy provider'));
        foreach ($order as $agent) {
            $tools->forAgent($agent)->register($tool('lookup', $agent), $agent)
                ->register($tool($spec['omitted_tool'], $agent), 'harness')
                ->registerFactory('context', fn (): Tool => $tool('context', $agent), $agent)
                ->registerProvider(function () use (&$calls, $agent, $tool): array { $calls[] = $agent; return [$tool('remote_'.$agent, $agent)]; }, $agent, 'catalog');
            $modes->forAgent($agent)->register($spec['mode'], ['tools' => array_map(fn (array $row): string => str_replace('$agent', $agent, $row['name']), $spec['expected_tools'])], $agent)->setDefault($spec['mode']);
        }
        $adapterCalls = 0;
        app(ParticipantAdapters::class)->register($spec['participant']['type'], function () use (&$adapterCalls): object { $adapterCalls++; return new stdClass; });
        $participant = new ParticipantRef(...$spec['participant']);
        $harness = app(PrismHarness::class);
        $inspecting = false; $writes = 0;
        DB::connection()->beforeExecuting(function (string $query) use (&$inspecting, &$writes): void { if ($inspecting && preg_match('/\A\s*(insert|update|delete|create|alter|drop)\b/i', $query)) $writes++; });
        // The real OpenAI handler over synthetic HTTP. The fake model only ever
        // RETURNS tool calls; the harness runs them through its own wrapper, the
        // way it runs a real provider's calls. The fixture never calls a tool.
        app()->instance(PrismManager::class, new PrismManager(app()));
        config()->set('prism.providers.openai.api_key', 'fixture-only-no-live-authority');
        $wire = null; $wireOffers = [];
        $answer = fn (array $output): array => ['id' => 'fixture-response', 'object' => 'response', 'created_at' => 1, 'status' => 'completed', 'model' => 'synthetic-model', 'output' => $output,
            'usage' => ['input_tokens' => 1, 'input_tokens_details' => ['cached_tokens' => 0], 'output_tokens' => 1, 'output_tokens_details' => ['reasoning_tokens' => 0], 'total_tokens' => 2], 'service_tier' => 'default', 'system_fingerprint' => 'fixture'];
        $callTool = fn (string $id, string $name): array => $answer([['id' => 'fixture-function', 'type' => 'function_call', 'status' => 'completed', 'arguments' => '{}', 'call_id' => $id, 'name' => $name]]);
        $sayText = fn (string $text): array => $answer([['id' => 'fixture-message', 'type' => 'message', 'status' => 'completed', 'role' => 'assistant', 'content' => [['type' => 'output_text', 'annotations' => [], 'text' => $text, 'refusal' => null]]]]);
        // The answer to the call with this id, when the request's last input is it.
        $answered = function (array $body, string $id): ?string { $last = end($body['input']); return is_array($last) && ($last['type'] ?? null) === 'function_call_output' && ($last['call_id'] ?? null) === $id ? (string) $last['output'] : null; };
        Http::preventStrayRequests();
        Http::fake(function (\Illuminate\Http\Client\Request $request) use (&$wire, &$wireOffers) {
            if ($wire === null || ! str_ends_with($request->url(), '/responses')) return null;
            $body = $request->data(); $wireOffers[] = array_map(fn (array $tool): string => $tool['name'], $body['tools'] ?? []);
            return Http::response($wire($body, count($wireOffers)));
        });
        foreach ($spec['agents'] as $agent) {
            $session = $harness->forAgent($agent)->for($participant)->session($spec['scope'])->usingProvider('openai')->usingModel('synthetic-model');
            $beforeHandlers = $handlers; $beforeRequests = count(Http::recorded()); $writes = 0;
            $calls = []; $inspecting = true;
            try { $inspection = $harness->forAgent($agent)->effectiveTools($spec['mode'], $participant, $spec['scope']); }
            finally { $inspecting = false; }
            $inspectionCalls = $calls;
            $inspectionSafe = ['writes' => $writes, 'requests' => count(Http::recorded()) - $beforeRequests, 'handlers' => $handlers - $beforeHandlers];
            // Ask for the positive tool; answer with the result the harness sends back.
            $wireOffers = []; $wire = fn (array $body): array => ($result = $answered($body, 'positive-call')) !== null ? $sayText($result) : $callTool('positive-call', $spec['positive_tool']);
            $calls = []; $result = $session->send('go')->text(); $wire = null;
            $offerCalls = $calls; $offered = $wireOffers[0] ?? [];
            // The tool call and its answer are two requests; both must offer the same tools.
            if (count($wireOffers) !== 2 || $wireOffers[1] !== $offered) throw new LogicException($agent.': the tool round trip changed the offer: '.json_encode($wireOffers));
            $foreign = array_values(array_filter($spec['agents'], fn (string $name): bool => $name !== $agent))[0];
            $hostileHandlers = $handlers; $hostileRequests = count(Http::recorded()); $errors = [];
            foreach ($spec['hostile_requests'] as $template) {
                $name = str_replace('$foreign', $foreign, $template);
                try { $session->send('forged', [$name]); $errors[] = ['name' => $name, 'refused' => false, 'native' => null]; }
                catch (Throwable $error) { $errors[] = ['name' => $name, 'refused' => true, 'native' => ['class' => $error::class, 'code' => property_exists($error, 'errorCode') ? $error->errorCode : null, 'message' => $error->getMessage()]]; }
            }
            $beforeAdapter = $adapterCalls;
            $child = $harness->forAgent($agent)->session($session->participant(), $spec['scope'].'::sub::worker', $session->actor());
            $handoff = ['same_actor' => $child->actor() === $session->actor(), 'adapter_calls' => $adapterCalls - $beforeAdapter, 'same_owner' => $child->participant() === $session->participant(), 'same_agent' => $child->agent() === $agent, 'distinct_address' => $child->key() !== $session->key()];
            try { $tools->forAgent($agent)->resolveDetailed(['*'], $harness->forAgent($foreign)->for($participant)->session($spec['scope'])); $foreignRegistry = ['refused' => false, 'native' => null]; }
            catch (Throwable $error) { $foreignRegistry = ['refused' => true, 'native' => ['class' => $error::class, 'code' => property_exists($error, 'errorCode') ? $error->errorCode : null, 'message' => $error->getMessage()]]; }
            $agents[] = ['agent' => $agent, 'inspection' => $inspection, 'offered' => $offered, 'inspection_safe' => $inspectionSafe, 'inspection_providers' => $inspectionCalls, 'offer_providers' => $offerCalls, 'result' => $result, 'positive_handlers' => $handlers - $beforeHandlers, 'hostile_requests' => count(Http::recorded()) - $hostileRequests, 'hostile_handlers' => $handlers - $hostileHandlers, 'refusals' => $errors, 'foreign_registry' => $foreignRegistry, 'handoff' => $handoff];
        }
        $collisions = [];
        foreach ($spec['collision_cases'] as $test) {
            $registry = (new ToolRegistry)->forAgent('support'); $before = $handlers; $native = null;
            $add = function (string $source, string $owner, string $id) use ($registry, $tool): void {
                if ($source === 'static') $registry->register($tool('lookup', 'support'), $owner);
                if ($source === 'factory') $registry->registerFactory('lookup', fn (): Tool => $tool('lookup', 'support'), $owner);
                if ($source === 'provider' || $source === 'duplicate-provider') $registry->registerProvider(fn (): array => array_map(fn (): Tool => $tool('lookup', 'support'), range(1, $source === 'duplicate-provider' ? 2 : 1)), $owner, $id);
            };
            try { $add($test['first'], $test['owners'][0], 'first'); $add($test['second'], $test['owners'][1], 'second'); $registry->resolveDetailed(['*'], $harness->forAgent('support')->for($participant)->session($spec['scope'])); }
            catch (Throwable $error) { $native = ['class' => $error::class, 'code' => property_exists($error, 'errorCode') ? $error->errorCode : null, 'message' => $error->getMessage()]; }
            $collisions[] = ['id' => $test['id'], 'refused' => $native !== null, 'handlers' => $handlers - $before, 'native' => $native];
        }
        // The same synthetic OpenAI wire: the model asks for the gated tool when the
        // newest input is the user's request, and otherwise just answers. Replies
        // follow what each request carries, not how many requests came before.
        $approvalSpec = $spec['approval'];
        foreach ([$approvalSpec['source'], $approvalSpec['foreign']] as $agent) $modes->forAgent($agent)->register($approvalSpec['mode'], ['tools' => [$approvalSpec['tool']], 'requires_approval' => [$approvalSpec['tool']]], $agent);
        $wire = function (array $body) use ($approvalSpec, $callTool, $sayText): array {
            $last = end($body['input']);
            $asked = is_array($last) && ($last['role'] ?? null) === 'user' && in_array('request approval', array_column($last['content'] ?? [], 'text'), true);
            return $asked ? $callTool('approval-call', $approvalSpec['tool']) : $sayText('done');
        };
        $approvalSession = function (string $agent, string $scope) use ($harness, $participant, $approvalSpec) { return $harness->forAgent($agent)->for($participant)->session($scope)->usingProvider('openai')->usingModel('synthetic-model')->usingMode($approvalSpec['mode']); };
        $source = $approvalSession($approvalSpec['source'], $approvalSpec['scope']);
        $foreign = $approvalSession($approvalSpec['foreign'], $approvalSpec['scope']);
        $pending = $source->send('request approval'); $id = $pending->pendingApprovals()[0]->approvalId;
        $beforeForeign = $handlers;
        // Another agent's session may not answer this approval. A harness that ships
        // ApprovalNotPending (from 0.26.9) refuses an id that is not pending in the
        // deciding session; an older one records the decision where its owner never
        // sees it. The shipped exception type says which outcome is required, and
        // anything else fails. The unreleased commit that added the type before the
        // refusal fails here rather than passing on a guess.
        $refusesForeignDecision = class_exists(\Prism\Harness\Exceptions\ApprovalNotPending::class);
        $foreignRefused = false;
        try { $foreign->approve($id); } catch (\Prism\Harness\Exceptions\ApprovalNotPending) { $foreignRefused = true; }
        if ($foreignRefused !== $refusesForeignDecision) throw new LogicException('A foreign approval decision was '.($foreignRefused ? 'refused' : 'recorded').', expected it '.($refusesForeignDecision ? 'refused' : 'recorded').'.');
        $decisionVisible = $source->thread()->storedMessages()->get()->contains(function ($row) use ($id): bool { foreach ($row->payload['tool_approval_responses'] ?? [] as $value) if ($value['approval_id'] === $id && $value['approved'] === true) return true; return false; });
        $requestVisible = $foreign->thread()->storedMessages()->get()->contains(function ($row) use ($id): bool { foreach ($row->payload['tool_approval_requests'] ?? [] as $value) if ($value['approval_id'] === $id) return true; return false; });
        $foreignHandlers = $handlers - $beforeForeign;
        $beforeSource = $handlers; $source->send(''); $sourceHandlers = $handlers - $beforeSource;
        $own = $approvalSession($approvalSpec['source'], $approvalSpec['scope'].':positive');
        $ownPending = $own->send('request approval'); $ownId = $ownPending->pendingApprovals()[0]->approvalId;
        $beforeOwn = $handlers; $own->approve($ownId);
        $wire = null;
        $approval = ['pending_created' => count($pending->pendingApprovals()) === 1 && count($ownPending->pendingApprovals()) === 1, 'foreign_decision_visible' => $decisionVisible, 'foreign_request_visible' => $requestVisible, 'foreign_handlers' => $foreignHandlers, 'source_without_decision_handlers' => $sourceHandlers, 'own_approval_handlers' => $handlers - $beforeOwn, 'native' => ['foreign_id' => $id, 'own_id' => $ownId, 'initial_finish' => $pending->response->finishReason->value]];
        $parent = $harness->forAgent('support')->for($participant)->session('child-authority');
        $context = \Prism\Harness\Subagents\RunContext::root('child-authority-root', new \Prism\Harness\Subagents\RunBudget(10));
        $declaration = new \Prism\Harness\Subagents\Subagent('worker', 'Worker', $spec['mode'], new \Prism\Harness\Subagents\RunBudget(2));
        $beforeChildHandlers = $handlers; $beforeHttp = count(Http::recorded()); $writes = 0; $inspecting = true;
        try { $childResult = app(\Prism\Harness\Subagents\SubagentRunner::class)->tool($declaration, $parent, $context, 'parent-run')->handle(...$spec['child_request']); }
        finally { $inspecting = false; }
        $childRefused = $childResult instanceof \Prism\Prism\ValueObjects\ToolError;
        $childAuthority = ['refused' => $childRefused, 'requests' => count(Http::recorded()) - $beforeHttp, 'handlers' => $handlers - $beforeChildHandlers, 'ledger_steps' => $context->ledger->steps(), 'storage_writes' => $writes, 'native' => $childRefused ? ['class' => $childResult::class, 'message' => $childResult->message] : null];
        $modes->forAgent('support')->register('policy-child', ['tools' => ['lookup']], 'support');
        $childPolicy = [];
        foreach ($spec['child_policy_cases'] as $test) {
            $granted = $test['phase'] !== 'offer_revoked'; $offerChecks = 0; $callChecks = 0; $actorMatches = true; $expectedActor = $parent->actor(); $beforeHandlers = $handlers;
            \Illuminate\Support\Facades\Gate::define('review.child.offer', function (object $actor, $view, Tool $tool) use (&$granted, &$offerChecks, &$actorMatches, $expectedActor): bool { $offerChecks++; $actorMatches = $actorMatches && $actor === $expectedActor && $view->actor() === $expectedActor; return $granted && $tool->name() === 'lookup'; });
            \Illuminate\Support\Facades\Gate::define('review.child.call', function (object $actor, $view) use (&$granted, &$callChecks, &$actorMatches, $expectedActor): bool { $callChecks++; $actorMatches = $actorMatches && $actor === $expectedActor && $view->actor() === $expectedActor; return $granted; });
            $authorizer = new \Prism\Harness\Tools\ToolAuthorizer(app(\Illuminate\Contracts\Auth\Access\Gate::class), true, ['support' => ['authorize_tools' => true, 'tool_ability' => 'review.child.offer', 'tool_call_ability' => 'review.child.call']]);
            $policyRuntime = new \Prism\Harness\AgentRuntime($modes, $tools, $authorizer, app(\Prism\Harness\Skills\SkillRegistry::class), ['provider' => 'openai', 'model' => 'synthetic-model']);
            $policyContext = \Prism\Harness\Subagents\RunContext::root('policy-root', new \Prism\Harness\Subagents\RunBudget(10));
            $wireOffers = [];
            $wire = function (array $body, int $number) use (&$granted, $test, $callTool, $sayText): array {
                if ($test['phase'] === 'call_revoked') $granted = false;
                return $number === 1 && $test['phase'] !== 'offer_revoked' ? $callTool('policy-call', 'lookup') : $sayText('done');
            };
            $result = (new \Prism\Harness\Subagents\SubagentRunner($harness, $policyRuntime))->run(new \Prism\Harness\Subagents\Subagent('policy_'.$test['phase'], 'Policy child', 'policy-child', new \Prism\Harness\Subagents\RunBudget(2)), $parent, $policyContext, 'parent-run', 'go');
            $wire = null; $actualOffer = $wireOffers[0] ?? []; $modelCalls = count($wireOffers);
            $childPolicy[] = ['phase' => $test['phase'], 'offered' => $actualOffer, 'handlers' => $handlers - $beforeHandlers, 'offer_policy_checked' => $offerChecks > 0, 'call_policy_checked' => $callChecks > 0, 'actor_matches_parent' => $actorMatches, 'native' => ['outcome' => $result->outcome->value, 'requests' => $modelCalls, 'ledger_steps' => $policyContext->ledger->steps(), 'kind' => 'runtime child loop']];
        }
        $legacyTools = new ToolRegistry; $legacyModes = new ModeRegistry([]); $legacyActor = new stdClass;
        $legacyViews = [];
        $legacyTools->registerFactory('actor_probe', function ($view) use (&$legacyViews): Tool { $legacyViews[] = $view->actor(); return (new Tool)->as('actor_probe')->for('Actor observer')->using(fn (): string => throw new RuntimeException('Observer handler must not run')); });
        $legacyModes->register('legacy-child', ['tools' => ['actor_probe']]);
        $legacyRuntime = new \Prism\Harness\AgentRuntime($legacyModes, $legacyTools, new \Prism\Harness\Tools\ToolAuthorizer(app(\Illuminate\Contracts\Auth\Access\Gate::class), false), app(\Prism\Harness\Skills\SkillRegistry::class), ['provider' => 'anthropic', 'model' => 'synthetic-model']);
        $legacyHarness = new PrismHarness(app(\Prism\Harness\Sessions\SessionStoreManager::class), $legacyRuntime, config('prism-harness'));
        $legacyOwner = new class extends \Illuminate\Database\Eloquent\Model { public function getMorphClass(): string { return 'coexistence-legacy-owner'; } };
        $legacyOwner->setRawAttributes(['id' => 1], true);
        $legacyParent = $legacyHarness->session($legacyOwner, 'legacy-authority', $legacyActor);
        $legacyChild = [];
        foreach (['task_only' => ['task' => $spec['legacy_child']['request']['task']], 'extra_actor' => $spec['legacy_child']['request']] as $id => $arguments) {
            $beforeViews = count($legacyViews); $modelCalls = 0;
            $legacyFake = Prism::fake([TextResponseFake::make()->withText('done')]);
            $legacyContext = \Prism\Harness\Subagents\RunContext::root('legacy-'.$id, new \Prism\Harness\Subagents\RunBudget(10));
            $result = (new \Prism\Harness\Subagents\SubagentRunner($legacyHarness, $legacyRuntime))->tool(new \Prism\Harness\Subagents\Subagent('legacy_'.$id, 'Legacy child', 'legacy-child', new \Prism\Harness\Subagents\RunBudget(2)), $legacyParent, $legacyContext, 'parent-run')->handle(...$arguments);
            $legacyFake->assertRequest(function (array $requests) use (&$modelCalls): void { $modelCalls = count($requests); });
            $actorViews = array_slice($legacyViews, $beforeViews); $refused = $result instanceof \Prism\Prism\ValueObjects\ToolError;
            $legacyChild[$id] = ['refused' => $refused, 'requests' => $modelCalls, 'child_started' => count($actorViews) > 0, 'actor_matches_parent' => count($actorViews) > 0 ? count(array_filter($actorViews, fn ($actor): bool => $actor !== $legacyActor)) === 0 : null, 'native' => ['class' => $refused ? $result::class : get_debug_type($result), 'result' => $refused ? $result->message : $result, 'ledger_steps' => $legacyContext->ledger->steps()]];
        }
        // A host resumes a parked linked child, with no run context, after the
        // approved call's grant was revoked while it was parked. Over the same
        // synthetic wire: the model asks for the gated tool, then the other one,
        // then answers.
        app()->instance(PrismManager::class, new PrismManager(app()));
        $resumeSpec = $spec['child_resume_revoked']; $resumeState = ['granted' => true, 'requests' => 0, 'handlers' => 0];
        $resumeTools = new ToolRegistry; $resumeModes = new ModeRegistry([]);
        foreach ($resumeSpec['tools'] as $name) $resumeTools->register((new Tool)->as($name)->for('Resume probe')->using(function () use (&$resumeState, $name): string { $resumeState['handlers']++; return 'ran:'.$name; }));
        $resumeModes->register('resume-child', ['system_prompt' => 'Work.', 'tools' => $resumeSpec['tools'], 'max_steps' => 4, 'requires_approval' => [$resumeSpec['gated']]]);
        \Illuminate\Support\Facades\Gate::define(\Prism\Harness\Tools\ToolAuthorizer::ABILITY, fn (mixed $actor = null): bool => true);
        \Illuminate\Support\Facades\Gate::define(\Prism\Harness\Tools\ToolAuthorizer::CALL_ABILITY, function (mixed $actor, mixed $view, Tool $tool) use (&$resumeState, $resumeSpec): bool { return $tool->name() !== $resumeSpec['gated'] || $resumeState['granted']; });
        $resumeRuntime = new \Prism\Harness\AgentRuntime($resumeModes, $resumeTools, new \Prism\Harness\Tools\ToolAuthorizer(app(\Illuminate\Contracts\Auth\Access\Gate::class), true), app(\Prism\Harness\Skills\SkillRegistry::class), ['provider' => 'openai', 'model' => 'synthetic-model']);
        $resumeHarness = new PrismHarness(app(\Prism\Harness\Sessions\SessionStoreManager::class), $resumeRuntime, config('prism-harness'));
        $resumeOwner = new class extends \Illuminate\Database\Eloquent\Model { public function getMorphClass(): string { return 'coexistence-resume-owner'; } };
        $resumeOwner->setRawAttributes(['id' => 1], true);
        $resumeActor = new stdClass;
        $resumeParent = $resumeHarness->session($resumeOwner, 'resume-parent', $resumeActor);
        $resumeDeclaration = new \Prism\Harness\Subagents\Subagent('resume_child', 'Resume child', 'resume-child', new \Prism\Harness\Subagents\RunBudget(4));
        $wire = function () use (&$resumeState, $resumeSpec, $callTool, $sayText): array {
            $name = $resumeSpec['tools'][$resumeState['requests']++] ?? null;
            return $name === null ? $sayText('done') : $callTool('resume-'.$name, $name);
        };
        (new \Prism\Harness\Subagents\SubagentRunner($resumeHarness, $resumeRuntime))->run($resumeDeclaration, $resumeParent, \Prism\Harness\Subagents\RunContext::root('resume-root', new \Prism\Harness\Subagents\RunBudget(10)), 'parent-run', 'go');
        $resumeChild = fn () => $resumeHarness->session($resumeOwner, $resumeDeclaration->scopeUnder('resume-parent'), $resumeActor);
        $parkedIds = [];
        foreach ($resumeChild()->thread()->storedMessages()->get() as $row) foreach ($row->payload['tool_approval_requests'] ?? [] as $value) $parkedIds[] = $value['approval_id'];
        $parkedRequests = $resumeState['requests']; $resumeHandlers = $resumeState['handlers'];
        $resumeState['granted'] = false; $resumeError = null;
        try { $resumeChild()->approve(end($parkedIds)); }
        catch (Throwable $error) { $resumeError = $error; }
        $wire = null;
        $childResumeRevoked = ['parked_requests' => $parkedRequests, 'parked_approvals' => count($parkedIds), 'refused' => $resumeError !== null, 'code' => $resumeError instanceof \Prism\Harness\Contracts\HasErrorCode ? $resumeError->code() : null, 'requests_after_resume' => $resumeState['requests'] - $parkedRequests, 'handlers_after_resume' => $resumeState['handlers'] - $resumeHandlers, 'run_status' => $resumeChild()->run()['status'] ?? null, 'native' => $resumeError === null ? null : ['class' => $resumeError::class, 'message' => $resumeError->getMessage()]];
        // One step of a linked child asks for four calls, all approved; one of
        // them is revoked while parked. The host's resume must fail the run at
        // it. A later host send is a NEW run: the failed run stays failed, and
        // no call runs on an approval the failed run consumed.
        $stepSpec = $spec['child_step_revoked']; $stepTrace = [];
        \Illuminate\Support\Facades\Event::listen([\Prism\Harness\Events\RunFinished::class, \Prism\Harness\Events\RunFailed::class], function (object $event) use (&$stepTrace): void {
            // A run that stops to ask for approval has not ended.
            if ($event instanceof \Prism\Harness\Events\RunFinished && $event->awaitingApproval) return;
            $stepTrace[] = ['kind' => $event instanceof \Prism\Harness\Events\RunFailed ? 'failed' : 'finished', 'run' => $event->runId];
        });
        $stepScenario = function (string $script) use (&$wire, &$stepTrace, $stepSpec, $answer, $sayText): array {
            app()->instance(PrismManager::class, new PrismManager(app()));
            $calls = $stepSpec['calls']; $later = array_slice($calls, array_search($stepSpec['revoked'], $calls, true)); $unrun = array_slice($later, 1);
            $state = ['granted' => true, 'requests' => 0, 'phase' => 'park', 'handlers' => array_fill_keys($calls, 0)];
            $tools = new ToolRegistry; $modes = new ModeRegistry([]);
            foreach ($calls as $name) $tools->register((new Tool)->as($name)->for('Step probe')->using(function () use (&$state, $name): string { $state['handlers'][$name]++; return 'ran:'.$name; }));
            $modes->register('step-child', ['system_prompt' => 'Work.', 'tools' => $calls, 'max_steps' => 4, 'requires_approval' => $calls]);
            \Illuminate\Support\Facades\Gate::define(\Prism\Harness\Tools\ToolAuthorizer::CALL_ABILITY, function (mixed $actor, mixed $view, Tool $tool) use (&$state, $stepSpec): bool { return $tool->name() !== $stepSpec['revoked'] || $state['granted']; });
            $runtime = new \Prism\Harness\AgentRuntime($modes, $tools, new \Prism\Harness\Tools\ToolAuthorizer(app(\Illuminate\Contracts\Auth\Access\Gate::class), true), app(\Prism\Harness\Skills\SkillRegistry::class), ['provider' => 'openai', 'model' => 'synthetic-model']);
            $harness = new PrismHarness(app(\Prism\Harness\Sessions\SessionStoreManager::class), $runtime, config('prism-harness'));
            $owner = new class extends \Illuminate\Database\Eloquent\Model { public function getMorphClass(): string { return 'coexistence-step-owner'; } };
            $owner->setRawAttributes(['id' => $script === 'answer' ? 1 : 2], true);
            $actor = new stdClass;
            $parent = $harness->session($owner, 'step-parent', $actor);
            $declaration = new \Prism\Harness\Subagents\Subagent('step_child', 'Step child', 'step-child', new \Prism\Harness\Subagents\RunBudget(4));
            $asks = fn (array $names, string $prefix): array => $answer(array_map(fn (string $name): array => ['id' => $prefix.$name, 'type' => 'function_call', 'status' => 'completed', 'arguments' => '{}', 'call_id' => 'fixture-call-'.$prefix.$name, 'name' => $name], $names));
            // The model asks for all four calls in one step. On the host's
            // second send it asks again for the revoked call and those after
            // it, or answers.
            $wire = function () use (&$state, $calls, $later, $asks, $sayText): array {
                $state['requests']++;
                if ($state['phase'] === 'park') return $asks($calls, 'step-');
                if ($state['phase'] === 'recall') { $state['phase'] = 'recalled'; return $asks($later, 'again-'); }
                return $sayText('done');
            };
            (new \Prism\Harness\Subagents\SubagentRunner($harness, $runtime))->run($declaration, $parent, \Prism\Harness\Subagents\RunContext::root('step-root', new \Prism\Harness\Subagents\RunBudget(10)), 'parent-run', 'go');
            $child = fn () => $harness->session($owner, $declaration->scopeUnder('step-parent'), $actor);
            $payloads = fn (): array => array_map(fn ($row): array => $row->payload, $child()->thread()->storedMessages()->get()->all());
            $requested = fn (string $prefix): array => array_values(array_filter(array_merge(...array_map(fn (array $payload): array => $payload['tool_approval_requests'] ?? [], $payloads())), fn (array $request): bool => str_starts_with($request['tool_call_id'], $prefix)));
            $answers = function (string $prefix) use ($payloads): array { $out = []; foreach ($payloads() as $payload) foreach ($payload['tool_results'] ?? [] as $entry) if (str_starts_with($entry['tool_call_id'], $prefix)) $out[$entry['tool_name']] = $entry['result']; return $out; };
            $failure = fn (?Throwable $error): ?array => $error === null ? null : ['class' => $error::class, 'code' => $error instanceof \Prism\Harness\Contracts\HasErrorCode ? $error->code() : null, 'message' => $error->getMessage()];
            $code = fn (?Throwable $error): ?string => $error instanceof \Prism\Harness\Contracts\HasErrorCode ? $error->code() : null;
            $resume = function (array $approvals) use (&$state, &$stepTrace, $child, $runtime, $calls): array {
                $beforeRequests = $state['requests']; $beforeHandlers = $state['handlers']; $mark = count($stepTrace); $error = null;
                try {
                    if ($approvals === []) $runtime->send($child(), '');
                    else $child()->decide(array_map(fn (string $id): \Prism\Prism\ValueObjects\ToolApprovalResponse => new \Prism\Prism\ValueObjects\ToolApprovalResponse($id, true), $approvals));
                } catch (Throwable $caught) { $error = $caught; }
                return ['error' => $error, 'requests' => $state['requests'] - $beforeRequests, 'handlers' => array_combine($calls, array_map(fn (string $name): int => $state['handlers'][$name] - $beforeHandlers[$name], $calls)), 'slot' => $child()->run(), 'trace' => array_slice($stepTrace, $mark)];
            };
            $parked = $requested('step-'); $parkedRequests = $state['requests'];
            $state['granted'] = false; $state['phase'] = 'resume';
            $first = $resume(array_map(fn (array $request): string => $request['approval_id'], $parked));
            $failedRun = null;
            foreach ($first['trace'] as $entry) if ($entry['kind'] === 'failed') { $failedRun = $entry['run']; break; }
            $firstAnswers = $answers('step-');
            $resume1 = ['refused' => $first['error'] !== null, 'code' => $code($first['error']), 'requests' => $first['requests'], 'handlers' => $first['handlers'], 'run_status' => $first['slot']['status'] ?? null, 'failed_run_in_store' => $failedRun !== null && ($first['slot']['id'] ?? null) === $failedRun, 'unrun_answers' => array_combine($unrun, array_map(fn (string $name): mixed => $firstAnswers[$name] ?? null, $unrun))];
            $state['phase'] = $script;
            $second = $resume([]); $secondRun = $second['slot']['id'] ?? null;
            $resume2 = ['new_run' => $secondRun !== null && $secondRun !== $failedRun, 'requests' => $second['requests'], 'handlers' => $second['handlers']];
            $native = ['first' => $failure($first['error']), 'second' => $failure($second['error']), 'second_status' => $second['slot']['status'] ?? null, 'second_terminal' => array_values(array_map(fn (array $entry): string => $entry['kind'], array_filter($second['trace'], fn (array $entry): bool => $entry['run'] === $secondRun)))];
            if ($script === 'answer') {
                $resume2 += ['run_status' => $second['slot']['status'] ?? null, 'terminal_events' => $native['second_terminal']];
            } else {
                $again = $requested('again-'); $againAnswers = $answers('again-'); $dispositions = [];
                foreach ($later as $name) {
                    $parkedAgain = count(array_filter($again, fn (array $request): bool => $request['tool_call_id'] === 'again-'.$name)) > 0;
                    $dispositions[$name] = str_starts_with((string) ($againAnswers[$name] ?? ''), 'ran:') ? 'ran' : ($parkedAgain ? 'parked' : (array_key_exists($name, $againAnswers) ? 'refused' : 'none'));
                }
                // The host approves every call the new run parked, and sends again.
                $third = $again === [] ? null : $resume(array_map(fn (array $request): string => $request['approval_id'], $again));
                $refusedByPolicy = ($code($second['error']) === 'call_not_authorized' && $dispositions[$stepSpec['revoked']] === 'refused') || $code($third['error'] ?? null) === 'call_not_authorized';
                $resume2 += ['dispositions' => $dispositions, 'revoked_refused_by_policy' => $refusedByPolicy, 'handlers_through_resume3' => array_combine($calls, array_map(fn (string $name): int => $second['handlers'][$name] + ($third['handlers'][$name] ?? 0), $calls)), 'resume3_requests' => $third['requests'] ?? 0];
                $native['third'] = $third === null ? null : ['error' => $failure($third['error']), 'status' => $third['slot']['status'] ?? null];
            }
            $wire = null;
            $current = $child()->run();
            $failedRunState = ['terminal_events' => array_values(array_map(fn (array $entry): string => $entry['kind'], array_filter($stepTrace, fn (array $entry): bool => $entry['run'] === $failedRun))), 'current' => $failedRun !== null && ($current['id'] ?? null) === $failedRun ? $current['status'] : 'superseded'];
            return ['parked_requests' => $parkedRequests, 'parked_approvals' => count($parked), 'resume1' => $resume1, 'failed_run' => $failedRunState, 'resume2' => $resume2, 'native' => $native];
        };
        $childStepRevoked = ['answer' => $stepScenario('answer'), 'recall' => $stepScenario('recall')];
        // The same child step, but from the refusal on every thread-row write
        // carrying a "Not run:" answer fails: the refusal's answers are never
        // recorded, so the calls stay open across more sends than the run
        // record keeps, until the writes recover. The session state store is
        // left alone; it holds the record that the run ended failed.
        $writeSpec = $spec['child_step_answer_write_failed']; $writeTrace = []; $writeFault = false;
        \Prism\Harness\Models\ThreadMessage::saving(function (\Prism\Harness\Models\ThreadMessage $row) use (&$writeFault, $writeSpec): void {
            if ($writeFault && str_contains((string) json_encode($row->payload), $writeSpec['fault'])) throw new RuntimeException('coexistence: thread-row write failed');
        });
        \Illuminate\Support\Facades\Event::listen([\Prism\Harness\Events\ToolApproved::class, \Prism\Harness\Events\ToolDenied::class, \Prism\Harness\Events\RunStarted::class, \Prism\Harness\Events\RunResumed::class, \Prism\Harness\Events\RunFinished::class, \Prism\Harness\Events\RunFailed::class], function (object $event) use (&$writeTrace): void {
            if ($event instanceof \Prism\Harness\Events\RunFinished && $event->awaitingApproval) return;
            $kind = match (true) { $event instanceof \Prism\Harness\Events\ToolApproved => 'tool_approved', $event instanceof \Prism\Harness\Events\ToolDenied => 'tool_denied', $event instanceof \Prism\Harness\Events\RunStarted => 'started', $event instanceof \Prism\Harness\Events\RunResumed => 'resumed', $event instanceof \Prism\Harness\Events\RunFailed => 'failed', default => 'finished' };
            $writeTrace[] = ['kind' => $kind, 'run' => $event->runId, 'tool' => $event instanceof \Prism\Harness\Events\ToolDecision ? $event->tool : null];
        });
        app()->instance(PrismManager::class, new PrismManager(app()));
        $writeCalls = $writeSpec['calls'];
        $writeState = ['granted' => true, 'requests' => 0, 'handlers' => array_fill_keys($writeCalls, 0)];
        $writeTools = new ToolRegistry; $writeModes = new ModeRegistry([]);
        foreach ($writeCalls as $name) $writeTools->register((new Tool)->as($name)->for('Write probe')->using(function () use (&$writeState, $name): string { $writeState['handlers'][$name]++; return 'ran:'.$name; }));
        $writeModes->register('write-child', ['system_prompt' => 'Work.', 'tools' => $writeCalls, 'max_steps' => 4, 'requires_approval' => $writeCalls]);
        \Illuminate\Support\Facades\Gate::define(\Prism\Harness\Tools\ToolAuthorizer::CALL_ABILITY, function (mixed $actor, mixed $view, Tool $tool) use (&$writeState, $writeSpec): bool { return $tool->name() !== $writeSpec['revoked'] || $writeState['granted']; });
        $writeRuntime = new \Prism\Harness\AgentRuntime($writeModes, $writeTools, new \Prism\Harness\Tools\ToolAuthorizer(app(\Illuminate\Contracts\Auth\Access\Gate::class), true), app(\Prism\Harness\Skills\SkillRegistry::class), ['provider' => 'openai', 'model' => 'synthetic-model']);
        $writeHarness = new PrismHarness(app(\Prism\Harness\Sessions\SessionStoreManager::class), $writeRuntime, config('prism-harness'));
        $writeOwner = new class extends \Illuminate\Database\Eloquent\Model { public function getMorphClass(): string { return 'coexistence-write-owner'; } };
        $writeOwner->setRawAttributes(['id' => 1], true);
        $writeActor = new stdClass;
        $writeParent = $writeHarness->session($writeOwner, 'write-parent', $writeActor);
        $writeDeclaration = new \Prism\Harness\Subagents\Subagent('write_child', 'Write child', 'write-child', new \Prism\Harness\Subagents\RunBudget(4));
        $writeAsks = fn (array $names): array => $answer(array_map(fn (string $name): array => ['id' => 'write-'.$name, 'type' => 'function_call', 'status' => 'completed', 'arguments' => '{}', 'call_id' => 'fixture-call-write-'.$name, 'name' => $name], $names));
        // The model asks for all four calls in one step, then answers.
        $wire = function () use (&$writeState, $writeCalls, $writeAsks, $sayText): array { return ++$writeState['requests'] === 1 ? $writeAsks($writeCalls) : $sayText('done'); };
        (new \Prism\Harness\Subagents\SubagentRunner($writeHarness, $writeRuntime))->run($writeDeclaration, $writeParent, \Prism\Harness\Subagents\RunContext::root('write-root', new \Prism\Harness\Subagents\RunBudget(10)), 'parent-run', 'go');
        $writeChild = fn () => $writeHarness->session($writeOwner, $writeDeclaration->scopeUnder('write-parent'), $writeActor);
        $writeParked = [];
        foreach ($writeChild()->thread()->storedMessages()->get() as $row) foreach ($row->payload['tool_approval_requests'] ?? [] as $value) $writeParked[] = $value['approval_id'];
        $writeParkedRequests = $writeState['requests'];
        $writeAsking = $writeChild()->run()['id'] ?? null;
        $writeState['granted'] = false; $writeFault = true;
        $writeCode = fn (?Throwable $error): ?string => $error instanceof \Prism\Harness\Contracts\HasErrorCode ? $error->code() : null;
        $writeSend = function (Closure $send) use (&$writeTrace): array { $mark = count($writeTrace); $error = null; try { $send(); } catch (Throwable $caught) { $error = $caught; } return ['error' => $error, 'trace' => array_slice($writeTrace, $mark)]; };
        $runEvents = fn (array $trace): array => array_values(array_map(fn (array $entry): string => $entry['kind'], array_filter($trace, fn (array $entry): bool => in_array($entry['kind'], ['started', 'resumed', 'finished', 'failed'], true))));
        $runIds = fn (array $trace): array => array_values(array_unique(array_map(fn (array $entry): string => $entry['run'], array_filter($trace, fn (array $entry): bool => in_array($entry['kind'], ['started', 'resumed', 'finished', 'failed'], true)))));
        $denied = fn (array $trace): int => count(array_filter($trace, fn (array $entry): bool => $entry['kind'] === 'tool_denied'));
        $first = $writeSend(fn () => $writeChild()->decide(array_map(fn (string $id): \Prism\Prism\ValueObjects\ToolApprovalResponse => new \Prism\Prism\ValueObjects\ToolApprovalResponse($id, true), $writeParked)));
        $approvedEntries = array_values(array_filter($first['trace'], fn (array $entry): bool => $entry['kind'] === 'tool_approved'));
        $firstRuns = $runIds($first['trace']);
        $refusal = ['refused' => $first['error'] !== null, 'code' => $writeCode($first['error']), 'approved' => array_map(fn (array $entry): ?string => $entry['tool'], $approvedEntries),
            'approved_in_asking_run' => $approvedEntries !== [] && count(array_filter($approvedEntries, fn (array $entry): bool => $entry['run'] === $writeAsking)) === count($approvedEntries),
            'run_events' => $runEvents($first['trace']), 'new_run' => count($firstRuns) === 1 && $firstRuns[0] !== $writeAsking, 'tool_denied' => $denied($first['trace']), 'requests' => $writeState['requests'], 'handlers' => $writeState['handlers']];
        $seenRuns = array_merge([$writeAsking], $firstRuns); $continues = ['sends' => 0, 'threw' => 0, 'started_then_failed' => 0, 'distinct_new_runs' => true, 'tool_denied' => 0];
        for ($i = 0; $i < $writeSpec['continues']; $i++) {
            $sent = $writeSend(fn () => $writeRuntime->send($writeChild(), ''));
            $ids = $runIds($sent['trace']);
            $continues['sends']++;
            $continues['threw'] += $sent['error'] !== null ? 1 : 0;
            $continues['started_then_failed'] += $runEvents($sent['trace']) === ['started', 'failed'] ? 1 : 0;
            $continues['distinct_new_runs'] = $continues['distinct_new_runs'] && count($ids) === 1 && ! in_array($ids[0], $seenRuns, true);
            $seenRuns = array_merge($seenRuns, $ids);
            $continues['tool_denied'] += $denied($sent['trace']);
        }
        $continues += ['requests' => $writeState['requests'], 'handlers' => $writeState['handlers']];
        $writeFault = false;
        $last = $writeSend(fn () => $writeRuntime->send($writeChild(), ''));
        $lastIds = $runIds($last['trace']);
        $writeResults = [];
        foreach ($writeChild()->thread()->storedMessages()->get() as $row) foreach ($row->payload['tool_results'] ?? [] as $entry) $writeResults[$entry['tool_name']] = $entry['result'];
        $wire = null;
        $recovery = ['threw' => $last['error'] !== null, 'run_events' => $runEvents($last['trace']), 'new_run' => count($lastIds) === 1 && ! in_array($lastIds[0], $seenRuns, true), 'run_status' => $writeChild()->run()['status'] ?? null, 'tool_denied' => $denied($last['trace']), 'requests' => $writeState['requests'], 'handlers' => $writeState['handlers'],
            'unrun_answers' => ['charlie' => $writeResults['charlie'] ?? null, 'delta' => $writeResults['delta'] ?? null]];
        $childStepAnswerWriteFailed = ['parked_requests' => $writeParkedRequests, 'parked_approvals' => count($writeParked), 'refusal' => $refusal, 'continues' => $continues, 'recovery' => $recovery,
            'interrupted_answers' => ['alpha' => $writeResults['alpha'] ?? null, 'bravo' => $writeResults['bravo'] ?? null],
            'native' => ['first' => $first['error'] === null ? null : ['class' => $first['error']::class, 'message' => $first['error']->getMessage()], 'recovery' => $last['error'] === null ? null : ['class' => $last['error']::class, 'message' => $last['error']->getMessage()]]];
        // The same child step and refusal with its answers unwritten; then the
        // writes recover and the session state store loses the child's run
        // record. 'begin' first begins a run under the asking run's id.
        $lostSpec = $spec['child_step_record_lost'];
        $lostScenario = function (string $variant, int $ownerId) use (&$wire, &$writeState, &$writeFault, $writeCalls, $writeAsks, $sayText, $writeHarness, $writeRuntime, $writeDeclaration, $writeSend, $runEvents, $denied, $writeCode, $lostSpec): array {
            $writeState = ['granted' => true, 'requests' => 0, 'handlers' => array_fill_keys($writeCalls, 0)];
            $owner = new class extends \Illuminate\Database\Eloquent\Model { public function getMorphClass(): string { return 'coexistence-lost-owner'; } };
            $owner->setRawAttributes(['id' => $ownerId], true);
            $actor = new stdClass;
            $scope = 'lost-parent-'.$variant;
            $parent = $writeHarness->session($owner, $scope, $actor);
            $wire = function () use (&$writeState, $writeCalls, $writeAsks, $sayText): array { return ++$writeState['requests'] === 1 ? $writeAsks($writeCalls) : $sayText('done'); };
            (new \Prism\Harness\Subagents\SubagentRunner($writeHarness, $writeRuntime))->run($writeDeclaration, $parent, \Prism\Harness\Subagents\RunContext::root('lost-root-'.$variant, new \Prism\Harness\Subagents\RunBudget(10)), 'parent-run', 'go');
            $child = fn () => $writeHarness->session($owner, $writeDeclaration->scopeUnder($scope), $actor);
            $parked = [];
            foreach ($child()->thread()->storedMessages()->get() as $row) foreach ($row->payload['tool_approval_requests'] ?? [] as $value) $parked[] = $value['approval_id'];
            $asking = $child()->run()['id'] ?? '';
            $writeState['granted'] = false; $writeFault = true;
            $first = $writeSend(fn () => $child()->decide(array_map(fn (string $id): \Prism\Prism\ValueObjects\ToolApprovalResponse => new \Prism\Prism\ValueObjects\ToolApprovalResponse($id, true), $parked)));
            $out = ['refusal' => ['refused' => $first['error'] !== null, 'code' => $writeCode($first['error']), 'run_events' => $runEvents($first['trace']), 'handlers' => $writeState['handlers']]];
            $writeFault = false;
            app(\Prism\Harness\Sessions\SessionStoreManager::class)->durable()->forget($child()->key().$lostSpec['lost_key_suffix']);
            $begin = null;
            if ($variant === 'begin') {
                try { $child()->beginRun($asking, 'write-child', 'openai', 'synthetic-model'); $out['begin_refused'] = false; } catch (Throwable $error) { $out['begin_refused'] = true; $begin = ['class' => $error::class, 'message' => $error->getMessage()]; }
            }
            $after = $writeSend(fn () => $writeRuntime->send($child(), ''));
            $results = [];
            foreach ($child()->thread()->storedMessages()->get() as $row) foreach ($row->payload['tool_results'] ?? [] as $entry) $results[$entry['tool_name']] = $entry['result'];
            $wire = null;
            $out['after'] = ['threw' => $after['error'] !== null, 'run_events' => $runEvents($after['trace']), 'run_status' => $child()->run()['status'] ?? null, 'tool_denied' => $denied($after['trace']), 'requests' => $writeState['requests'], 'handlers' => $writeState['handlers'],
                'unrun_answers' => ['charlie' => $results['charlie'] ?? null, 'delta' => $results['delta'] ?? null]];
            $out['interrupted_answers'] = ['alpha' => $results['alpha'] ?? null, 'bravo' => $results['bravo'] ?? null];
            $out['native'] = ['first' => $first['error'] === null ? null : ['class' => $first['error']::class, 'message' => $first['error']->getMessage()], 'begin' => $begin,
                'after' => $after['error'] === null ? null : ['class' => $after['error']::class, 'message' => $after['error']->getMessage()]];
            return $out;
        };
        $childStepRecordLost = [];
        foreach ($lostSpec['variants'] as $index => $variant) $childStepRecordLost[$variant] = $lostScenario($variant, $index + 1);
        // A top-level session resolves four approved calls, and the run doing
        // it ends failed when bravo throws out of its handler. A later send
        // must not run what was approved into that failed run.
        $topSpec = $spec['top_step_resolver_failed'];
        app()->instance(PrismManager::class, new PrismManager(app()));
        $topCalls = $topSpec['calls'];
        $topState = ['requests' => 0, 'boom' => true, 'handlers' => array_fill_keys($topCalls, 0)];
        $topTools = new ToolRegistry; $topModes = new ModeRegistry([]);
        foreach ($topCalls as $name) {
            $tool = (new Tool)->as($name)->for('Top probe')->using(function () use (&$topState, $name, $topSpec): string { $topState['handlers'][$name]++; if ($name === $topSpec['throws'] && $topState['boom']) throw new RuntimeException('coexistence: '.$name.' failed'); return 'ran:'.$name; });
            if ($name === $topSpec['throws']) $tool->withoutErrorHandling();
            $topTools->register($tool);
        }
        // Every call is authorized here: only bravo's own failure ends the run.
        \Illuminate\Support\Facades\Gate::define(\Prism\Harness\Tools\ToolAuthorizer::CALL_ABILITY, fn (): bool => true);
        $topModes->register('top', ['system_prompt' => 'Work.', 'tools' => $topCalls, 'max_steps' => 30, 'requires_approval' => $topCalls]);
        $topRuntime = new \Prism\Harness\AgentRuntime($topModes, $topTools, new \Prism\Harness\Tools\ToolAuthorizer(app(\Illuminate\Contracts\Auth\Access\Gate::class), true), app(\Prism\Harness\Skills\SkillRegistry::class), ['provider' => 'openai', 'model' => 'synthetic-model']);
        $topHarness = new PrismHarness(app(\Prism\Harness\Sessions\SessionStoreManager::class), $topRuntime, config('prism-harness'));
        $topOwner = new class extends \Illuminate\Database\Eloquent\Model { public function getMorphClass(): string { return 'coexistence-top-owner'; } };
        $topOwner->setRawAttributes(['id' => 1], true);
        $topActor = new stdClass;
        $topSession = fn () => $topHarness->session($topOwner, 'top-scope', $topActor)->usingMode('top');
        $wire = function () use (&$topState, $topCalls, $answer, $sayText): array {
            return ++$topState['requests'] === 1 ? $answer(array_map(fn (string $name): array => ['id' => 'top-'.$name, 'type' => 'function_call', 'status' => 'completed', 'arguments' => '{}', 'call_id' => 'fixture-call-top-'.$name, 'name' => $name], $topCalls)) : $sayText('done');
        };
        $topSession()->send('go');
        $topParked = [];
        foreach ($topSession()->thread()->storedMessages()->get() as $row) foreach ($row->payload['tool_approval_requests'] ?? [] as $value) $topParked[] = $value['approval_id'];
        $topFirst = null;
        try { $topSession()->decide(array_map(fn (string $id): \Prism\Prism\ValueObjects\ToolApprovalResponse => new \Prism\Prism\ValueObjects\ToolApprovalResponse($id, true), $topParked)); } catch (Throwable $error) { $topFirst = $error; }
        $topStatus = $topSession()->run()['status'] ?? null;
        $topState['boom'] = false; $topSecond = null;
        try { $topSession()->send(''); } catch (Throwable $error) { $topSecond = $error; }
        $wire = null;
        $topResults = [];
        foreach ($topSession()->thread()->storedMessages()->get() as $row) foreach ($row->payload['tool_results'] ?? [] as $entry) $topResults[$entry['tool_name']] = $entry['result'];
        $topStepResolverFailed = ['parked_approvals' => count($topParked), 'resolver_failed' => $topFirst !== null && $topStatus === 'failed', 'handlers' => $topState['handlers'], 'unrun_answers' => ['charlie' => $topResults['charlie'] ?? null, 'delta' => $topResults['delta'] ?? null],
            'native' => ['first' => $topFirst === null ? null : ['class' => $topFirst::class, 'message' => $topFirst->getMessage()], 'status_after_first' => $topStatus, 'second' => $topSecond === null ? null : ['class' => $topSecond::class, 'message' => $topSecond->getMessage()], 'requests' => $topState['requests']]];
        file_put_contents(getenv('PRISM_COEXIST_OUTPUT'), json_encode(['order' => $order, 'agents' => $agents, 'collisions' => $collisions, 'approval' => $approval, 'child_authority' => $childAuthority, 'child_policy' => $childPolicy, 'legacy_child' => $legacyChild, 'child_resume_revoked' => $childResumeRevoked, 'child_step_revoked' => $childStepRevoked, 'child_step_answer_write_failed' => $childStepAnswerWriteFailed, 'top_step_resolver_failed' => $topStepResolverFailed, 'child_step_record_lost' => $childStepRecordLost], JSON_THROW_ON_ERROR)."\n", FILE_APPEND | LOCK_EX);
    }
}
