---
name: daily-agenda
description: >-
  Read-only daily or weekly agenda from Microsoft 365 calendar, To Do
  (desktop or browser UI) and unread mail needing a reply, via
  briefing-source-research. USE FOR: today's or this week's agenda or
  schedule, morning summary, morning overview, weekly overview, "what's coming up",
  "what do I have coming up", plan my day or week. DO NOT USE FOR: filing or
  changing tasks, answering meetings, sending mail, writing briefing state
  or the scheduled Daily Briefing (use daily-briefing).
---

# Daily and weekly agenda

Prioritize the user's calendar, open tasks and mail awaiting a reply in chat.
Read-only: no file or state writes, task changes or Teams posts.

## Inputs

1. Scope: **today** by default (the runtime's current local date); **this work
   week (Mon–Fri)** when the user says "week", "weekly" or names a week. Never
   guess the date.
2. Use this skill's harness-provided base directory as `SKILL`. Resolve DATA
   once with `& "<SKILL>\..\daily-briefing\scripts\resolve-data.ps1"`.
   Read `<DATA>\config.json` for `timezone`, scope and source selections.
   If the folder or file is absent, continue without config using the runtime's
   local timezone. Report a resolver or config read error; never ask for a
   path or try another location.
3. Identity: the user-selected authenticated WorkIQ connection, with
   `connection_trust: "user_managed"` and its exact signed-in account identifier
   from supported metadata, or `null` if unavailable. The user maintains the
   correct tenant; missing tenant metadata does not block the agenda.
   Authentication failures and access denials remain coverage gaps. When a
   config exists, use `microsoft_tenant_id` only to filter explicit source
   tenant mismatches, not as authentication proof. Do not print the config.

## Sources

Use [briefing-source-research](../briefing-source-research/SKILL.md) with
the resolved inputs, these categories and limits. Do not call source tools in another way.
Use this plugin's skill content from context. For standalone use, the harness
`skill` tool supplies needed skills not yet in context; do not read their files.
Stop if a needed skill is missing or its source is unclear.

| Category | Request | Shown as |
|---|---|---|
| `calendar` | Today, or Monday to Friday of the requested week. | Schedule table |
| `tasks` | Pass `config.todo` or the request's explicit task selection to [task research](../briefing-source-research/references/tasks.md). Desktop first, then Browser or Playwright, never WorkIQ To Do. Missing selections are coverage gaps. | Open tasks only: overdue, due, starred |
| `mail` | Inbox and priority folders, unread, last 24 hours, preview-only (`limits.max_bodies` = 0). | Needs response |
| `instant_messaging` | Optional: direct chat requests to the user in the last 24 hours. | Needs response |

A category that is `missing`, `denied` or `incomplete` is rendered as a short
note ("Tasks unavailable: To Do needs user sign-in"), never as "no items". The
agenda follows the shared To Do UI contract: try browser sign-in with the exact
WorkIQ account and request user help if it cannot complete. This allows no task
write, WorkIQ connection change or automatic consent.

Mail needs response when it is unread and flagged, high importance, or its
subject or preview contains action language or a deadline keyword. Do not
quote preview text of labelled or unknown-sensitivity mail; show sender,
subject and time only.

## Chat output

Before formatting, read only the [daily](references/agenda-templates.md#daily)
or [weekly](references/agenda-templates.md#weekly) template for the requested
scope. Reload it if missing on resume. Use plain Markdown, omit empty sections
and retain coverage notes.

- **Time format:** 24-hour in the event's own timezone; append the offset, for
  example `(UTC+1)`, when it differs from the user's timezone.
- **Focus window:** any gap of at least 60 minutes between meetings within
  09:00–17:00, shown as a row in the schedule table.
- **Due and overdue:** use only verified dates. Put overdue tasks at the top
  for the daily agenda and in their own section for weekly.
- **Conflicts:** prefix both overlapping events with ⚠️ and call out the
  overlap below the table.
- **Unanswered invitations:** "Not responded" in the Status column, following
  the provider's response semantics; mention them in the summary when there
  are two or more.
- **Empty scope:** when there are no events and no tasks, say so plainly. Do
  not invent items.

## Boundaries

- Read-only. It never creates, edits, completes or deletes tasks, even when
  asked; explain that the Daily Briefing run files tasks.
- It never sends mail, answers or changes meetings, posts to Teams, uploads or
  shares files.
- It never writes Daily Briefing state, locks or run files, so it can run while
  a briefing is active.
- Audio: the `daily-briefing-podcast` skill can render this agenda when the
  user asks, under the same source rule.
