# Phase 3 — Persist tasks

Goal: create eligible tasks and apply user-confirmed completions through the
Microsoft To Do desktop or browser UI.
Never use WorkIQ To Do access, direct APIs or hidden app/browser state.

## 1. Start

1. Read `current-run.json`, `config.json`, `01-collect.json` and `02-classify.json`
   for this run, plus any existing `todo-write-journal.json`.
2. Missing/blocked classification means write `03-persist.json` as `blocked`
   and output `SKIPPED phase 3: <reason>`. Preserve every unresolved journal.
3. Compute the effective mode: only matching run/config `persist` allows
   writes. Any `dry_run` or mismatch means no task mutations, including
   fixes and completions. Record each action as `dry_run` and stop. Do not
   resolve or discard earlier holds in a dry run. A mode mismatch makes the
   phase `blocked` with that reason; an ordinary matching dry run is `ok`.

## 2. Preflight and reconciliation

Reuse the complete [To Do UI contract](todo-browser.md) only while it is
current and in context for this run. Read it in full if missing or after
compaction or context loss. Never substitute a summary or reuse UI evidence.

1. Reacquire the desktop app or browser tab recorded in collection's
   `ui_surface`; never reuse persisted handles or switch surface in phase 3.
   Missing surface metadata requires a fresh read-only baseline before writes.
   Reverify the exact signed-in WorkIQ/To Do account match and
   exactly one ordinary target list. Do not require tenant proof.
   They must match this run's collection identity; stop on an account change.
2. Rediscover the full list inventory and run `todo_ui.py resolve-lists` with
   actual `config.todo` as the UI contract defines. Stop on changed config or resolved
   list names since collection; collect a fresh baseline rather than rebind.
   Missing/ambiguous evidence or an unconfirmed LLM suggestion never permits writes.
   Read a fresh complete baseline: target open and completed tasks and open
   tasks in every uniquely resolved evidence list. Save `todo-preflight.json`
   in this run folder. Include the actual `mode`, `config_mode`, `ui_surface`,
   `todo_config`, `observed_lists`, `list_resolution` and normalized UI evidence.
   Preserve actual observed names in `evidence_lists`, coverage and tasks.
   Include the independently observed `detail_title` on each task; a
   selected row or stale pane is not full task evidence. Read only visible
   dates on open tasks and skip date checks on completed tasks. Never open
   a picker for an existing task. Unknown dates alone do not block writes,
   reduce coverage or make the run partial.
   Checkpoint batches in `todo-preflight.json`, not collection's baseline.
3. Run the local helper's `preflight` command as the UI contract defines.
   Require `allowed: true`. Block all writes if account/list proof is missing,
   sections are incomplete, required task details or journals are unreadable,
   or the target has more than 49 open tasks. This is a workflow ceiling,
   not a UI page size.
4. Reconcile all `reconcile_actions` and this run's existing journal before any
   new action. Confirm a unique exact reference/known stable URL and all
   required fields with reopened UI details. Use the helper's `reconcile`
   command for held creates. Check a date only if the original candidate
   requested a deadline. Confirm completion only by the exact completed task.
   Compare each hold's original account/list before reconciliation; never
   rebind its payload to the current account.
   Verified effects resolve the hold; otherwise keep `uncertain` or
   `needs_review`. Never replay an earlier intent, even if no match is visible.
5. Index references and normalized titles across the baseline. A new candidate
   already tracked in the configured lists is `existing`, not a write. A
   possible/ambiguous match is `needs_review`, not permission to create.
   Reserve remaining held candidate keys/titles so other candidates cannot
   duplicate them. Holds do not stop unrelated, independently safe candidates.
6. Create at most `49 - <current open target count>` tasks. Remaining new
   candidates are `deferred`. Recheck account, selected list, duplicates and
   current counts immediately before each mutation; stop/recompute on changes.

## 3. Create and confirm

For each remaining candidate in classification order:

1. If the candidate supplies a non-null `due`, require a valid `YYYY-MM-DD`.
   Flag an invalid request for review without writing or dropping the deadline.
   Persist/check a journal intent before the first mutating gesture, including
   the full candidate and target identity. Failure to journal means no write.
   Include `list` with the exact configured target name on the saved candidate
   used by the local validator.
2. Use observed UI controls to create one task with the intended title, complete
   note, importance and any requested deadline. If `due` is omitted or null,
   leave the date untouched. Do not require proof of absence. Do not create a
   second task to repair a partially saved one.
3. Leave and reopen the saved task. Observe its stable URL/reference, title,
   fresh matched `detail_title`, full note ending in `Ref: DB2 <key>` and
   star state. Only a requested deadline requires `due_verified: true` and
   an exact match to the saved date.
   Save the normalized observation in the run folder and run helper `verify`.
4. Only unique stable identity plus verified fields gives `created`. Add its
   key/title to the index immediately, including while its save is uncertain.
   A click, typed input, toast, disappearing editor or title row is insufficient.
5. Allow one correction only on this run's newly created, journaled, stably
   identified task, after checking no user edit intervened. Never overwrite
   or remove an existing date. Reopen and verify again. Still wrong gives
   `needs_review`, not successful creation.
6. A timeout, unknown save or missing required details gives `uncertain` and
   a durable hold. Reobserve without further mutation. A unique exact reference
   or known URL with all required fields verified gives `created_after_uncertain`.
   Absence is not a `failed`/retry-safe result. Never replay Add in this run
   or a later run.

## 4. Mark done

1. Require a still-open, singly answered `done` decision and exact target list.
   Reread its original briefing option immediately before the mutation; an
   unchecked or conflicting answer no longer authorizes completion.
   Match exactly one task by observed stable URL or exact `task_ref`. Old
   connector IDs, titles and disappearing rows cannot establish identity.
2. An exact task visibly completed gives `already_done` without toggling it.
   Missing identity gives `not_found`; ambiguity gives `needs_review`, no write.
3. Journal the intent first. Use only that task's observed completion control.
   Reopen the exact task in the completed section and confirm its completed
   state with helper `verify-completion`. Ignore due dates. Only `verified: true`
   permits `completed` and resolution of the intent. Use the same read-only
   verification for an earlier completion hold; never toggle it again.
4. An uncertain completion is held, not repeated. Keep its decision open until
   read-only reconciliation proves completion. Never reopen/untick a task.

## 5. Final verification and stops

1. Refresh the target's open and completed sections and save `todo-after.json`.
   Recheck each write through reopened details, including dates only for
   creates with requested deadlines. Incomplete final verification
   downgrades its outcome to `uncertain`/`needs_review`; never claim success.
2. Stop writes on sign-in/approval/account/list changes, incomplete coverage,
   shared save errors or throttling. Record remaining actions `blocked`.
   Do not change accounts, permissions, providers or schedules to get past it.
3. A single item failure may leave other safe items actionable, but never
   repeat an uncertain mutation. Never delete tasks, write evidence lists or
   modify an existing task except a user-confirmed completion. Journal entries
   become resolved only with the required observable evidence.

## 6. Write `03-persist.json`

```json
{
  "status": "ok|partial|blocked",
  "errors": [],
  "run_id": "",
  "mode": "persist|dry_run",
  "target_list": { "name": "", "id": null },
  "list_resolution": null,
  "results": [ { "key": "", "title": "", "decision_id": null, "outcome": "created|existing|created_after_uncertain|uncertain|needs_review|failed|blocked|deferred|dry_run", "write_attempted": false, "task_id": null, "due": null, "importance": "", "detail": "" } ],
  "completions": [ { "decision_id": "", "task_id": null, "task_ref": null, "outcome": "completed|already_done|not_found|uncertain|needs_review|blocked|dry_run", "write_attempted": false } ],
  "todo_write_holds": [],
  "resolved_holds": [],
  "counts": {}
}
```

`failed` is retry-safe only with positive evidence that no mutating input was
dispatched. Anything possibly committed stays in `todo_write_holds` with the
original payload, operation and locator. `needs_review` never counts as filed.
Keep unresolved holds in partial/blocked output, even after a preflight failure.
`resolved_holds` contains the exact `hold_id` of each fully verified effect,
not a title or a guessed connector ID.
Retain the helper's `list_resolution` diagnostics even when preflight blocks.
Set `partial` when any action remains uncertain, needs review, deferred, failed
or blocked; `blocked` when shared prerequisites prevented the phase.

## 7. Output

One line only: `OK|PARTIAL|BLOCKED phase 3: <c> verified created, <e> existing, <d> verified done, <f> failed, <r> uncertain or needs review`.
