# Microsoft To Do browser contract

This is the shared To Do adapter for phases 1 and 3. Use the rendered Microsoft
To Do web UI only. WorkIQ remains available for other briefing sources, not
for To Do reads, writes or verification. Read this file before either phase.

## Browser and account boundary

1. Prefer the installed Browser plugin. Load its own `browser-use` tool guide
   through the harness `skill` tool; this guide is part of the browser tool
   provider, not a Daily Briefing skill. If the guide is absent, use the
   Playwright fallback below. Read its
   `BROWSER-RUN.md` before using `run_javascript`. Discover the current schemas.
   Use `list_browser`, then `list_tabs` with owned or candidate scope. Reuse an
   owned To Do tab or claim a matching user tab with `manage_user_tab`; open an
   agent tab only when no suitable tab exists. Use only returned handles.
2. If the plugin is unavailable, the host may use its installed Playwright
   tools: discover `browser_tabs`, `browser_navigate`, `browser_snapshot`,
   `browser_click`, `browser_type`, `browser_fill_form` and `browser_press_key`.
   Observe and act with those tools' actual schemas. Do not copy plugin
   arguments into Playwright calls. Their tabs, profiles, refs and sign-ins are
   separate; never assume a session is shared. Do not switch providers after a
   permission denial or an uncertain write to bypass a restriction.
3. Use the Microsoft To Do work web app (`https://to-do.office.com/` or its
   observed Microsoft redirect). Do not navigate to source links in task notes.
   Discover controls from fresh snapshots and accessible names; never hard-code
   unobserved selectors, task URLs or DOM IDs. Refresh after navigation/stale
   refs. A snapshot omission is not proof that no task exists.
4. Obtain the authenticated WorkIQ connection's exact signed-in account
   identifier from supported account metadata. Match that account to the
   To Do UI's account menu. No tenant proof is required first; the user
   maintains the correct WorkIQ tenant. Missing tenant metadata alone does
   not block this account check. A display name,
   email domain, personal Microsoft account or another browser tab's sign-in
   is insufficient. If the exact WorkIQ account is unavailable or the UI
   account does not match it, block To Do. Record `account_verified` only
   after this exact account match; it does not assert tenant verification.
5. Authentication, MFA, CAPTCHA, consent and origin approvals remain user-driven.
   Never enter credentials, recover tokens, inspect cookies/storage/profiles,
   make `fetch`/Graph/private API calls, use network interception or inspect
   application internals. No shell browser automation or direct API fallback.
   An unattended run records the missing prerequisite instead of waiting for
   sign-in. Never grant permissions or alter browser/headless settings in a run.
6. Only phases 1 and 3 may use this browser surface. Phase 1 and all `dry_run`
   work are read-only: navigate, expand completed tasks, open details, scroll
   and read. Never click Add, a star, a completion checkbox, a date choice, or
   type into a task editor in those cases. Focus a safe list container before
   scrolling with keyboard controls. Do not change global view settings.
7. Release claimed user tabs, never close them. Close only disposable agent
   tabs; preserve a tab needed for user sign-in. Reacquire handles after
   compaction or another phase; persisted handles are not task identities.

## Read and normalize

Discover the ordinary user lists in the navigation UI, including collapsed
groups. `config.todo.target_list` must match exactly one accessible list by its
full name. Do not select a smart view, customer list or similarly named
list, create a missing list, or rename/move anything. Evidence lists are
read-only and obey the same account boundary. Ambiguous names block the target;
missing/ambiguous evidence lists are coverage gaps, not empty results.

Read both open and completed target-list tasks, and open tasks in every
configured evidence list. Expand the completed section without changing tasks.
Open task details to read the entire note, due date and importance. Map a
starred task to `high` and an explicitly unstarred task to `normal`; the
workflow creates no `low` candidates. Read an absolute calendar date, not just
"tomorrow"; use `config.timezone`. Missing or unreadable values remain unknown,
not `normal`, no due date or no reference. `created` may be null when the UI
does not expose it; order such tasks after known dates without inventing dates.

Traverse every visible page/virtualized section through supported UI scrolling
or load-more controls. Deduplicate observations using a stable task locator,
not a DOM ref or row number. Establish completeness from a rendered total
matching the distinct visited tasks, or an explicit application end marker
after a contiguous traversal from the start with no omissions. Repeated
snapshots, a short page, an unchanged viewport and absence of a spinner alone
are not completeness evidence. If the tools cannot traverse the list or prove
the end, set `complete: false`. Never use search results alone as a full baseline.
Retain completeness separately for each list/status, even for an empty list.

Per task retain:

- `id`: an actually observed stable task URL, or `ref:<key>` when its full
  `Ref: DB2 <key>` note line uniquely identifies it in that account/list.
  Otherwise null. Record `url` only when observed; do not construct/decode links.
  IDs are opaque and are not connector/API IDs. Old state IDs must be reconciled
  by an exact reference or a genuinely matching observed URL, never guessed.
- `list` (exact name), `title`, `status` (`incomplete` or `completed`),
  `importance`, `due` (`YYYY-MM-DD` or verified null), `created`, `ref`, `note`
  and up to three existing note links. Do not save unrelated page text.
- `details_read`: true only when all required task fields, including the full
  note, were visible. For write verification also record `reopened`: true only
  after leaving and reopening the saved task, and `saved`: true only after
  observing persisted fields with no pending-save/error indicator.

Use this normalized baseline in `collect/todo.json` and later in
`todo-preflight.json` / `todo-after.json` in the current run folder:

```json
{
  "account": null,
  "account_verified": false,
  "target_list": { "name": "", "id": null },
  "lists_complete": false,
  "coverage": [
    { "list": "", "status": "incomplete", "complete": false, "observed_count": 0, "total": null, "end_reached": false, "omissions": true },
    { "list": "", "status": "completed", "complete": false, "observed_count": 0, "total": null, "end_reached": false, "omissions": true }
  ],
  "evidence_lists": [],
  "tasks": [],
  "truncated": []
}
```

`lists_complete` means list discovery was complete and the target name was
unique. `account` is the exact verified account identifier, retained privately
for cross-phase and held-write comparison. A changed account stops the run.
Keep the existing `todo` object in `01-collect.json` with these added
fields. Unreadable details or duplicate/missing stable task identities make
the corresponding coverage incomplete. Seed only open target tasks with a
stable ID; report the others for manual review. Do not invent IDs to seed them.
For each coverage section, `observed_count` must equal the distinct task records
actually retained. Require `omissions: false` and either a rendered numeric
`total` equal to that count, or `total: null` with an observed explicit
`end_reached: true`. Never set these flags from assumptions about the viewport.
Evidence-list gaps make collection partial and block phase 3 writes; they do
not stop mail, calendar or other source collection.

## Write and verify through the UI

Use the [phase 3 procedure](phase-3-persist-tasks.md). It retains the fixed
49-open-task ceiling. All configured baseline sections must be complete before
writes. Recheck account, selected exact target list, counts and duplicates
immediately before each mutation; a concurrent edit invalidates the plan.

Before the first mutating gesture for each candidate or completion, durably
append an intent to `runs/<run_id>/todo-write-journal.json`: operation, key,
full candidate or completion, verified account/list identity, observed locator
if known, and `outcome: uncertain`. This is a private local journal, not a
second task store. Flush/check its JSON before touching the page. A title field
or Enter may create a task immediately; journal before either. Never record
credentials, DOM/tab handles or raw page snapshots in the journal.
The journal is `{"run_id": "...", "intents": [...]}`. Each intent has a stable
`hold_id` from run ID + operation + candidate key/completion decision ID,
`operation` (`create` or `complete`), original `candidate` or `completion`,
`account`, `target_list`, `task_id` (nullable) and `outcome`. Use `verified`
only after saved evidence, or `not_attempted` only with positive proof no input
was dispatched. Every other outcome remains unresolved across restarts.

Create one task at a time in the selected target list using observed Add/task
editor controls. Enter the stable title, entire plain-text note ending in
`Ref: DB2 <key>`, due date only when stated, and requested importance. Use the
observed date picker/calendar and verify its absolute date; do not rely on
natural-language title parsing. Verify `normal` as unstarred and `due: null`
as no due date. Do not add a reminder, recurrence, My Day, attachment or assignee.
Leave and reopen the task after the app has saved each change. Compare all
fields, including the full note, not just a toast, row title or reference.

A created task needs a unique stable locator and all saved fields verified.
One corrective edit is allowed only on a task this run demonstrably created,
with its stable locator journaled; recheck first so user edits are not replaced.
Never correct an existing or earlier-run task. A timeout, partial edit,
autosave ambiguity or missing field is `uncertain`/`needs_review`, not success.
Do not replay Add or retype a note after an unknown outcome.

For completion, require the user's still-open `done` decision, exact target
list, and one task matching its stable URL or exact reference. Never complete
by title alone, use "complete all", or toggle an already-completed task. Reopen
it in the completed section and observe the completed state. Absence from the
open list is not proof of completion.

The local [verification helper](../scripts/todo_ui.py)
checks normalized evidence without accessing a browser or network:
set `$run` to this run's verified absolute folder under DATA, not a prior run.

```powershell
python "$RULES\..\scripts\todo_ui.py" preflight "$run\todo-preflight.json"
python "$RULES\..\scripts\todo_ui.py" verify "$run\todo-candidate.json" "$run\todo-observed.json"
python "$RULES\..\scripts\todo_ui.py" verify-completion "$run\todo-completion.json" "$run\todo-observed.json"
```

For `preflight`, include `mode` and `config_mode` from the actual run/config.
Require `allowed: true` before any write. For `verify`, wrap the observed task
as `{"account_verified": true, "target_list": {"name": "<exact target>"}, "match_count": 1, "task": {...}}`
and include `list` on the candidate. `match_count` is the actual number of
exact reference/locator matches in the complete target baseline, not a default.
For `verify-completion`, supply the original decision ID, exact `task_list`
and `task_id`/`task_ref`; `user_confirmed: true` requires a single still-open
user-ticked `done` answer. Require `verified: true` and a reopened saved
`completed` task. A successful helper check confirms only
that supplied UI evidence meets the contract, not that a browser observation
was genuine. Never fill gaps merely to make validation pass.

## Uncertain effects and subsequent runs

Mark journal entries verified only after the required UI evidence. Resume
phase 3 by reconciling its journal first, never replaying an intent. Phase 4
preserves unresolved intents as `state.todo_write_holds`, keyed by candidate
key or completion decision ID, including the original payload and locator.
Do not expire these holds or prune a run journal with unresolved effects.

Phase 1 must also inspect unresolved journals from earlier run folders not yet
merged into state (a crash can precede phase 4). Carry them into
`todo_write_holds`; missing/malformed journals or a lost attempted payload block
writes, not silently enable retries. Phase 2 queues holds for reconciliation,
never as permission to repeat a mutation.

Reconcile against a fresh complete baseline and reopened details. Only a
unique exact reference/known stable URL with every requested field verified
resolves a create as `created_after_uncertain`; an exact task visibly completed
resolves a completion. A partial task, title-only match, missing match or
ambiguous match stays held for review. Never recreate, repair or complete an
unresolved earlier-run attempt automatically, even if the UI now looks empty.
The user must resolve that hold explicitly outside a briefing run if saved
evidence cannot do so. Do not put held creates in the automatic retry queue.
The hold's original account and target list must match the fresh baseline.
Never rebind an old hold to a different account/list. Include the journal's
original `account` on a held candidate passed to helper `reconcile`; a mismatch
remains uncertain.
