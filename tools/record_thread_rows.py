#!/usr/bin/env python3
"""Record the Python rows in suites/harness-thread-rows/cases.json.

Runs prism-harness-py's real ``assistant_row()``, ``tool_result_row()`` and
``thread_view()`` -- the builders AgentRuntime records with and the view it
replays -- on each case.

The case file is edited as TEXT, replacing each ``"py": ...`` string in place and
recomputing ``agrees``, so the recorder cannot reformat or retype the rows it
records.

    PRISM_HARNESS_PY=../prism-harness-py python tools/record_thread_rows.py [--check]
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tomllib
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
HARNESS = Path(os.environ.get("PRISM_HARNESS_PY", ROOT.parent / "prism-harness-py"))
sys.path.insert(0, str(HARNESS / "src"))

from prism_harness import (  # noqa: E402
    ToolCallInput,
    assistant_row,
    ended_by_start_row,
    thread_view,
    tool_result_row,
)
from prism_harness.plans.thread_facts import approval_decisions  # noqa: E402
from prism_harness.thread_rows import (  # noqa: E402
    answering_step,
    as_ran,
    bound_step,
    call_results,
    ended_approval_ids,
    new_results,
    owned_rows,
    paired_requests,
    pending_approval_ids,
    placed_rows,
    started_row,
    step_calls,
)
from prism_harness.tool_arguments import usable_arguments  # noqa: E402
from prism_harness.errors import HarnessError  # noqa: E402

try:  # a build with wire ids
    from prism_harness.wire_ids import with_wire_ids  # noqa: E402
except ModuleNotFoundError as missing:  # pragma: no cover - an earlier build
    # Only the module itself missing reads as an earlier build; an error inside it stops the run.
    if missing.name != "prism_harness.wire_ids":
        raise
    with_wire_ids = None


class NotRecordable(Exception):
    """A case this recorder does not produce (it is left out of a recording)."""


def rows_for(case: dict[str, Any]) -> list[Any]:
    """The same conversion prism-harness-py/tests/test_thread_rows_corpus.py makes
    (a verbatim copy of that test's rows_for; update both together)."""
    if case.get("read") == "approval_states":
        # Which approvals read ended by a runner start (G-387 round 13), read
        # from the stored rows by the harness's own reader, one entry per id
        # asked about, in order.
        ended = ended_approval_ids(case["stored"])
        return [
            {"approval_id": approval, "ended_by_start": approval in ended}
            for approval in case["approvals"]
        ]

    if case.get("read") == "call_outcomes":
        # 0.6.0 (G-387 round 16): whether each call of the step at 1-based
        # ``step`` has an outcome among the rows it owns, paired as every
        # reader pairs results.
        at = case["step"] - 1
        answered = call_results(step_calls(case["stored"][at]), owned_rows(case["stored"], at))
        return [index in answered for index in range(len(step_calls(case["stored"][at])))]

    if case.get("read") == "approval_reads":
        # 0.6.0: what each approval reads: pending, and the decision that
        # stands (true, false, or none).
        stored = case["stored"]
        pending = pending_approval_ids(stored)
        decided = approval_decisions(stored)
        return [
            {
                "approval_id": approval,
                "pending": approval in pending,
                "decision": decided.get(approval),
            }
            for approval in case["approvals"]
        ]

    if "in_run" in case:
        # 0.10.0: a case the REAL runtime runs. This recorder reads rows; a
        # port records an in_run case from its own corpus test.
        raise NotRecordable("in_run")

    if "fold" in case:
        return thread_view(case["fold"])

    if "place" in case:
        # 0.5.1 (G-387 round 15): the rows AS STORED, ``harness: true`` on a
        # row the harness wrote, positions 1-based by index; what a provider
        # is sent (the harness's own placement, then the fold), as a READER
        # takes it: a tail step's open calls are left open.
        # 0.10.0: what is SENT, every call under a wire id no earlier row of
        # the request used (as the port's corpus test reads it), on a build
        # that has wire ids; a request the harness refuses to send is recorded
        # as the refusal, {"refused": "<code>"}.
        if with_wire_ids is None:
            return placed_rows(case["place"])
        try:
            return with_wire_ids(placed_rows(case["place"]))
        except HarnessError as refused:
            # Only the refusal a request view makes is recorded; any other error stops the run.
            if refused.code != "duplicate_tool_call_id":
                raise
            return {"refused": refused.code}

    spec = case["input"]

    if spec["write"] == "answer":
        # 0.6.0: the answer row the resolver writes for the step at
        # ``position``: only the results the step does not hold yet, the
        # decisions, and the step's mark when a result is kept.
        stored = spec["stored"]
        at = spec["position"] - 1
        row = tool_result_row(new_results(stored, at, spec["results"]), spec["decisions"])
        if not row["tool_results"] and not row["tool_approval_responses"]:
            return []
        return [answering_step(row, spec["position"]) if row["tool_results"] else row]

    if spec["write"] == "started":
        # The write-ahead row the resolver records before it runs a call.
        return [
            started_row(
                {"id": spec["tool_call_id"], "name": spec["tool_name"]},
                spec["approval_id"],
                spec["position"],
            )
        ]

    if spec["write"] == "ended_by_start":
        # The row a runner start's task row closes a child's pending calls
        # with (G-387): the harness's own writer, handed the calls and each
        # call's own approval, paired as the runtime pairs the parked step.
        step = {
            "tool_calls": spec["tool_calls"],
            "tool_approval_requests": spec["approval_requests"],
        }
        own: dict[int, str] = {
            index: request["approval_id"]
            for request, index in paired_requests(step)
            if index is not None
        }
        return [
            ended_by_start_row(
                [
                    ToolCallInput(
                        id=call["id"],
                        name=call["name"],
                        arguments=call["arguments"],
                        result_id=call.get("result_id"),
                    )
                    for call in spec["tool_calls"]
                ],
                [own.get(index) for index in range(len(spec["tool_calls"]))],
            )
        ]

    if spec["write"] == "model_call":
        # 0.9.0: a model call as the thread STORES it (what ran: the object
        # core runs it with, or the marker, flagged), with its OpenAI
        # function_call item carrying the raw text as the provider sent it;
        # then core's own decision: whether it runs, and with what.
        usable = usable_arguments(spec["arguments"])
        return [
            as_ran(
                assistant_row(
                    "",
                    [
                        ToolCallInput(
                            id=spec["id"],
                            name=spec["tool"],
                            arguments=spec["arguments"],
                            result_id=spec["result_id"],
                        )
                    ],
                    {
                        "output_items": [
                            {
                                "id": spec["id"],
                                "type": "function_call",
                                "status": "completed",
                                "arguments": spec["arguments"],
                                "call_id": spec["result_id"],
                                "name": spec["tool"],
                            }
                        ]
                    },
                )
            ),
            {"runs": usable is not None, "runs_with": usable},
        ]

    if spec["write"] == "assistant":
        # ``bind`` (0.5.1): the step as the thread stores it, each request
        # bound to its call (``harness_call``). Each call stored as what ran,
        # in the row and its tool-call items (0.9.0, as the thread writes it).
        bind = bound_step if spec.get("bind") else (lambda row: row)
        return [
            bind(
                as_ran(
                    assistant_row(
                        spec["content"],
                        [
                            ToolCallInput(
                                id=call["id"],
                                name=call["name"],
                                arguments=call["arguments"],
                                result_id=call.get("result_id"),
                                reasoning_id=call.get("reasoning_id"),
                                reasoning_summary=call.get("reasoning_summary"),
                            )
                            for call in spec["tool_calls"]
                        ],
                        spec["additional_content"],
                        spec["approval_requests"],
                    )
                )
            )
        ]

    return [
        tool_result_row(
            [
                {
                    "tool_call_id": result["tool_call_id"],
                    "tool_name": result["tool_name"],
                    "args": result["args"],
                    "result": result["result"],
                    "tool_call_result_id": result.get("tool_call_result_id"),
                    "artifacts": [],
                }
                for result in spec["results"]
            ],
            spec["decisions"],
        )
    ]


def encode(value: Any) -> str:
    """Compact JSON with non-ASCII and slashes left as they are, as the reference writes it."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def string_end(text: str, quote: int) -> int:
    i = quote + 1
    while i < len(text):
        if text[i] == "\\":
            i += 2
            continue
        if text[i] == '"':
            return i + 1
        i += 1
    raise ValueError("Unterminated string in the case file.")


def record(document: dict[str, Any], to: str) -> int:
    """Write a run artifact (tools/row-provenance.mjs): what this build produced
    for every row it produces, named by the commit it was produced from. The
    case file is not touched; tools/apply-recordings.mjs takes values from it."""
    def git(*args: str) -> str:
        return subprocess.run(["git", "-C", str(HARNESS), *args], capture_output=True, text=True, check=True).stdout.strip()

    sha = git("rev-parse", "HEAD")
    dirty = git("status", "--porcelain", "--untracked-files=no", "--", "src")
    project = tomllib.loads((HARNESS / "pyproject.toml").read_text(encoding="utf-8"))["project"]["name"]
    if len(sha) != 40 or dirty:
        print(f"The harness at {HARNESS} must be a clean git checkout to record from.", file=sys.stderr)
        return 3
    rows: dict[str, str] = {}
    skipped: list[str] = []
    for case in document["cases"]:
        try:
            rows[case["id"]] = encode(rows_for(case))
        except NotRecordable:
            skipped.append(case["id"])
    artifact = {"language": "py", "recorder": "tools/record_thread_rows.py --record", "repo": project, "sha": sha, "rows": rows}
    Path(to).write_text(json.dumps(artifact, ensure_ascii=False, indent=4) + "\n", encoding="utf-8", newline="")
    print(f"Recorded {len(rows)} py row set(s) from {project} {sha}; not produced here: {', '.join(skipped) or 'none'}.", file=sys.stderr)
    return 0


def main() -> int:
    check = "--check" in sys.argv
    path = ROOT / "suites" / "harness-thread-rows" / "cases.json"
    raw = path.read_text(encoding="utf-8")
    document = json.loads(raw)
    if "--record" in sys.argv:
        return record(document, sys.argv[sys.argv.index("--record") + 1])
    stale: list[str] = []

    for case in document["cases"]:
        try:
            produced = encode(rows_for(case))
        except NotRecordable:
            continue

        if case["rows"]["py"] != produced:
            stale.append(case["id"])

        at = raw.index(f'"id": "{case["id"]}"')
        quote = raw.index('"py": ', at) + len('"py": ')
        # A row not recorded yet carries ``"py": null``.
        end = quote + len("null") if raw.startswith("null", quote) else string_end(raw, quote)
        raw = raw[:quote] + encode(produced) + raw[end:]

        agrees = produced == case["rows"]["php"] and produced == case["rows"]["ts"]
        value_at = raw.index('"agrees": ', at) + len('"agrees": ')
        value_end = value_at + (4 if raw.startswith("true", value_at) else 5)
        raw = raw[:value_at] + ("true" if agrees else "false") + raw[value_end:]

    if check:
        if stale:
            print(f"Stale py rows: {', '.join(stale)}", file=sys.stderr)
            return 1
        print("Python rows current.", file=sys.stderr)
        return 0

    path.write_text(raw, encoding="utf-8", newline="")
    print(f"Wrote {len(document['cases'])} py row set(s); {len(stale)} changed.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
