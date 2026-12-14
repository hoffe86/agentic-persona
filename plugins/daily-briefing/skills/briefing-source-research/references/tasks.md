# Task baseline research

Read-only. Microsoft To Do follows the shared UI contract in
[todo-browser.md](../../daily-briefing/references/todo-browser.md): installed
desktop app through supported computer-use tools first, then the browser plugin
or supported Playwright UI tools. There is no WorkIQ To Do, Graph or private API
path. Exact account selection and a bounded browser sign-in attempt are allowed.
Request user help if sign-in cannot complete; passwords, MFA and consent stay user-driven.

1. Select an existing exact matching account and verify the To Do account
   against the signed-in WorkIQ account
   from supported metadata. No tenant proof is required; missing tenant
   metadata alone does not block the check.
2. Discover the list names. Use `todo_ui.py resolve-lists` as the shared UI
   contract defines: strict exact target, trimmed/casefolded evidence names and
   optional aliases, exactly one match. Retain the observed names and matching
   diagnostics in tasks and coverage. Read the target's open and completed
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
