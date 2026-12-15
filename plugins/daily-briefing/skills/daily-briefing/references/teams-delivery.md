# Teams self-chat delivery

Optional. Phase 4 step 2b posts one short message to the verified user's own
Teams self-chat ("chat with yourself"). It links to the report and podcast that
the run already wrote. It never uploads, shares or changes access to a file,
and it never posts to another chat, channel or person.

## When it runs

All of these must be true; otherwise record the status shown and do not post.

| Condition | Otherwise |
|---|---|
| `config.delivery.teams.enabled` is `true` | `disabled` |
| No other sender is known to be active for this run | `blocked`, reason `duplicate_owner` |
| Effective mode is `persist` | `dry_run` (message built and recorded, never sent) |
| The briefing file of this run exists | `skipped`, reason `no_report` |
| A connected tool can read chats, read file metadata and send a chat message | `blocked`, reason `tool_unavailable` |
| The self-chat is resolved and verified | `blocked`, reason `self_chat_unverified` |
| The report has a verified web link | `blocked`, reason `link_unverified` |

This is the only supported Teams delivery path. Do not configure a separate
host relay. No extra host binding is required to enable this opt-in path.

## Self-chat verification

1. Use the exact signed-in WorkIQ account from phase 1: account object ID or
   UPN, not a display name. Match the delivery tool's account to it; missing
   account metadata or a mismatch blocks delivery. Connection trust is
   user-managed; do not require WorkIQ tenant proof. Keep
   `config.microsoft_tenant_id` for the self-chat source filter below.
2. List the user's chats with a connected read tool. The self-chat is the chat
   whose type is a one-on-one or self chat, whose web URL tenant ID equals the
   configured tenant, and whose only member is that exact user. This chat
   check is a write safeguard, not verification of the connection's tenant.
3. Exactly one match is required. Zero or several matches mean
   `self_chat_unverified`. Never create a chat and never pick a chat by title.

## Links

1. Only web links are allowed. A local path (`C:\…`, `file:`, `\\server`)
   never goes into the message.
2. Verify each link with a connected file-metadata read in the same tenant:
   the item exists at the expected DATA-relative path
   `Briefings/<run_id>/<file name>` under the synced DATA folder
   and returns a `webUrl` that starts with `config.onedrive_web_folder`. Use the
   returned `webUrl`. The configured HTTPS base corresponds to DATA; append
   `/Briefings/<run_id>/<file name>` when forming candidate output links.
   Local folder or file existence is not evidence of sync or access.
3. The report link is required. The podcast link is added only when
   `04-podcast.json` is `ready`, `config.delivery.teams.include_podcast_link`
   is not `false`, and the MP3's link verifies the same way. An unverified
   podcast link is dropped and named as `podcast link unverified`.
4. Never change sharing or permissions to make a link work. A file that is not
   yet synced makes the report link unverified: `blocked`, `link_unverified`.

## Message

Plain text, at most 8 lines and 600 characters:

```
Daily Briefing <Ddd DD Mon> — <dl> deadlines · <d> decisions waiting[ · PARTIAL]
Report: <verified report webUrl>
To Do: <To Do line from the outcome summary>
Podcast: <verified MP3 webUrl or status>
```

Sanitize: no TL;DR lines, no quotes, names, subjects or source text; no
labelled or unknown-sensitivity content; remove line breaks inside values and
the sequences `<!--` and `-->`. The full report text and the audio file are
never posted or attached.

## Durable send record

`runs/<run_id>/05-teams-delivery.json`, validated with
`python "$RULES\..\scripts\delivery_record.py" validate <file>`:

```json
{
  "run_id": "<current run>",
  "status": "disabled|dry_run|blocked|pending|sent|uncertain|failed|skipped",
  "reason": null,
  "chat_id": null,
  "intent_hash": "<sha256 of the exact message text>",
  "links": { "report": null, "podcast": null },
  "intent_written": "<ISO time>",
  "sent_message_id": null,
  "verified_by": null
}
```

1. Write the record with `status: "pending"` and the `intent_hash` before the
   send call. Without a valid pending record, do not send.
2. Call the send tool once. Mark `sent` only when the tool returns a message
   ID (`verified_by: "returned_id"`) or a read-back of the self-chat finds a
   message from the user with the same text after `intent_written`
   (`verified_by: "read_back"`).
3. A timeout, a lost response or an error that does not prove failure is
   `uncertain`. Do not retry. Phase 4 carries it in `teams_delivery_holds`.
4. A clear refusal before delivery (for example permission denied) is
   `failed` with a short non-sensitive reason. Do not retry in the same run.
5. Reasons contain no message text beyond the sanitized summary, no tokens and
   no raw service responses.

Transitions are checked by
`python "$RULES\..\scripts\delivery_record.py" transition <file> <status>`.

## Reconciliation

Before building a new message, read `teams_delivery_holds` from the state. For
each hold, read the self-chat messages after its `intent_written` time:

- A matching message (same `intent_hash`): set that record to `sent` with
  `verified_by: "reconciled"` and remove the hold.
- No match after the read covered the full interval: keep it `uncertain`, add
  a run-health line and leave it for the user. Never re-send an earlier
  run's message automatically.

## Failure isolation

Delivery runs after the report, tasks and podcast are written. A `blocked`,
`failed` or `uncertain` delivery never deletes, rewrites or rolls back them.
It makes the run `PARTIAL` and appears as the `Teams:` line of the outcome
summary.
