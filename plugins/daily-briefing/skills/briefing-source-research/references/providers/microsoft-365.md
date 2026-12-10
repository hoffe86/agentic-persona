# Provider: Microsoft 365

The implemented provider. Category references use logical operations; this
file maps them to the Microsoft 365 tool families that hosts expose. Discover
the connected schemas at run time. Parameters and paging below are facts about
the named tools, not a schema for another connector.

## Tool families

| Family | Where | Notes |
|---|---|---|
| Scout built-in `workiq_*` tools | Scout | Direct typed tools. Connection status via `m_m365_status`; exact signed-in account via supported account metadata. No tenant proof prerequisite. |
| Connected WorkIQ MCP | Copilot hosts | Operation discovery plus a generic `call_function`; inspect the actual schema and returned fields first. |
| Agent 365 MCP tools | Copilot hosts | Typed reads where connected. Use only read operations. |
| Read-only WorkIQ ask | Any host | A connected ask tool, or a local WorkIQ command configured and verified by the user during setup. Never assume a profile-local path. |
| Browser plugin / Playwright | Any host | Only for Microsoft To Do, per the browser contract. |

## Connection trust

The user is responsible for choosing and maintaining the correct WorkIQ
tenant. Use the authenticated connection with `connection_trust: "user_managed"`;
do not try to prove its tenant against configuration. Missing or null tenant
metadata, including `originTenantInfo`, does not block reads. Do not select
an unsupported `tenantId` field or retry tenant discovery as a prerequisite.
Use supported account metadata for the exact To Do account match, not a
display name or domain. An unavailable exact account blocks To Do, not other
source collection. Authentication failures and access denials remain failures;
never sign in, grant consent or change the connection during a run.

`microsoft_tenant_id` is an explicit source filter, not authentication proof.
When source metadata exposes a different tenant, skip that source. Customer
systems and blocked domains remain out of scope without tenant metadata.

## Logical operation map

| Category operation | Scout tool |
|---|---|
| Mail rules, folders | `workiq_list_message_rules`, `workiq_list_mail_folders` (`recursive: true`, `folder` for children) |
| Mail list, get, thread search | `workiq_list_emails`, `workiq_get_email`, `workiq_search_emails` |
| Calendar events | `workiq_list_events` |
| Chats, chat messages | `workiq_list_chats`, `workiq_list_chat_messages` |
| Teams, channels, posts | `workiq_list_teams`, `workiq_list_channels`, `workiq_list_channel_messages` (`expand: replies`) |
| Meetings, transcripts | `workiq_list_meetings`, `workiq_list_meeting_transcripts`, `workiq_get_meeting_transcript` (`format: segments`) |
| Documents, mention sweep | Read-only WorkIQ ask |
| File metadata for web links | `workiq_list_files`, `workiq_search_files` or another connected metadata read that returns `webUrl` |

## Tool facts

| Tool | Facts |
|---|---|
| `workiq_list_emails` | Returns id, subject, from, to, date and preview. Page with `limit: 50` and `skip` until a page has fewer than 50. Use `startDate`, `endDate` and `orderBy: "receivedDateTime asc"`. There is no `webLink`, `conversationId` or `internetMessageId`. |
| `workiq_get_email` | Returns subject, from, to, cc, date and body. Use `bodyContentType: "text"`. Do not use `select`: it can make the body empty. `includeHeaders: true` adds `msip_labels`, `Message-ID`, `In-Reply-To` and `References`. There is no `uniqueBody`: ignore text after the first quoted header line ("From:", "Von:", "-----Original Message-----"). |
| Mail link | `https://outlook.office.com/mail/inbox/id/<URL-encoded message id>` |
| Mail thread | Search with `workiq_search_emails` and the subject without "RE:", "AW:", "WG:" or "FW:". |
| `workiq_list_events` | Returns id, subject, start, end, organizer, location, isAllDay, isCancelled, showAs, seriesMasterId, preview and attendees. Page with `limit: 50` and `query.skip`. The user's response is unavailable: a non-cancelled event with `showAs` busy, oof or workingElsewhere counts as accepted. |
| `workiq_list_chats` | `expand: lastMessagePreview`, `orderBy: lastMessagePreview/createdDateTime desc`, page with `skipToken`. Tenant ID appears in the chat `webUrl`. |
| `workiq_list_chat_messages` | `orderBy: lastModifiedDateTime desc`, `filter: lastModifiedDateTime gt <since in UTC>`. |
| Teams message link | If no link is returned: `https://teams.microsoft.com/l/message/<URL-encoded chat id>/<message id>`. |
| `workiq_list_meetings` | Use `limit: 50`. |
| `workiq_get_meeting_transcript` | `format: segments`; follow `nextSegmentIndex` to the end. |

Other hosts normalize their results to the same evidence. Do not apply the
Scout ID-derived URLs to another connector's IDs without evidence that the IDs
have the same format.

## Write tools

This provider is used read-only by research. The `daily-briefing` skill may
additionally use the browser To Do writes of its phase 3 and, only when
configured, one Teams self-chat post (see
[teams-delivery.md](../../../daily-briefing/references/teams-delivery.md)).
No other Microsoft 365 write is used by this plugin.
