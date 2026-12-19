# Task baseline research

Use the supplied `target_list`, `evidence_lists` (an explicit `[]` is valid)
and optional `evidence_list_aliases`. If either required selection is absent,
report `missing` task coverage and continue other categories without opening
To Do. Never infer a selection from the UI.

For selected lists, load the complete [To Do UI contract](../../daily-briefing/references/todo-browser.md)
unless current and in context for this request. Reload after compaction or
context loss. Read-only: installed desktop app via supported computer-use
tools first, then the browser plugin or supported Playwright UI tools. No
WorkIQ To Do, Graph or private API. Exact account selection and a bounded
browser sign-in attempt are allowed. Request user help if sign-in cannot
complete; passwords, MFA and consent stay user-driven.

1. Select an existing exact matching account and verify the To Do account
   against the signed-in WorkIQ account
   from supported metadata. No tenant proof is required; missing tenant
   metadata alone does not block the check.
2. Discover the list names. Use the shared UI contract's file-free
   `resolve-lists -` command, also for agenda requests. Keep observed names
   and matching diagnostics in tasks and coverage. Read the target's open and completed
   tasks, and open tasks of uniquely resolved evidence lists. Missing or
   ambiguous evidence is a coverage gap, not an empty result or permission to
   choose a likely list. Suggestions are for the briefing only.
3. Read task details and full notes with stable UI locators. Prove completeness
   per list and status section; a visible viewport is not a full list.
4. Use only read-only gestures: navigate, expand completed sections, scroll and
   open details. Never create, edit, complete or delete a task here.

Coverage: one record per list and status, with the selected `ui_surface`.
Missing UI, sign-in or account
proof is `denied`; an unreadable or ambiguous target list is `denied`; an
unfinished virtualized section is `incomplete`.

Only the `daily-briefing` phase 3 may write tasks, under its own contract.
The agenda uses this baseline only to show due and starred tasks.
