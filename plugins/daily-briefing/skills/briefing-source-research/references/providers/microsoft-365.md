# Provider: Microsoft 365

The implemented provider. Category references use logical operations; this
file maps them to the Microsoft 365 tool families that Copilot hosts expose.
Discover the connected schemas at run time. Tool names, supported fields,
filters and paging belong to the connected provider, not to this reference.

## Tool families

| Family | Where | Notes |
|---|---|---|
| Connected WorkIQ MCP | Copilot hosts | Operation discovery plus a generic `call_function`; inspect the actual schema and returned fields first. |
| Agent 365 MCP tools | Copilot hosts | Typed reads where connected. Use only read operations. |
| Read-only WorkIQ ask | Any host | A connected ask tool, or a local WorkIQ command configured and verified by the user during setup. Never assume a profile-local path. |
| Computer-use / Browser plugin / Playwright | Local hosts | Only for Microsoft To Do, per the UI contract: installed desktop app first, then browser. |

## Connection trust

The user is responsible for choosing and maintaining the correct WorkIQ
tenant. Use the authenticated connection with `connection_trust: "user_managed"`;
do not try to prove its tenant against configuration. Missing or null tenant
metadata, including `originTenantInfo`, does not block reads. Do not select
an unsupported `tenantId` field or retry tenant discovery as a prerequisite.
Use supported account metadata for the exact To Do account match, not a
display name or domain. An unavailable exact account blocks To Do, not other
source collection. Authentication failures and access denials remain failures;
never repair or change the WorkIQ connection or grant consent during a run.
The [To Do UI contract](../../../daily-briefing/references/todo-browser.md)
allows selecting an exact matching account and attempting browser sign-in with
the known WorkIQ UPN/email. If it cannot complete, request user help under that
contract; never enter passwords, codes or tokens, add accounts or bypass a denial.

`microsoft_tenant_id` is an explicit source filter, not authentication proof.
When source metadata exposes a different tenant, skip that source. Customer
systems and blocked domains remain out of scope without tenant metadata.

## Logical operation map

| Category operation | Required read capability |
|---|---|
| Mail rules, folders | List rules and folder hierarchy, including child folders. |
| Mail list, get, thread search | List/search messages in the window; read bodies and sensitivity metadata. |
| Calendar events | List events in the absolute range with response or show-as metadata. |
| Chats, chat messages | List chats and recent activity; read messages changed in the window. |
| Teams, channels, posts | List teams and channels; read posts and replies changed in the window. |
| Meetings, transcripts | List meetings and existing transcripts; read all transcript segments with speaker attribution. |
| Documents, mention sweep | Read-only WorkIQ ask |
| File metadata for web links | Read item metadata that returns the actual `webUrl`. |

## Result mapping

1. Follow only the connected tool's declared filters, sort order and
   continuation contract. Read every page and transcript segment before
   claiming completeness. Record unsupported operations or missing fields as
   coverage gaps, not empty results.
2. Normalize returned IDs, timestamps, account identifiers, sensitivity and
   links to the category's evidence shape. Prefer returned deep links.
   Construct no URL unless the connected provider documents the returned ID
   format and URL rule; otherwise retain `null`.
3. Use current-message body text when exposed. Otherwise exclude quoted mail
   history after a returned reply boundary or quoted header. Use returned
   conversation IDs or message headers to find a thread; if unavailable,
   search the subject without reply/forward prefixes.
4. Request sensitivity metadata and headers only through supported fields.
   Unavailable sensitivity stays `unknown` and cannot clear source text for
   quoting or speech.
5. Use the user's calendar response when returned. Otherwise follow the
   [calendar response semantics](../calendar.md). Missing show-as metadata
   cannot establish acceptance.

## Write tools

This provider is used read-only by research. The `daily-briefing` skill may
additionally use the To Do UI writes of its phase 3 and, only when
configured, one Teams self-chat post (see
[teams-delivery.md](../../../daily-briefing/references/teams-delivery.md)).
No other Microsoft 365 write is used by this plugin.
