# Task baseline research

Read-only. Microsoft To Do is read only through the browser UI contract in
[todo-browser.md](../../daily-briefing/references/todo-browser.md): browser
plugin first, supported Playwright UI tools as fallback. There is no WorkIQ To
Do, Graph or private API path, and no sign-in by the agent.

1. Match the browser's exact To Do account to the signed-in WorkIQ account
   from supported metadata. No tenant proof is required; missing tenant
   metadata alone does not block the check.
2. Discover the list names. Find exactly one target list; read its open and
   completed tasks, and open tasks of the configured evidence lists.
3. Read task details and full notes with stable UI locators. Prove completeness
   per list and status section; a visible viewport is not a full list.
4. Use only read-only gestures: navigate, expand completed sections, scroll and
   open details. Never create, edit, complete or delete a task here.

Coverage: one record per list and status. Missing browser, sign-in or account
proof is `denied`; an unreadable or ambiguous target list is `denied`; an
unfinished virtualized section is `incomplete`.

Only the `daily-briefing` phase 3 may write tasks, under its own contract.
The agenda uses this baseline only to show due and starred tasks.
