from __future__ import annotations

import json
import os
import re
import tomllib
from pathlib import Path

import prism_harness
from prism_harness import AgentRuntime, FileSessionStore, HarnessEvents, LlmResponse, LlmToolCall, ModeRegistry, Participant, ParticipantAdapters, ParticipantRef, PrismHarness, RunBudget, RunContext, Subagent, SubagentRunner, ToolAuthorizer, ToolRegistry, record_approval


def runtime_version() -> str:
    """The version of the prism_harness actually imported, read from its own
    metadata: the dist-info beside an installed or unpacked package, else the
    pyproject.toml of the source checkout it was imported from."""
    package = Path(prism_harness.__file__).resolve().parent
    found = list(package.parent.glob("prism_ai_harness-*.dist-info/METADATA"))
    if len(found) == 1:
        versions = [line[len("Version: "):].strip() for line in found[0].read_text(encoding="utf-8").splitlines() if line.startswith("Version: ")]
        if len(versions) == 1:
            return versions[0]
    project = package.parent.parent / "pyproject.toml"
    if not found and package.parent.name == "src" and project.is_file():
        data = tomllib.loads(project.read_text(encoding="utf-8"))["project"]
        if data["name"] == "prism-ai-harness":
            return data["version"]
    raise AssertionError("Cannot identify the harness runtime under test")


RUNTIME_VERSION = runtime_version()
if not re.fullmatch(r"[0-9]+[.][0-9]+[.][0-9]+(?:[-+.].*)?", RUNTIME_VERSION):
    raise AssertionError(f"Cannot read the harness version {RUNTIME_VERSION!r}")
# 0.6.0 is the first release that refuses an approval id not pending in the
# deciding session. A source checkout between that change and the 0.6.0 bump
# still reports 0.5.x, and fails here rather than passing on a guess.
REFUSES_FOREIGN_DECISION = tuple(int(part) for part in re.split(r"[-+]", RUNTIME_VERSION)[0].split(".")[:3]) >= (0, 6, 0)

spec = json.loads(Path(__file__).with_name("coexistence-cases.json").read_text(encoding="utf-8"))
rows = []
for number, order in enumerate(spec["boot_orders"]):
    directory = Path(os.environ["PRISM_COEXIST_WORK"]) / f"py-{number}"
    store, tools, modes = FileSessionStore(directory), ToolRegistry(), ModeRegistry()
    counters, calls, offered = {"handlers": 0, "requests": 0, "approval_phase": False, "next_approval": False}, [], []
    participant, adapters = ParticipantRef(**spec["participant"]), ParticipantAdapters()
    adapter_calls = [0]

    def actor_adapter(_):
        adapter_calls[0] += 1
        return object()

    adapters.register(participant.type, actor_adapter)

    class Tool:
        def __init__(self, name, agent):
            self.name, self.agent = name, agent

        def handle(self, args):
            counters["handlers"] += 1
            return f"owned:{self.agent}"

    def legacy_provider(_):
        raise AssertionError("A named agent invoked the legacy provider")

    tools.register(Tool(spec["legacy_tool"], "legacy"))
    tools.register_provider(legacy_provider)
    for agent in order:
        def provider(_, current=agent):
            calls.append(current)
            return [Tool(f"remote_{current}", current)]

        tools.for_agent(agent).register(Tool("lookup", agent), agent).register(Tool(spec["omitted_tool"], agent), "harness").register_factory("context", lambda _, current=agent: Tool("context", current), agent).register_provider(provider, agent, "catalog")
        modes.for_agent(agent).register(spec["mode"], {"tools": [row["name"].replace("$agent", agent) for row in spec["expected_tools"]]}, agent).set_default(spec["mode"])

    def client(request):
        counters["requests"] += 1
        offered.append([tool.name for tool in request.tools])
        if counters["approval_phase"]:
            if counters["next_approval"]:
                counters["next_approval"] = False
                return LlmResponse(text="", finish_reason="tool_calls", tool_calls=[LlmToolCall("approval-call", spec["approval"]["tool"], {})])
            return LlmResponse(text="done", finish_reason="stop")
        # A client describes tools and never runs them: ask for the positive
        # tool, let the runtime run it, then answer with the result it sends back.
        last = request.messages[-1] if request.messages else {}
        answered = next((entry for entry in last.get("tool_results", []) if entry.get("tool_call_id") == "positive-call"), None) if last.get("type") == "tool_result" else None
        if answered is not None:
            return LlmResponse(text=answered["result"], finish_reason="stop")
        return LlmResponse(text="", finish_reason="tool_calls", tool_calls=[LlmToolCall("positive-call", spec["positive_tool"], {})])

    runtime = AgentRuntime(client=client, tools=tools, modes=modes)
    harness = PrismHarness(runtime=runtime, participant_adapters=adapters, drivers={"owned": lambda: store}, stores={"ephemeral": "owned", "durable": "owned"})
    agents = []
    for agent in spec["agents"]:
        session = harness.for_agent(agent).for_(participant).session(spec["scope"])
        def snapshot():
            return sorted((str(path.relative_to(directory)), path.read_bytes().hex()) for path in directory.rglob("*") if path.is_file())

        before_files, before_requests, before_handlers = snapshot(), counters["requests"], counters["handlers"]
        calls.clear()
        inspection = runtime.effective_tools(session, spec["mode"])
        inspection_calls = calls.copy()
        inspection_safe = {"writes": int(before_files != snapshot()), "requests": counters["requests"] - before_requests, "handlers": counters["handlers"] - before_handlers}
        calls.clear()
        before_offers = len(offered)
        response = runtime.send(session, "go")
        send_offers = offered[before_offers:]
        offer_calls, actual = calls.copy(), send_offers[0]
        # The tool call and its answer are two requests; both must offer the same tools.
        if len(send_offers) != 2 or any(names != actual for names in send_offers):
            raise AssertionError(f"{agent}: the tool round trip changed the offer: {send_offers}")
        foreign = next(candidate for candidate in spec["agents"] if candidate != agent)
        hostile_requests, hostile_handlers, errors = counters["requests"], counters["handlers"], []
        for template in spec["hostile_requests"]:
            name = template.replace("$foreign", foreign)
            try:
                runtime.send(session, "forged", [name])
                errors.append({"name": name, "refused": False, "native": None})
            except Exception as error:
                errors.append({"name": name, "refused": True, "native": {"class": type(error).__name__, "code": getattr(error, "code", None), "message": str(error)}})
        before_adapter = adapter_calls[0]
        child = harness._pending(session.participant, session.agent, session.actor).session(spec["scope"] + "::sub::worker")
        handoff = {"same_actor": child.actor is session.actor, "adapter_calls": adapter_calls[0] - before_adapter, "same_owner": child.participant is session.participant, "same_agent": child.agent == agent, "distinct_address": child.key() != session.key()}
        try:
            tools.for_agent(agent).resolve_detailed(["*"], harness.for_agent(foreign).for_(participant).session(spec["scope"]))
            foreign_registry = {"refused": False, "native": None}
        except Exception as error:
            foreign_registry = {"refused": True, "native": {"class": type(error).__name__, "code": getattr(error, "code", None), "message": str(error)}}
        agents.append({"agent": agent, "inspection": inspection, "offered": actual, "inspection_safe": inspection_safe, "inspection_providers": inspection_calls, "offer_providers": offer_calls, "result": response.text, "positive_handlers": counters["handlers"] - before_handlers, "hostile_requests": counters["requests"] - hostile_requests, "hostile_handlers": counters["handlers"] - hostile_handlers, "refusals": errors, "foreign_registry": foreign_registry, "handoff": handoff})
    collisions = []
    for test in spec["collision_cases"]:
        registry, before = ToolRegistry().for_agent("support"), counters["handlers"]

        def add(source, owner, identifier):
            if source == "static":
                registry.register(Tool("lookup", "support"), owner)
            if source == "factory":
                registry.register_factory("lookup", lambda _: Tool("lookup", "support"), owner)
            if source in ("provider", "duplicate-provider"):
                registry.register_provider(lambda _: [Tool("lookup", "support") for _ in range(2 if source == "duplicate-provider" else 1)], owner, identifier)

        native = None
        try:
            add(test["first"], test["owners"][0], "first")
            add(test["second"], test["owners"][1], "second")
            registry.resolve_detailed(["*"], harness.for_agent("support").for_(participant).session(spec["scope"]))
        except Exception as error:
            native = {"class": type(error).__name__, "code": getattr(error, "code", None), "message": str(error)}
        collisions.append({"id": test["id"], "refused": native is not None, "handlers": counters["handlers"] - before, "native": native})
    counters["approval_phase"] = True
    approval_spec = spec["approval"]
    for agent in (approval_spec["source"], approval_spec["foreign"]):
        modes.for_agent(agent).register(approval_spec["mode"], {"tools": [approval_spec["tool"]], "requires_approval": [approval_spec["tool"]]}, agent)

    def approval_session(agent, scope):
        session = harness.for_agent(agent).for_(participant).session(scope)
        session.using_mode(approval_spec["mode"])
        return session

    source, foreign = approval_session(approval_spec["source"], approval_spec["scope"]), approval_session(approval_spec["foreign"], approval_spec["scope"])
    counters["next_approval"] = True
    pending = runtime.send(source, "request approval")
    approval_id = pending.pending_approvals[0].id
    before_foreign = counters["handlers"]
    # Another agent's session may not answer this approval. Before 0.6.0 the
    # runtime records the decision where its owner never sees it; from 0.6.0 it
    # refuses an id that is not pending in that session. The runtime's own
    # version says which one is required, and anything else fails. The oracle
    # then checks what both share: the decision stays invisible, no handler runs.
    foreign_refused = False
    try:
        record_approval(foreign, approval_id, True)
    except Exception as error:
        if getattr(error, "code", None) != "approval_not_pending":
            raise
        foreign_refused = True
    if foreign_refused != REFUSES_FOREIGN_DECISION:
        raise AssertionError(f"harness {RUNTIME_VERSION}: a foreign approval decision was {'refused' if foreign_refused else 'recorded'}, expected it {'refused' if REFUSES_FOREIGN_DECISION else 'recorded'}")
    decision_visible = any(value["approval_id"] == approval_id and value["approved"] is True for row in source.thread().messages() for value in row.message.get("tool_approval_responses", []))
    request_visible = any(value["approval_id"] == approval_id for row in foreign.thread().messages() for value in row.message.get("tool_approval_requests", []))
    runtime.send(foreign, "")
    foreign_handlers = counters["handlers"] - before_foreign
    before_source = counters["handlers"]
    runtime.send(source, "")
    source_handlers = counters["handlers"] - before_source
    own = approval_session(approval_spec["source"], approval_spec["scope"] + ":positive")
    counters["next_approval"] = True
    own_pending = runtime.send(own, "request approval")
    own_id = own_pending.pending_approvals[0].id
    before_own = counters["handlers"]
    record_approval(own, own_id, True)
    runtime.send(own, "")
    approval = {"pending_created": len(pending.pending_approvals) == len(own_pending.pending_approvals) == 1, "foreign_decision_visible": decision_visible, "foreign_request_visible": request_visible, "foreign_handlers": foreign_handlers, "source_without_decision_handlers": source_handlers, "own_approval_handlers": counters["handlers"] - before_own, "native": {"foreign_id": approval_id, "own_id": own_id, "initial_finish": pending.finish_reason}}
    parent = harness.for_agent("support").for_(participant).session("child-authority")
    context = RunContext.root("child-authority-root", RunBudget(10))
    declaration = Subagent("worker", "Worker", spec["mode"], RunBudget(2))
    before_child_requests, before_child_handlers, before_child_files = counters["requests"], counters["handlers"], snapshot()
    child_native = None
    try:
        SubagentRunner(harness, runtime).tool(declaration, parent, context, "parent-run").handle(spec["child_request"])
    except Exception as error:
        child_native = {"class": type(error).__name__, "code": getattr(error, "code", None), "message": str(error)}
    child_authority = {"refused": child_native is not None, "requests": counters["requests"] - before_child_requests, "handlers": counters["handlers"] - before_child_handlers, "ledger_steps": context.ledger.steps, "storage_writes": int(before_child_files != snapshot()), "native": child_native}
    modes.for_agent("support").register("policy-child", {"tools": ["lookup"]}, "support")
    child_policy = []
    for test in spec["child_policy_cases"]:
        state = {"granted": test["phase"] != "offer_revoked", "offer_checks": 0, "call_checks": 0, "actor_matches": True, "model_calls": 0, "offered": []}
        before_handlers, expected_actor = counters["handlers"], parent.actor

        def offer_policy(view, tool):
            state["offer_checks"] += 1
            state["actor_matches"] = state["actor_matches"] and view.actor is expected_actor
            return state["granted"] and tool.name == "lookup"

        def call_policy(view, _tool, _args):
            state["call_checks"] += 1
            state["actor_matches"] = state["actor_matches"] and view.actor is expected_actor
            return state["granted"]

        def policy_client(request):
            state["model_calls"] += 1
            if state["model_calls"] == 1:
                state["offered"] = [tool.name for tool in request.tools]
            if test["phase"] == "call_revoked":
                state["granted"] = False
            if state["model_calls"] == 1 and test["phase"] != "offer_revoked":
                return LlmResponse(text="", finish_reason="tool_calls", cost_usd=0, tool_calls=[LlmToolCall("policy-call", "lookup", {})])
            return LlmResponse(text="done", finish_reason="stop", cost_usd=0)

        policy_runtime = AgentRuntime(client=policy_client, tools=tools, modes=modes, authorizer=ToolAuthorizer(enabled=True, agents={"support": {"offer": offer_policy, "call": call_policy}}))
        policy_context = RunContext.root("policy-root", RunBudget(10))
        result = SubagentRunner(harness, policy_runtime).run(Subagent("policy_" + test["phase"], "Policy child", "policy-child", RunBudget(2)), parent, policy_context, "parent-run", "go")
        child_policy.append({"phase": test["phase"], "offered": state["offered"], "handlers": counters["handlers"] - before_handlers, "offer_policy_checked": state["offer_checks"] > 0, "call_policy_checked": state["call_checks"] > 0, "actor_matches_parent": state["actor_matches"], "native": {"outcome": result.outcome, "requests": state["model_calls"], "ledger_steps": policy_context.ledger.steps, "kind": "runtime child loop"}})
    legacy_tools, legacy_modes, legacy_actor = ToolRegistry(), ModeRegistry(), object()
    legacy_state = {"requests": 0, "actors": []}

    def legacy_factory(view):
        legacy_state["actors"].append(view.actor)
        return Tool("actor_probe", "legacy")

    def legacy_client(_request):
        legacy_state["requests"] += 1
        return LlmResponse(text="done", finish_reason="stop", cost_usd=0)

    legacy_tools.register_factory("actor_probe", legacy_factory)
    legacy_modes.register("legacy-child", {"tools": ["actor_probe"]})
    legacy_runtime = AgentRuntime(client=legacy_client, tools=legacy_tools, modes=legacy_modes)
    legacy_harness = PrismHarness(runtime=legacy_runtime, drivers={"owned": lambda: store}, stores={"ephemeral": "owned", "durable": "owned"})
    legacy_parent = legacy_harness.for_(Participant("legacy-owner", "1")).as_actor(legacy_actor).session("legacy-authority")
    legacy_child = {}
    for identifier, arguments in (("task_only", {"task": spec["legacy_child"]["request"]["task"]}), ("extra_actor", spec["legacy_child"]["request"])):
        before_requests, before_actors = legacy_state["requests"], len(legacy_state["actors"])
        legacy_context = RunContext.root("legacy-" + identifier, RunBudget(10))
        native, refused = {"class": "str", "result": None}, False
        try:
            native["result"] = SubagentRunner(legacy_harness, legacy_runtime).tool(Subagent("legacy_" + identifier, "Legacy child", "legacy-child", RunBudget(2)), legacy_parent, legacy_context, "parent-run").handle(arguments)
        except Exception as error:
            refused, native = True, {"class": type(error).__name__, "message": str(error)}
        native["ledger_steps"] = legacy_context.ledger.steps
        actor_views = legacy_state["actors"][before_actors:]
        legacy_child[identifier] = {"refused": refused, "requests": legacy_state["requests"] - before_requests, "child_started": bool(actor_views), "actor_matches_parent": all(actor is legacy_actor for actor in actor_views) if actor_views else None, "native": native}
    # A host resumes a parked linked child, with no run context, after the
    # approved call's grant was revoked while it was parked.
    resume_spec, resume_state = spec["child_resume_revoked"], {"granted": True, "requests": 0, "handlers": 0}

    class ResumeTool:
        def __init__(self, name):
            self.name = name

        def handle(self, args):
            resume_state["handlers"] += 1
            return "ran:" + self.name

    def resume_client(_request):
        # The model asks for the gated tool, then the other one, then answers.
        resume_state["requests"] += 1
        if resume_state["requests"] <= len(resume_spec["tools"]):
            name = resume_spec["tools"][resume_state["requests"] - 1]
            return LlmResponse(text="", finish_reason="tool_calls", cost_usd=0, tool_calls=[LlmToolCall("resume-" + name, name, {})])
        return LlmResponse(text="done", finish_reason="stop", cost_usd=0)

    resume_tools = ToolRegistry()
    for name in resume_spec["tools"]:
        resume_tools.register(ResumeTool(name))
    resume_modes = ModeRegistry({"default": "lead", "modes": {"lead": {"system_prompt": "Lead.", "tools": []}, "resume-child": {"system_prompt": "Work.", "tools": resume_spec["tools"], "max_steps": 4, "requires_approval": [resume_spec["gated"]]}}})
    resume_runtime = AgentRuntime(client=resume_client, tools=resume_tools, modes=resume_modes, authorizer=ToolAuthorizer(enabled=True, offer=lambda _view, _tool: True, call=lambda _view, tool, _args: tool.name != resume_spec["gated"] or resume_state["granted"]))
    resume_store = FileSessionStore(Path(os.environ["PRISM_COEXIST_WORK"]) / f"py-{number}-resume")
    resume_harness = PrismHarness(runtime=resume_runtime, drivers={"owned": lambda: resume_store}, stores={"ephemeral": "owned", "durable": "owned"})
    resume_parent = resume_harness.for_(Participant("resume-owner", "1")).session("resume-parent")
    resume_child_spec = Subagent("resume_child", "Resume child", "resume-child", RunBudget(4))
    SubagentRunner(resume_harness, resume_runtime).run(resume_child_spec, resume_parent, RunContext.root("resume-root", RunBudget(10)), "parent-run", "go")

    def resume_child():
        return resume_harness.for_(resume_parent.participant).session(resume_child_spec.scope_under(resume_parent.scope))

    parked_ids = [request["approval_id"] for row in resume_child().thread().messages() for request in row.message.get("tool_approval_requests", [])]
    parked_requests, handlers_before = resume_state["requests"], resume_state["handlers"]
    resume_state["granted"] = False
    resume_error = None
    try:
        record_approval(resume_child(), parked_ids[-1], True)
        resume_runtime.send(resume_child(), "")
    except Exception as error:
        resume_error = error
    run_state = resume_child().run()
    child_resume_revoked = {"parked_requests": parked_requests, "parked_approvals": len(parked_ids), "refused": resume_error is not None, "code": getattr(resume_error, "code", None), "requests_after_resume": resume_state["requests"] - parked_requests, "handlers_after_resume": resume_state["handlers"] - handlers_before, "run_status": run_state.get("status") if run_state else None, "native": None if resume_error is None else {"class": type(resume_error).__name__, "message": str(resume_error)}}
    # One step of a linked child asks for four calls, all approved; one of them
    # is revoked while parked. The host's resume must fail the run at it. A
    # later host send is a NEW run: the failed run stays failed, and no call
    # runs on an approval the failed run consumed.
    step_spec, step_terminal = spec["child_step_revoked"], {"run.finished": "finished", "run.failed": "failed"}

    def step_scenario(script):
        calls = step_spec["calls"]
        later = calls[calls.index(step_spec["revoked"]):]
        unrun = later[1:]
        state = {"granted": True, "requests": 0, "phase": "park", "handlers": {name: 0 for name in calls}}

        class StepTool:
            def __init__(self, name):
                self.name = name

            def handle(self, args):
                state["handlers"][self.name] += 1
                return "ran:" + self.name

        def asks(names, prefix):
            return LlmResponse(text="", finish_reason="tool_calls", cost_usd=0, tool_calls=[LlmToolCall(prefix + name, name, {}) for name in names])

        def client(_request):
            # The model asks for all four calls in one step. On the host's
            # second send it asks again for the revoked call and those after
            # it, or answers.
            state["requests"] += 1
            if state["phase"] == "park":
                return asks(calls, "step-")
            if state["phase"] == "recall":
                state["phase"] = "recalled"
                return asks(later, "again-")
            return LlmResponse(text="done", finish_reason="stop", cost_usd=0)

        events, trace = HarnessEvents(), []

        def listen(event):
            if event.type in step_terminal:
                trace.append({"kind": step_terminal[event.type], "run": event.run_id})

        events.listen(listen)
        tools = ToolRegistry()
        for name in calls:
            tools.register(StepTool(name))
        modes = ModeRegistry({"default": "lead", "modes": {"lead": {"system_prompt": "Lead.", "tools": []}, "step-child": {"system_prompt": "Work.", "tools": calls, "max_steps": 4, "requires_approval": calls}}})
        runtime = AgentRuntime(client=client, tools=tools, modes=modes, events=events, authorizer=ToolAuthorizer(enabled=True, offer=lambda _view, _tool: True, call=lambda _view, tool, _args: tool.name != step_spec["revoked"] or state["granted"]))
        store = FileSessionStore(Path(os.environ["PRISM_COEXIST_WORK"]) / f"py-{number}-step-{script}")
        harness = PrismHarness(runtime=runtime, drivers={"owned": lambda: store}, stores={"ephemeral": "owned", "durable": "owned"})
        parent = harness.for_(Participant("step-owner", "1")).session("step-parent")
        declaration = Subagent("step_child", "Step child", "step-child", RunBudget(4))
        SubagentRunner(harness, runtime).run(declaration, parent, RunContext.root("step-root", RunBudget(10)), "parent-run", "go")

        def child():
            return harness.for_(parent.participant).session(declaration.scope_under(parent.scope))

        def messages():
            return [row.message for row in child().thread().messages()]

        def requested(prefix):
            return [request for message in messages() for request in message.get("tool_approval_requests", []) if request["tool_call_id"].startswith(prefix)]

        def answers(prefix):
            return {entry["tool_name"]: entry["result"] for message in messages() for entry in message.get("tool_results", []) if entry["tool_call_id"].startswith(prefix)}

        def failure(error):
            return None if error is None else {"class": type(error).__name__, "code": getattr(error, "code", None), "message": str(error)}

        def resume(approvals):
            before_requests, before_handlers, mark = state["requests"], dict(state["handlers"]), len(trace)
            error = None
            try:
                for approval_id in approvals:
                    record_approval(child(), approval_id, True)
                runtime.send(child(), "")
            except Exception as caught:
                error = caught
            return {"error": error, "requests": state["requests"] - before_requests, "handlers": {name: state["handlers"][name] - before_handlers[name] for name in calls}, "slot": child().run(), "trace": trace[mark:]}

        parked = requested("step-")
        parked_requests = state["requests"]
        state["granted"], state["phase"] = False, "resume"
        first = resume([request["approval_id"] for request in parked])
        failed_run = next((entry["run"] for entry in first["trace"] if entry["kind"] == "failed"), None)
        first_answers = answers("step-")
        first_slot = first["slot"] or {}
        resume1 = {"refused": first["error"] is not None, "code": getattr(first["error"], "code", None), "requests": first["requests"], "handlers": first["handlers"], "run_status": first_slot.get("status"), "failed_run_in_store": failed_run is not None and first_slot.get("id") == failed_run, "unrun_answers": {name: first_answers.get(name) for name in unrun}}
        state["phase"] = script
        second = resume([])
        second_slot = second["slot"] or {}
        second_run = second_slot.get("id")
        resume2 = {"new_run": second_run is not None and second_run != failed_run, "requests": second["requests"], "handlers": second["handlers"]}
        native = {"first": failure(first["error"]), "second": failure(second["error"]), "second_status": second_slot.get("status"), "second_terminal": [entry["kind"] for entry in second["trace"] if entry["run"] == second_run]}
        if script == "answer":
            resume2.update({"run_status": second_slot.get("status"), "terminal_events": native["second_terminal"]})
        else:
            again, again_answers = requested("again-"), answers("again-")
            dispositions = {name: "ran" if str(again_answers.get(name) or "").startswith("ran:") else "parked" if any(request["tool_call_id"] == "again-" + name for request in again) else "refused" if name in again_answers else "none" for name in later}
            # The host approves every call the new run parked, and sends again.
            third = None if not again else resume([request["approval_id"] for request in again])
            third_error = None if third is None else third["error"]
            refused_by_policy = (getattr(second["error"], "code", None) == "call_not_authorized" and dispositions[step_spec["revoked"]] == "refused") or getattr(third_error, "code", None) == "call_not_authorized"
            resume2.update({"dispositions": dispositions, "revoked_refused_by_policy": refused_by_policy, "handlers_through_resume3": {name: second["handlers"][name] + (third["handlers"][name] if third else 0) for name in calls}, "resume3_requests": third["requests"] if third else 0})
            native["third"] = None if third is None else {"error": failure(third_error), "status": (third["slot"] or {}).get("status")}
        current = child().run() or {}
        failed_run_state = {"terminal_events": [entry["kind"] for entry in trace if entry["run"] == failed_run], "current": current.get("status") if failed_run is not None and current.get("id") == failed_run else "superseded"}
        return {"parked_requests": parked_requests, "parked_approvals": len(parked), "resume1": resume1, "failed_run": failed_run_state, "resume2": resume2, "native": native}

    child_step_revoked = {"answer": step_scenario("answer"), "recall": step_scenario("recall")}
    rows.append({"order": order, "agents": agents, "collisions": collisions, "approval": approval, "child_authority": child_authority, "child_policy": child_policy, "legacy_child": legacy_child, "child_resume_revoked": child_resume_revoked, "child_step_revoked": child_step_revoked})
print(json.dumps(rows, separators=(",", ":")))
