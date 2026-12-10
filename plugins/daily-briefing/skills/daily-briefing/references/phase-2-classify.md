# Phase 2 — Classify

Goal: decide which items become tasks, which items go into the briefing, and which items need a decision by the user. Do not call Microsoft 365 or browser tools. Use only the files.

## 1. Start

1. Read `current-run.json`, `runs/<run_id>/01-collect.json`, the state file of the run mode (if it exists) and `config.json`. Use the mode in `current-run.json`.
2. If `01-collect.json` is missing or `blocked`, write `02-classify.json` with `status: blocked` and output `SKIPPED phase 2: <reason>`.

## 2. Answers to decisions

Apply each answer in `decisions_answered`:

| Option | Effect |
|---|---|
| `create` | Make a task candidate from the `candidate` that the decision stored, with `ownership: confirmed` and the evidence "Confirmed by the user in <file>, decision <id>". Calculate the importance again for today. |
| `ignore` | Set the item status to `ignored`. Never propose it again. |
| `done` | Add a `complete_actions` entry with `user_confirmed: true`, the decision id, exact target list and stable task locator/reference from the stored single answered open decision. An old connector ID without a matching UI locator/reference is not completion authority. |
| `keep` | Set `snoozed_until` = today + 7 days. Make no "likely done" decision for this task before that date. |

Put each answered decision into `decisions_closed`. For `create` and `done`, set `"pending_effect": true`: phase 4 closes the decision only when phase 3 succeeded, else the decision stays open. For each id in `decisions_conflicting`, keep the decision open and add the note "More than one option was ticked."

A `create` answer removes only the doubt that the decision asked about (for example unclear wording, or a possible match). All other checks in sections 6 and 7 still apply.

## 3. Commitment gate

Give each `commitment_candidate` one value.

**clear** — one of these is true:

1. The user promises a concrete deliverable or action, in the first person, without a condition. Examples: "I'll send you the slides tomorrow", "I will prepare the overview", "let me check and get back to you by Friday", "I'll take this", "ich schick dir die Folien morgen", "dann bereite ich eine Übersicht vor", "mach ich", "kümmere mich drum", "übernehme ich", "ich schreib's als Kommentar in die Story", "Einladung kommt", "kommt heute noch".
2. The user accepts a request that is addressed to the user, and the thread shows the deliverable. Examples: "yes, will do", "sure, I'll handle it", "ja, mache ich", "geht klar", "passt, bis Freitag".
3. The user offered something with a condition ("if you want, I can …", "wenn ihr wollt, kann ich …"), the other person accepted, and the user did not withdraw the offer.
4. The user confirmed the item in a briefing decision.

**ambiguous** — soft wording, or the deliverable is not clear. Examples: "ich schau mal", "ich schau es mir an", "kann ich mir anschauen", "mal sehen", "sollte gehen", "I'll try", "I can have a look", "maybe", "should be possible". → decision `create | ignore`.

**none** — not a commitment:

- A request that the user did not accept. It becomes `needs_response`.
- Reactions, or "ok", "👍", "thanks", "noted", "danke" without an accepted, concrete ask.
- "we should", "let's", "someone should", "wir sollten", "lass uns".
- Questions.
- Promises by other people.
- AI recap action items without the user's own words.
- Asks to a group or to "the team" that the user did not accept personally.

## 4. Deadline gate

A `deadline_candidate` is a `deadline_action` only when all of these are true:

1. The sender is internal Microsoft: HR, events, org, site or team admins, management, an organisation in `config.org_radar.organisations`, global company communications, compliance or learning. The mail goes to the user or to a group of the user. Mail that a rule moved counts.
2. Each recipient must do a concrete personal action: register, sign up, enroll or RSVP by link or form (Christmas party, team or org event, offsite, all-hands with registration, internal training); submit a form, nomination, survey or self-assessment that the user must complete; complete mandatory training or compliance; meet an HR, benefits or admin deadline.
3. The mail states a deadline date that is today or later.
4. It is not done: no `done_evidence`, no confirmation, no accepted invite for the event (see [calendar response semantics](../../briefing-source-research/references/calendar.md)), no completed training.

These are not deadline actions: external or vendor marketing, external webinars, optional surveys without a date, past deadlines, actions for other roles, countries or sites, and invites without a deadline (to accept or decline is calendar administration).

If you are not sure that the action applies to the user, or you are not sure about the date → decision `create | ignore`.

## 5. Personal actions

`personal_action` signals do not become tasks automatically. Show them in "Waiting for you" and add a decision `create | ignore`.

## 6. Done and tracked elsewhere

For each clear commitment and each deadline action:

1. Done: `done_evidence` for this item → status `fulfilled`. No task.
2. Calendar: the committed activity is itself a calendar event (meeting, call, workshop, presentation, review, appointment, focus block) → `tracked_elsewhere: calendar`. A promise to set up a meeting that now exists → `fulfilled`.
3. A different deliverable is not tracked because a related meeting exists. "Send the deck after the meeting" stays a task. A registration deadline is not tracked by the event invite, unless the invite counts as accepted (see [calendar response semantics](../../briefing-source-research/references/calendar.md)) or the user registered.
4. The same item exists in the collected To Do lists, in Planner, or as a work item, PR or issue that a message shows as assigned to the user → `tracked_elsewhere: <system>`. Do not infer a complete inventory of unconfigured lists or Planner.
5. A possible match that you are not sure about → decision `create | ignore` with the reason.

## 7. Duplicates

Check in this order:

1. The same key is in `state.items` with the status `created`, `existing`, `fulfilled`, `tracked_elsewhere`, `ignored` or `expired` → no new task (`known`). A key in `todo_write_holds` is reconciliation-only, never a new write. The status `decision_open` does not block: a `create` answer or a later clear commitment can still make the task.
2. A To Do task has the line `Ref: DB2 <key>` → `existing`.
3. A collected To Do task (open or completed) has the same normalized title, or clearly the same scope (same deliverable, same person, same period) → `existing`. Normalize: lowercase and trim, remove a trailing ` [high]`, ` [normal]`, ` [low]` or ` — due YYYY-MM-DD`, then remove punctuation and collapse whitespace. Use `normalize_title` in the local To Do helper for exact comparisons. Never use title-only matching to complete, correct or resolve an attempted write.
4. Two signals for the same deliverable or deadline → merge them into one candidate and keep all links.

Never merge different deliverables, events, PRs or periods.

Item status values in `state_changes`: `created`, `existing`, `fulfilled`, `tracked_elsewhere`, `ignored`, `expired`, `decision_open`, `needs_response`, `done`.

## 8. Task candidates

Make a candidate for each clear commitment and each deadline action that passed sections 6 and 7.

Also take each entry of `state.retry_candidates` (a task that an earlier run could not write). Check it again with sections 6 and 7, then add it to the candidates first.

Keep unresolved state/collected `todo_write_holds` in a separate
`reconcile_actions` array, with the original operation, payload and locator.
Do not turn them into candidates or mark them `existing` by title alone.
Remove matching ordinary candidates/retries; a held effect must never be
replayed. Missing held payload/identity is a write-blocking coverage error.

- `title`: short and stable, without dates. Commitment: verb + deliverable + person, for example "Send the VB40 timing overview to Anja". Deadline action: "Register for <event> <year>", "Complete <training>".
- `importance`: `high` if it is due in 2 working days or less, or if the source says that it is urgent. Else `normal`.
- `due`: for a commitment, only a time from the user's words or from the accepted request; for a deadline action, the stated deadline; else null. Save `due_source`.
- `note`: max 5 lines and 600 characters:

```
What: <one sentence>
Your words: "<quote>" — <where>, <YYYY-MM-DD>          (commitment)
Deadline: "<quote>" — <sender>, <YYYY-MM-DD>            (deadline action)
Due: <YYYY-MM-DD> (<due_source>) | none stated
Open: <link>[ · Action: <action link>]
Ref: DB2 <key>
```

For a labelled source, write `(labelled — open the link)` instead of the quote.

## 9. Open tasks

For each open To Do task in the target list:

1. If `done_evidence` matches the task and the task is not snoozed → decision `done | keep` with the evidence ("Likely done: …").
2. Collect the tasks that are overdue, due today, or due in 7 days or less.

Make max `config.decisions.max_likely_done_per_run` "likely done" decisions in a run. Start with the oldest task.

Only offer an actionable `done` decision for a stable task URL or unique
reference in the target list. Store `task_ref` and `task_list` with the decision.
Show other likely-done items as manual review, not a title-only completion.
Unknown creation dates sort after known dates.

## 10. Decisions

1. New decisions: ambiguous commitments, unclear deadline actions, possible tracked-elsewhere matches, personal actions, likely-done tasks. Take the decisions in `state.decision_backlog` first.
2. Carry forward the open decisions in `state.open_decisions` that are not answered and not expired. Keep their ids.
3. Give each new decision an id `D<YYYYMMDD>-<nn>`, a type (`create` or `done`), a question of one line, the evidence (quote, where, date, link) and its options. A `create` decision also stores the full `candidate` (shared rules, "Decisions").
4. Make max `config.decisions.max_new_per_run` new decisions in a run. Put the rest, as full decision objects without an id, into `decisions_backlog`. Start with the items that are due soon, then the newest.
5. For the item of each new decision, add a `state_changes` entry with the status `decision_open`. When a decision expires, set its item to `expired`.

## 11. Briefing model

Prepare the data for phase 4. Do not write Markdown here.

For each briefing item, retain `source_refs` with the supporting signal's `sid`,
`at` and `sensitivity` (`unlabelled`, `labelled` or `unknown`). For calendar and
existing-task items, retain the same sensitivity evidence if available.
`labelled: true` always means `labelled`; absence of reliable sensitivity
evidence means `unknown`, not `unlabelled`. Preserve this provenance through
merges and carried items. Phase 4 may narrate source details only when all
supporting sources are confirmed `unlabelled`; otherwise it uses a neutral
reminder. This does not change task gates or the written briefing.

| Part | Content |
|---|---|
| `tldr` | Max 3 lines: the most important things for today. |
| `today` | Meetings of today (time, subject, organizer, location or online, preparation from the body or from a related commitment), focus windows of 60 minutes or more between 08:00 and 18:00, out-of-office, travel. |
| `week_ahead` | On Mondays only: busiest days, deadlines in this week, key meetings. |
| `commitments` | New task candidates, tasks due or overdue, fulfilled in this run, tracked elsewhere. |
| `deadlines` | New, done or registered, tracked elsewhere. |
| `waiting_for_you` | Personal actions, review and approval requests, flagged mails. |
| `needs_response` | Direct asks that the user did not accept. |
| `org_radar` | For each organisation, max 5 bullets. |
| `decisions` | Open decisions, new and carried forward. |
| `health` | Coverage, gaps, scope skips, counts. |

## 12. Write `02-classify.json`

```json
{
  "status": "ok|partial|blocked",
  "errors": [],
  "run_id": "", "mode": "",
  "candidates": [ { "key": "", "class": "commitment|deadline_action", "title": "", "importance": "normal", "due": null, "due_source": null, "note": "", "links": [], "ownership": "explicit|confirmed", "evidence": "", "decision_id": null } ],
  "complete_actions": [ { "decision_id": "", "user_confirmed": false, "task_id": null, "task_ref": null, "task_list": "", "title": "" } ],
  "reconcile_actions": [],
  "skips": [ { "key": "", "title": "", "reason": "known|existing|fulfilled|tracked_elsewhere|ignored", "ref": "" } ],
  "decisions": [ { "id": "", "type": "create|done", "question": "", "evidence": "", "link": null, "options": [], "item_key": "", "task_id": null, "task_ref": null, "task_list": null, "candidate": null, "created": "", "carried": false } ],
  "decisions_backlog": [],
  "decisions_closed": [ { "id": "", "option": "", "pending_effect": false } ],
  "state_changes": [ { "key": "", "class": "", "title": "", "status": "", "first_seen": "", "last_seen": "", "links": [], "snoozed_until": null } ],
  "briefing": {},
  "counts": {}
}
```

## 13. Output

One line only: `OK phase 2: <c> new tasks (<cm> commitments, <dl> deadlines), <k> known or existing, <f> fulfilled, <t> tracked elsewhere, <d> decisions`.
