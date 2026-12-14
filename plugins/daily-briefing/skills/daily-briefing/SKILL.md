---
name: daily-briefing
description: >-
  Runs the four-phase Microsoft 365 Daily Briefing: collect signals, classify
  them, file To Do tasks through the desktop or browser UI for clear commitments and
  internal deadline actions, and publish a Markdown report with optional
  German podcast and Teams self-chat link post. USE FOR: run, dry-run or
  resume the Daily Briefing; explain a briefing outcome. DO NOT USE FOR: a
  read-only agenda (use daily-agenda), ad-hoc source research (use
  briefing-source-research), or writes outside the phases.
---

# Daily Briefing

The briefing is a file-based workflow. This skill binds the run and executes
four phase files in order; the phase files are the rules. Read them completely
just before each phase and follow them exactly. They replace rules, task
decisions and conventions from earlier runs, conversation summaries and
memories.

## Bindings

Bind `SKILL` to this skill's harness-provided base directory and
`RULES` to `SKILL\references`. Do not require a plugin path from the caller or
search for another plugin copy. A missing harness base directory stops the run.
Use preloaded skill content for hand-offs. Outside the preloading agent, use
the harness `skill` tool for a needed skill not yet in context.
Links below locate documentation, not a way to load skills.

| Binding | Value |
|---|---|
| `SKILL` | This skill's harness-provided base directory. |
| `RULES` | `SKILL\references`. |
| `DATA` | Private folder outside any repository with `config.json`. |

Missing bindings stop the run. Never search for DATA. Never print config,
state or source content in chat. Check a config only with
`python "<SKILL>\..\..\configuration\validate_config.py" "<DATA>\config.json"`.

## Phases

| Phase | File | Writes |
|---|---|---|
| Shared | [shared-rules.md](references/shared-rules.md), [todo-browser.md](references/todo-browser.md) | — |
| 1 Collect | [phase-1-collect.md](references/phase-1-collect.md) | Run folder, lock, `01-collect.json`. Sources through [briefing-source-research](../briefing-source-research/SKILL.md). |
| 2 Classify | [phase-2-classify.md](references/phase-2-classify.md) | `02-classify.json` |
| 3 Persist tasks | [phase-3-persist-tasks.md](references/phase-3-persist-tasks.md) | To Do tasks (persist mode only), write journal, `03-persist.json` |
| 4 Publish | [phase-4-publish-briefing.md](references/phase-4-publish-briefing.md), [briefing-template.md](references/briefing-template.md), [podcast skill](../daily-briefing-podcast/SKILL.md), [teams-delivery.md](references/teams-delivery.md) | Report, podcast sidecars, optional Teams post, state, outcome summary |

Local hosts follow [run-local.md](references/run-local.md).
Each phase reads its inputs from files, not from the conversation. Phases 1–3
output one status line. Phase 4 always runs and outputs the outcome summary.
Offline helpers: [todo_ui.py](scripts/todo_ui.py) checks normalized To Do
evidence; [delivery_record.py](scripts/delivery_record.py) checks Teams
delivery records.

Use `todo_ui.py resolve-lists` in collection and phase 3: targets require a
strict case-sensitive exact name; read-only evidence uses trimmed, casefolded
names and optional `todo.evidence_list_aliases`. Require one unambiguous match,
retain observed names and diagnostics, and block writes on resolution gaps.
An LLM may suggest an unresolved evidence name in the briefing only; never
accept it automatically or change configuration.
