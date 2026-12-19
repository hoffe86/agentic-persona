# Phase 1 — Collect

Goal: read the new data since the last successful run, reduce it to signals, and write `01-collect.json`. This phase only reads Microsoft 365. It does not create tasks.

Gaps do not block: a missing field (except optional To Do date evidence), a capped or cut-off result, a paging problem, a missing transcript or a failed call for one item is recorded in `coverage` and `errors` with `complete: false` for that source, and all other sources continue. Only these conditions make a run `blocked`: the To Do target list cannot be read, or no mail folder can be read at all.

## 1. Start

1. Read `config.json` and the state file for `config.mode` (see "Modes" in
   the shared rules). No state means first run. Load the complete
   [To Do UI contract](todo-browser.md) unless current and in context for this run.
   Reload after compaction or context loss; a summary is not sufficient.
   Recover unresolved To Do write journals from earlier run folders as the
   contract defines; never replay their actions.
2. Resume after a compaction: continue an existing run only when all of these are true: you remember from this conversation that you started phase 1 of it; `current-run.json` and `lock.json` have the same `run_id`; the `run_id` is from today; `current-run.json` has `"phase1_done": false`. Then keep the block files that exist in `collect/` and make only the missing blocks. Else, continue with step 3.
3. If `lock.json` exists and its `started` time is less than 3 hours ago, output `BLOCKED phase 1: another run is active since <time>` and stop.
4. `run_id` = today as `YYYY-MM-DD`. If `runs/<run_id>` exists, use `<YYYY-MM-DD>-<HHmmss>`. Make `runs/<run_id>/collect/`.
5. Write `lock.json` = `{"run_id", "started"}` and `current-run.json` = `{"run_id", "run_dir", "mode", "started", "timezone", "phase1_done": false}`. `mode` is `config.mode`. Replace older versions of these two files. At the end of this phase, set `phase1_done` to `true`.

## 2. Windows

Sources with a cursor: `mail:<folder path>`, `teams_chats`, `teams_channels`, `meetings`, `documents`. The To Do and calendar blocks are always read in full.

1. `since` = `state.cursors[<source>]` minus `config.scan.overlap_hours`.
2. If there is no cursor, or it is older than `config.scan.max_days` days, `since` = now minus `config.scan.first_run_days` days.
3. For `meetings`, `since` is never older than 7 days.
4. `until` = the start time of this run. Read each source only in the window `[since, until)`, so that paging stays stable while new data arrives.
5. Budget: read max `config.scan.max_bodies_per_run` full mail bodies in a run. Read the mail folders in this order: Sent Items, Inbox, the other `priority` folders, then `secondary`. In each folder, read the oldest mail first. When the budget is used up, stop and save `processed_until` = the received time of the last mail that you processed for each folder that is not finished. Phase 4 then moves the cursor of that folder only to `processed_until`, and the next run continues there.

## 3. Answers to decisions

For each decision in `state.open_decisions`, read the briefing files in its `briefings` list. Find the ticked option lines (see "Decisions" in the shared rules). Save:

- `decisions_answered` = `[{"id", "option", "file"}]`
- `decisions_conflicting` = ids with more than one ticked option

Do not apply the answers here. Save `collect/decisions.json`.

## 4. Block: To Do

1. Prefer the installed To Do desktop app through supported computer-use tools,
   otherwise the browser plugin or Playwright UI tools, as the UI contract
   defines. Automatically select an existing
   exact matching account before the baseline, then verify the To Do UI account
   against the exact signed-in WorkIQ account, without requiring tenant proof.
   Do not use WorkIQ To Do tools.
2. Discover all list names in the UI. Run `todo_ui.py resolve-lists` with the
   actual config and observed inventory as the UI contract defines.
   Keep `todo_config`, `observed_lists` and `list_resolution`.
   Require one strict exact ordinary target list. Read its open and completed
   tasks and open tasks in uniquely resolved evidence lists, retaining actual
   observed names in tasks, `evidence_lists` and coverage. Unresolved lists
   remain gaps; an LLM suggestion is briefing-only and never authorizes reads or writes.
3. Read task details and full notes; retain the normalized fields, stable UI
   locators, selected `ui_surface`, and per-list/status completeness evidence from the UI contract.
   Require a matched `detail_title`. For open tasks, read only immediately
   visible dates. Record unreadable dates as unknown (`due_verified: false`,
   omit `due`), not `due: null`. Skip date checks for completed tasks.
   Never open a date picker. Missing date evidence alone never affects
   `details_read`, coverage or run health.
   Checkpoint full task records in batches, not only counts; resume traversal
   from retained stable identities after errors.
   Record missing required details and incomplete virtualized sections as gaps,
   never as empty results. Both modes use read-only UI gestures here.
4. Check `Ref: DB2` keys and stable UI locators. Do not translate old connector
   IDs or fabricate IDs from row positions. Without a stable task locator,
   retain its duplicate evidence but do not seed an actionable task identity.
5. First run only: seed each open target task with a stable ID as
   `todo:<task id>`, title and links. Keep `created: null` if not exposed.
6. Save `collect/todo.json` using the UI baseline contract, and carry
   recovered `todo_write_holds`. Missing UI/sign-in/account proof or an
   unreadable/ambiguous target makes the run `blocked`. Incomplete sections or
   evidence lists make it `partial` and block phase 3 writes, not other reads.

## 5. Source research

Blocks 6–11 call the read-only [briefing-source-research](../../briefing-source-research/SKILL.md)
skill and follow its evidence rules. On Copilot, use this plugin's skill
content from context, not a file read. Stop if it is missing or its source
is unclear. Pass the identity with
`connection_trust: "user_managed"` and the exact signed-in account identifier
(or `null` if unavailable), plus `config.microsoft_tenant_id` for explicit
source filtering, not authentication proof. Keep the returned identity in
`01-collect.json`; downstream consumers use the account for matching, not
tenant proof. Also pass
`config.timezone`, the windows from section 2 and the limits and selections
named in each block. Map its coverage states to `coverage`: `complete` and
`empty` set `complete: true`; `incomplete`, `denied` and `missing` set
`complete: false` with the reason in `error`. Keep `processed_until` from the
research result. Keep tool results small with date filters and limits, and
read each item once.

## 6. Block: Calendar

Research `calendar` as [calendar.md](../../briefing-source-research/references/calendar.md) defines,
from today minus `config.scan.calendar_back_days` to today plus
`config.scan.calendar_ahead_days`. Keep `preview` only for today's events.
Derive `ooo_days`. Save `collect/calendar.json`.

## 7. Block: Mail

Research `mail` with these selections: `config.mail.excluded_folders`,
`config.mail.notification_folders`, `config.mail.priority_folders`,
`config.mail.priority_rule_names`, `config.mail.deadline_keywords`,
`config.scope.excluded_senders`, and the budget from section 2. Pass
mail-sourced open items of the state and `seed_items` for done checks. After
each folder, save its signals and coverage to `collect/mail-<nn>.json`.

## 8. Block: Teams chats

Research the chats part of
[instant-messaging.md](../../briefing-source-research/references/instant-messaging.md). Pass chat-sourced
open items of `state.items` and `seed_items` for done checks. Save
`collect/chats.json`.

## 9. Block: Teams channels

Research the channels part of
[instant-messaging.md](../../briefing-source-research/references/instant-messaging.md) with
`config.teams.channel_scan_teams`, `config.teams.engagement_team_pattern` and
`config.teams.mention_sweep`. Save `collect/channels.json`.

## 10. Block: Meetings

Research `call_meeting_transcripts` for the `meetings` window. Keep only the
user's segments plus the 2 segments before each. Record meetings without a
published transcript in `pending_transcripts`; phase 4 keeps the `meetings`
cursor at the earliest pending meeting end so late transcripts are rechecked.
Save `collect/meetings.json`.

## 11. Block: Documents (best effort)

Research [documents.md](../../briefing-source-research/references/documents.md). Save
`collect/documents.json`.

## 12. Signals

From each mail, message, transcript segment or comment, keep only signals:

| Type | Use when |
|---|---|
| `commitment_candidate` | The user wrote a promise, an acceptance or soft wording ("ich schau mal"). Phase 2 decides if it is clear. |
| `deadline_candidate` | A mail asks each recipient, or the user, to act by a date: register, sign up, enroll, RSVP by link or form, submit, nominate, complete training, or meet an HR or admin deadline. |
| `personal_action` | A mail or notification asks the user personally to act, without a date: approval needed, returned Connect, expense or GRM action, certificate renewal. |
| `needs_response` | A direct question or request to the user that the user did not answer or accept. |
| `done_evidence` | A later message or mail shows that a known item is done: "done", "erledigt", file or link sent, confirmation of a registration or submission, approval completed, request withdrawn. |
| `waiting_for_you` | Review requests, approvals and flagged mails that wait for the user. |
| `org_radar` | Important news without an action from priority folders. Max 5 for each organisation. |
| `travel` | Trips and bookings from today to 14 days ahead. |

Signal fields:

```json
{
  "sid": "s001",
  "type": "commitment_candidate",
  "key": "cm:teams:<message id>",
  "source": "mail|teams|meeting|doc",
  "where": "chat with <name> | <folder path> | <team>/<channel> | <meeting> | <file>",
  "tier": "priority|secondary|notifications|chat|channel|meeting|doc",
  "rule": "<rule name> or null",
  "from": "<name>",
  "at": "YYYY-MM-DDTHH:mm",
  "user_words": "<verbatim, or null>",
  "request": "<verbatim request, max 300 characters, or null>",
  "deadline_text": "<verbatim deadline sentence, or null>",
  "action_link": "<registration or form link, or null>",
  "context": "<max 240 characters>",
  "related": "<state key or To Do task id, or null>",
  "labelled": false,
  "sensitivity": "unlabelled|labelled|unknown",
  "link": "<deep link, or null>"
}
```

Rules:

1. Quote verbatim. Obey the sensitivity rule.
2. Write one signal for each deliverable. A message with two promises gives two signals.
3. Take `link` and `sensitivity` from the research evidence. A default
   `labelled: false` alone does not clear a source for speech processing.

## 13. Write `01-collect.json`

Merge the block files with Python into `runs/<run_id>/01-collect.json`:

```json
{
  "status": "ok|partial|blocked",
  "errors": [],
  "run_id": "", "mode": "", "started": "", "until": "",
  "identity": { "connection_trust": "user_managed", "account": "<exact signed-in account identifier>" },
  "windows": { "<source>": "<since>" },
  "coverage": [ { "source": "mail:Inbox/Organisation", "tier": "priority", "rules": [], "items": 0, "bodies_read": 0, "complete": true, "processed_until": null, "error": null } ],
  "scope_skips": { "excluded_senders": 0, "other_tenant": 0 },
  "pending_transcripts": [],
  "decisions_answered": [], "decisions_conflicting": [],
  "todo": { "ui_surface": null, "account_verified": false, "target_list": { "name": "", "id": null }, "todo_config": { "target_list": "", "evidence_lists": [] }, "observed_lists": [], "list_resolution": null, "lists_complete": false, "evidence_lists": [], "coverage": [], "tasks": [], "truncated": [] },
  "todo_write_holds": [],
  "seed_items": [],
  "calendar": [], "ooo_days": [],
  "signals": []
}
```

`complete` is `true` only when all pages, bodies and transcript segments of the source were read. `partial`: at least one source is incomplete.

## 14. Output

One line only: `OK|PARTIAL|BLOCKED phase 1: <m> mails (<p> priority folders), <c> chats, <ch> channel posts, <t> transcripts; <s> signals; gaps: <list or none>`.
