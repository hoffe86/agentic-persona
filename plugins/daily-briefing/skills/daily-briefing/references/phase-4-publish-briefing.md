# Phase 4 — Publish

Goal: write the Markdown report and its German podcast, save the run memory, and output the outcome summary for the report, the To Do tasks that phase 3 filed, and the podcast. This phase always runs, also when an earlier phase failed.

## 1. Start

Read `current-run.json`, the run files that exist (`01-collect.json`, `02-classify.json`, `03-persist.json`), the state file of the run mode (if it exists), `config.json`, and `briefing-template.md` in RULES.

Require the existing configured DATA directory. Never create or move DATA,
choose another root, or configure sync.

Use the current run's `run_id` (`YYYY-MM-DD` or `YYYY-MM-DD-HHmmss`).
If `current-run.json` is missing or stale, phase 1 did not run: choose a fresh
valid run ID for today's failure report only; do not reuse an older run's
private records. An invalid current run ID blocks publication.

Before creating the report or transcript, invoke the bundled local helper:

```powershell
& (Join-Path $SKILL "scripts/prepare-publication.ps1") -DataPath $DATA -RunId $runId
```

The helper reads `config.local_output_folder`. When set, it creates that local
output root and its `<run_id>` subfolder. When omitted, it creates
`DATA/Briefings` and `DATA/Briefings/<run_id>` for compatibility. Capture the
returned absolute run folder as `$publication` and use it for all report and
podcast files; never reconstruct it from DATA. It reuses existing directories
without moving old output. It rejects invalid IDs, traversal, and symlinks/junctions
in the path or its ancestors. Supply the actual absolute DATA path, not a
redirected alias, on Windows or macOS. On any failure stop publication and
report it explicitly; do not claim a report or link exists. Preserve phase 3
outcomes and perform only safe state/lock cleanup. Local folder creation never
proves OneDrive sync or online access.
On Windows, the helper allows Cloud Files placeholder tags using local Python
metadata inspection; it rejects other reparse tags. It does not fetch files
or contact OneDrive.

## 2. Briefing

1. Render the briefing with `briefing-template.md`, the `briefing` model in `02-classify.json` and the results in `03-persist.json`. Show a task as created only when its outcome in `03-persist.json` is `created` or `created_after_uncertain`. Show `failed`, `blocked`, `deferred`, `uncertain` and `needs_review` items in "Run health". An unconfirmed browser save is never "filed".
2. If phase 1 or 2 is `blocked`, render the failure version of the template: what failed, the error, and what the next run will do. If only phase 3 is `blocked`, render the normal briefing and put the phase 3 error at the top of "TL;DR".
3. File name: `<YYYY-MM-DD>.md` directly in `$publication`; use `<YYYY-MM-DD>.dry-run.md` in `dry_run`. The fallback DATA-relative path is `Briefings/<run_id>/<YYYY-MM-DD>.md`. If the file or any matching podcast sidecar exists, add `-<HHmm>` before `.md`. If that stem also exists, use `-<HHmmss>-<n>` with the first free positive number. Check report and all sidecars before choosing the stem. Make it with the create tool. Never replace a previous run's briefing or podcast sidecars. Keep private records in `DATA/runs/<run_id>/`, not in the publication folder.
4. Show each open decision with its checkbox lines and markers (see "Decisions" in the shared rules).
5. In "Run health", show unresolved To Do evidence names and their `missing` or
   `ambiguous` diagnostics from collection/preflight. The LLM may suggest a likely
   name from the observed inventory, labelled **unconfirmed suggestion — user
   review required**. Never suggest a target substitution, present the suggestion
   as collected evidence, change configuration or treat it as permission to write.

## 2a. German podcast

Use the plugin's [daily-briefing-podcast](../../daily-briefing-podcast/SKILL.md) skill.
Use its content from context; stop the podcast step if it is missing.
This is a rendering step, not a new agenda or news collection.

1. Use only this run's briefing model and verified phase 3 outcomes. Preserve the
   priorities and eligibility checks from phase 2, the collection windows and
   coverage from phase 1, and all sensitivity restrictions. Include the relevant
   org updates already selected in the model. Never query a source again.
2. Use the actual Markdown briefing's stem for the three sibling `.podcast.*`
   files. Reuse its rerun suffix, if any; never overwrite another run's files.
3. If `config.podcast.enabled` is `false`, record `disabled`. Otherwise write
   the eligible German spoken transcript for the skill's local wrapper.
4. If phase 1 or 2 is missing, blocked or stale, or this is a failure briefing,
   record `skipped` instead of narrating unreliable content. This takes precedence
   over preparation. A partial briefing can produce audio, but it must name the
   coverage gap without reading sensitive error details.
5. In `dry_run`, record `dry_run` after local preparation; never call the Azure
   CLI or Speech. Otherwise require `config.podcast.speech_approved: true`, the
   `config.podcast.speech` settings, the runner's Azure CLI sign-in with access
   to the Speech resource, and host permission for the helper's token request
   and regional Speech request. Missing approval, settings, sign-in, role,
   scripts or host capability means `blocked`, with a non-sensitive reason.
   Never wait for input or start a sign-in in an unattended run.
6. Invoke `publish-podcast.ps1 -DataPath <DATA> -BriefingPath <actual Markdown path>`
   once, as the skill defines, after writing the transcript and the guardrail-
   checked model SSML attempt(s). It accepts only a valid attempt and invokes
   the existing synthesis helper only when eligible. In `persist` mode with
   `config.podcast.speech_approved: true`, that helper may request one Entra
   access token from the runner's existing Azure CLI sign-in
   (`az account get-access-token` for the configured Speech subscription and
   tenant) and POST once to the configured regional Speech endpoint for this
   run's eligible transcript. It never signs in, prompts or outputs the token.
   Do not call the synthesizer directly
   from the automation. `ready` means the helper succeeded and the MP3 exists.
   On error, record `failed`; do not retry or link an old or partial MP3.
7. The wrapper writes `runs/<run_id>/04-podcast.json` and validates its JSON.
   If the wrapper cannot run, write the same explicit blocked/failed/skipped
   outcome locally when there is a valid current run folder:

   ```json
   {
     "run_id": "<current run>",
     "status": "ready|disabled|dry_run|blocked|failed|skipped",
     "transcript": null,
     "ssml": null,
     "audio": null,
     "reason": null
   }
   ```

   Use DATA-relative paths only for files actually written by this run.
   `audio` is non-null only for `ready`. Reasons contain no source text, tokens,
   secrets or raw service or Azure CLI responses. If there is no valid current
   run folder, put only the failure in the Markdown briefing; do not attach it
   to an older run.
8. Add podcast links and status to the written briefing's "Podcast" section and
   its run-health line. A blocked or failed podcast makes overall delivery partial, not
   a failed task run. Continue with state and cleanup even if audio fails.

## 2b. Teams delivery (optional)

Follow [teams-delivery.md](teams-delivery.md). It runs after the briefing and
podcast are written and before state, and it never changes them.

1. If `config.delivery.teams.enabled` is not `true`, record `disabled`.
2. The plugin is the only supported delivery owner. Do not configure a
   separate host relay. If another sender is known to be active for this run,
   record `blocked` with reason `duplicate_owner` and do not post.
3. Build the short message from the outcome summary lines and only verified
   web links. Write the intent to `runs/<run_id>/05-teams-delivery.json` before
   any send. In `dry_run` record `dry_run` and never send.
4. A failed, blocked or uncertain delivery keeps the report, tasks and podcast,
   makes the run `PARTIAL` and is reported in the outcome summary. An
   `uncertain` record from an earlier run is reconciled first, never re-sent
   blindly.

## 3. State

Use the state file of the run mode (`state.json` or `dry-run-state.json`). Make the new state from the old state and the run files:

| Field | Rule |
|---|---|
| `cursors` | Only when `02-classify.json` is `ok` or `partial`: for each source in `01-collect.json` with `complete: true`, set the cursor to `until`; with a `processed_until` value, set the cursor to `processed_until`. For `meetings`, when `pending_transcripts` is not empty, set the cursor to the earliest pending meeting end instead, so late transcripts are rechecked while they stay inside the 7-day meetings window. Keep the old cursor for other sources. When phase 2 is missing or `blocked`, keep all cursors. |
| `items` | Apply `state_changes` from `02-classify.json`. Then apply verified outcomes: `created` or `created_after_uncertain` → status `created` with opaque browser `todo_id`; `existing` → `existing`. Never promote `uncertain` or `needs_review` to created. Add stable `seed_items` from collection. Verified completions → `done`. Remove closed items older than `config.retention.state_items_days`, but never discard identity/payload needed by an unresolved write hold. |
| `retry_candidates` | Only retry-safe candidates with `write_attempted: false` and outcome `failed`, `blocked` or `deferred`, with full candidate data. No uncertain/possibly committed effects here. Remove a candidate when created, found existing or moved to a write hold. In `dry_run`, keep this list empty. |
| `todo_write_holds` | Merge prior holds, recovered collection holds and all unresolved write-journal intents, even if phase 3 did not finish. Preserve original operation/payload/account/list/locator. Remove only IDs explicitly verified in `resolved_holds`; a dry run removes none. Missing/malformed journals are a reported write block, never an empty set. These holds have no automatic expiry. |
| `open_decisions` | New and carried decisions with `briefings` (the list of briefing files that show the decision; use absolute report paths for a configured output root and preserve older references when the root changes), `created`, `expires` and, for `create` decisions, the `candidate`. Remove expired decisions. Remove answered decisions, except: a `create` or `done` answer with `pending_effect` stays open when its phase 3 outcome is not `created`, `created_after_uncertain`, `existing`, `completed` or `already_done`. |
| `decision_backlog` | `decisions_backlog` from `02-classify.json`. |
| `last_attempt` | `{"run_id", "finished", "status", "phase_reached"}` |
| `last_success` | The same as `last_attempt` when phase 2 is `ok` or `partial` and phase 3 is not `blocked`. |
| `teams_delivery_holds` | Carry every `uncertain` Teams delivery record (run ID, intent hash, exact original chat or team/channel IDs, destination tenant, sent-after time). Reconcile only that destination after fresh account/access checks, never the current config destination. Legacy chat-ID holds remain readable. Keep absent or incompletely read messages uncertain; never resend. A dry run changes none. |
| `history` | Add `{"run_id", "mode", "status", "created", "completed", "decisions", "duration_min", "scope_skips"}`. Keep the last 30 entries. |

Write `runs/<run_id>/state.next.json` and check it with Python. Then copy the state file to its `.prev.json` backup (if it exists), and copy `state.next.json` to the state file.

## 4. Clean up

1. Delete subfolders of `runs/` older than `config.retention.runs_days` only when they have no unresolved To Do journal intents or malformed/unreadable journal. Preserve such run folders and report retention deferred for unresolved effects. Delete nothing else.
2. Delete `lock.json`.

## 5. Outcome summary (final output)

Output only these lines, in this order. Max 8 lines. No tables. No labelled content.
Always include the three outcome lines `Report:`, `To Do:` and `Podcast:`. Add
a `Teams:` line only when `config.delivery.teams.enabled` is `true`.

```
Daily Briefing <Ddd DD Mon> — <dl> deadlines · <d> decisions waiting[ · DRY RUN][ · PARTIAL]
Report: <report link using the configured publication mapping>
To Do: <To Do outcome>
Podcast: <podcast outcome>
[Teams: <Teams delivery outcome>]
• <TL;DR line 1>
• <TL;DR line 2>
• <TL;DR line 3>
```

`To Do:` uses the outcomes in `03-persist.json`. Use the first matching case:

| Case | Line |
|---|---|
| Mode `dry_run` | `DRY RUN — <n> tasks not filed` |
| Phase 3 missing or `blocked` | `not filed — <short non-sensitive reason>` |
| Phase 3 `ok` or `partial` | `<n> new tasks filed`, counting only `created` or `created_after_uncertain`. Add `· <k> marked done` (verified `completed`), `· <r> unconfirmed — manual review; not retried` (`uncertain`/`needs_review` holds), and `· <p> not filed — retry next run` (only retry-safe, not-attempted `failed`/`blocked`/`deferred`), each only when nonzero. Write `no new tasks` when all counts are zero. |

`Podcast:` uses `04-podcast.json`: the verified MP3 link when `ready`;
otherwise `<status>[ — <short non-sensitive reason>]`. When the file is missing,
write `skipped — <short reason>`. Never link an older MP3.

Add `PARTIAL` when a phase result is `partial`, when the To Do line reports
`not filed` or unconfirmed writes, when unresolved write holds remain, or when the podcast is `blocked`, `failed` or `skipped`, or when an enabled Teams
delivery is `blocked`, `failed` or `uncertain`. A `dry_run` or `disabled`
podcast or Teams delivery and a dry-run To Do line are not partial.

When `local_output_folder` is set, `onedrive_web_folder` corresponds to that
output root: append `/<run_id>/<file name>` for report and MP3. When omitted,
preserve the legacy DATA mapping and append `/Briefings/<run_id>/<file name>`.
Without a web base, use the actual absolute local artifact path.
Local existence alone does not prove sync or access.
Use the same OneDrive base for the report and the MP3; do not upload or share a
file. If a verified web folder is not configured, use local file links in the
host's final response instead. Only the opt-in plugin delivery of step 2b
may post to Teams. No separate relay or other send tool is used.

If a phase was blocked, the first line is `Daily Briefing <Ddd DD Mon> — FAILED in phase <n>: <short reason>`, followed by the `Report:`, `To Do:` and `Podcast:` lines.
