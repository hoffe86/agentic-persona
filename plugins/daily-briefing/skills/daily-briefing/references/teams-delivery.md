# Teams delivery

Optional. Phase 4 step 2b posts one short message to the verified user's own
Teams self-chat ("chat with yourself") by default. An explicit
`config.delivery.teams.destination` permits one selected chat or channel instead.
It links to the report and podcast that
the run already wrote. It never uploads, shares or changes access to a file,
and never creates a chat, channel, membership or permission grant.

## When it runs

All of these must be true; otherwise record the status shown and do not post.

| Condition | Otherwise |
|---|---|
| `config.delivery.teams.enabled` is `true` | `disabled` |
| No other sender is known to be active for this run | `blocked`, reason `duplicate_owner` |
| Effective mode is `persist` | `dry_run` (message built and recorded, never sent) |
| The briefing file of this run exists | `skipped`, reason `no_report` |
| The same-account connected tools can read the destination, read file metadata and create a message there | `blocked`, reason `tool_unavailable` |
| With no explicit destination, the default self-chat is resolved and verified | `blocked`, reason `self_chat_unverified` |
| When configured, an explicit destination passes fresh exact-ID, account, tenant and access checks | `blocked`, reason `destination_unverified` |
| The report has a verified web link | `blocked`, reason `link_unverified` |

This is the only supported Teams delivery path. Do not configure a separate
host relay. No extra host binding is required to enable this opt-in path.

## Destination verification

1. Use the exact signed-in WorkIQ account from phase 1: account object ID or
   UPN, not a display name. Match the delivery tool's account to it; missing
   account metadata or a mismatch blocks delivery. Connection trust is
   user-managed; do not require WorkIQ tenant proof. Keep
   `config.microsoft_tenant_id` for the destination source check below.
2. With no `destination` setting, list the user's chats with a connected read tool. The self-chat is the chat
   whose type is a one-on-one or self chat, whose web URL tenant ID equals the
   configured tenant, and whose only member is that exact user. This chat
   check is a write safeguard, not verification of the connection's tenant.
   Exactly one match is required. Zero or several matches mean
   `self_chat_unverified`. Never create a chat and never pick a chat by title.
3. An explicit object is either
   `{"type":"chat","chat_id":"…","display_name":"…","tenant_id":"…"}`
   or `{"type":"channel","team_id":"…","channel_id":"…","display_name":"…","tenant_id":"…"}`.
   `display_name` and `tenant_id` are optional; unknown fields, missing IDs,
   mixed chat/channel IDs, null and other types are invalid. Omission alone
   restores self-chat. An invalid or inaccessible selection **blocks** delivery;
   never fall back to self-chat, another channel or a title match.
4. Immediately before each send, use fresh successful metadata reads under
   that same account. Picker metadata and saved labels are not evidence:
   - Chat: read the exact `/me/chats/{chat-id}` and require returned `id` to
     match exactly. Require `tenantId` (or its Teams `webUrl` tenant ID) to
     equal `config.microsoft_tenant_id`. Conflicting tenant evidence blocks.
   - Channel: read `/teams/{team-id}` and
     `/teams/{team-id}/channels/{channel-id}`. Require both exact returned IDs,
     a successful delegated channel read by that account, and the team's
     returned `tenantId` to equal the configured tenant. The channel read
     must use that exact team path, not a search by channel name.
   - If saved `tenant_id` is present, it must also equal the configured tenant.
     Missing fresh tenant evidence blocks writes, not unrelated source reads.
   - A denied or unsupported read/create operation blocks delivery. Never
     change permissions or call APIs directly to bypass it.
5. The offline helper `delivery_record.py verify-destination <proof.json>`
   checks a local JSON object with keys `destination` (null for default
   self-chat), `configured_tenant`, `expected_account`, `actual_account`, and
   fresh Graph metadata objects `chat`, or `team` and `channel`.
   Self-chat `chat.members` must contain exactly the expected `userId`.
   Use account object IDs when calling the helper (resolve a phase-1 UPN to
   the same exact user first). Store this proof only in DATA for this run;
   the helper does not fetch metadata or attest its freshness.

## Supported tools and metadata

The config catalog reads metadata only through the user's explicitly selected
WorkIQ connection: `/me/todo/lists?$select=id,displayName&$top=50`,
`/me/chats?$top=50&$expand=members`, `/me/joinedTeams`, and
`/teams/{team-id}/channels?$select=id,displayName,membershipType`.
List chats does not support `$select`; expanding only members provides names
for untitled chats without requesting message previews. Joined teams does not
support query options; channels supports `$select` but not `$top`. Pages and
responses are bounded. Missing metadata, unsupported responses or denied
operations fail visibly, never guessed endpoints. Mail and To Do names retain
manual editing; Teams destinations require an accepted metadata selection.

The To Do picker stores names only. It grants no WorkIQ task reads/writes or
runtime API access. The To Do runner remains browser-driven with exact target
name matching and stripped/casefolded evidence-name matching. Metadata does
not prove the browser account or uniqueness there.

At runtime discover the exact connected operation schema before use. Send one
plain-text message through the connected create operation for
`/chats/{chat-id}/messages` or
`/teams/{team-id}/channels/{channel-id}/messages`, using JSON
`{"body":{"contentType":"text","content":"<sanitized message>"}}`.
Encode IDs as individual path segments; never accept arbitrary URLs.
The helper's `message_path()` builds these paths offline after verification.
WorkIQ's default path allowlist documents `/me/`, user resources and `/sites/`;
`/chats/` and `/teams/` operations may be unsupported under tenant policy.
If the exact operation is unavailable, record `tool_unavailable`; do not
invent an alias, use shell HTTP, or treat a configured selection as proof of
tool support. Ordinary channel sending requires delegated `ChannelMessage.Send`;
never use migration/import mode.

## Links

1. Only web links are allowed. A local path (`C:\…`, `file:`, `\\server`)
   never goes into the message.
2. Verify each link with a connected file-metadata read in the same tenant:
   the item exists at `<run_id>/<file name>` under the synced
   `config.local_output_folder`, and returns a `webUrl` that starts with
   `config.onedrive_web_folder`. Use the returned `webUrl`. When the output
   setting is omitted, the legacy base corresponds to DATA instead: use
   `Briefings/<run_id>/<file name>` and append
   `/Briefings/<run_id>/<file name>` when forming candidate links.
   With an explicit output root, append only `/<run_id>/<file name>`.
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
  "destination": { "type": "channel", "team_id": "<exact id>", "channel_id": "<exact id>", "tenant_id": "<destination tenant>" },
  "intent_hash": "<sha256 of the exact message text>",
  "links": { "report": null, "podcast": null },
  "intent_written": "<ISO time>",
  "sent_message_id": null,
  "verified_by": null
}
```

1. Write the record with `status: "pending"` and the `intent_hash` before the
   send call. Store the exact freshly checked destination, including its tenant.
   For chat destinations, optional legacy `chat_id` must agree with it; for
   channels omit `chat_id` or leave it null. Old records with only `chat_id`
   remain readable. Without a valid pending record, do not send.
2. Call the send tool once. Mark `sent` only when the tool returns a message
   ID (`verified_by: "returned_id"`) or a read-back of the exact destination finds a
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

Before building a new message, read `teams_delivery_holds` from the state. Each
hold retains its original destination IDs and tenant, intent hash and time.
Do not reroute an old hold when config changes. For each hold, reverify the
same account and original destination, then read that exact chat or channel's
messages after its `intent_written` time. Legacy `chat_id` holds use their
original self-chat with the existing self-chat safeguard. An unavailable
destination or incomplete interval remains uncertain:

- A matching message (same `intent_hash`): set that record to `sent` with
  `verified_by: "reconciled"` and remove the hold.
- No match after the read covered the full interval: keep it `uncertain`, add
  a run-health line and leave it for the user. Never re-send an earlier
  run's message automatically.

## API references

- [WorkIQ fetch, create and allowed paths](https://learn.microsoft.com/microsoft-365/copilot/extensibility/work-iq/mcp/tool-reference)
- [List To Do lists](https://learn.microsoft.com/graph/api/todo-list-lists?view=graph-rest-1.0)
- [List chats and supported query options](https://learn.microsoft.com/graph/api/chat-list?view=graph-rest-1.0)
- [List joined teams](https://learn.microsoft.com/graph/api/user-list-joinedteams?view=graph-rest-1.0)
- [List channels](https://learn.microsoft.com/graph/api/channel-list?view=graph-rest-1.0)
- [Send a channel message](https://learn.microsoft.com/graph/api/channel-post-messages?view=graph-rest-1.0)

## Failure isolation

Delivery runs after the report, tasks and podcast are written. A `blocked`,
`failed` or `uncertain` delivery never deletes, rewrites or rolls back them.
It makes the run `PARTIAL` and appears as the `Teams:` line of the outcome
summary.
