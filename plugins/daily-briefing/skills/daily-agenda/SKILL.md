---
name: daily-agenda
description: >-
  Builds a read-only daily or weekly agenda from the user's Microsoft 365
  calendar, the To Do baseline read through the desktop or browser UI, and unread mail
  that needs a response, using the shared briefing-source-research skill.
  USE FOR: today's or this week's agenda, schedule, morning overview, "what's
  coming up", plan my day or week. DO NOT USE FOR: filing or changing tasks,
  answering meetings, sending mail, writing briefing state, or the scheduled
  Daily Briefing run (use daily-briefing).
---

# Daily and weekly agenda

Synthesize the user's calendar, open tasks and mail that waits for a reply into
a prioritized agenda in chat. This skill is read-only: it writes no files, no
tasks, no state and no Teams messages.

## When to activate

- "What's on my agenda today / this week?"
- "Morning summary", "weekly overview", "plan my day / week"
- "What do I have coming up?", "Show me today's schedule"

The scheduled four-phase run with tasks, report and podcast is the
`daily-briefing` skill, not this one.

## Inputs

1. Scope: **today** by default (the runtime's current local date); **this work
   week (Mon–Fri)** when the user says "week", "weekly" or names a week. Never
   guess the date.
2. Timezone: the user's private config `timezone` when the user names the
   DATA folder, otherwise the runtime's local timezone.
3. Identity: the user-selected authenticated WorkIQ connection, with
   `connection_trust: "user_managed"` and its exact signed-in account identifier
   from supported metadata, or `null` if unavailable. The user maintains the
   correct tenant; missing tenant metadata does not block the agenda.
   Authentication failures and access denials remain coverage gaps. When the
   user names DATA, use `microsoft_tenant_id` only to filter explicit source
   tenant mismatches, not as authentication proof. Do not print the config.

## Sources

Use [briefing-source-research](../briefing-source-research/SKILL.md) with
these categories and limits. Do not call source tools in another way.
Use this plugin's skill content from context. For standalone use, the harness
`skill` tool supplies needed skills not yet in context; do not read their files.
Stop if a needed skill is missing or its source is unclear.

| Category | Request | Shown as |
|---|---|---|
| `calendar` | Today, or Monday to Friday of the requested week. | Schedule table |
| `tasks` | Read-only To Do baseline: open tasks of the target and evidence lists. Installed desktop app via computer-use first, then Browser plugin or Playwright UI tools; exact WorkIQ account selection and bounded browser sign-in, never WorkIQ To Do. | Overdue, tasks due, starred |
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

## Output — daily

Plain Markdown. Omit any section with zero items.

```
### 📋 Agenda for {Weekday, DD Month YYYY}

### 🔴 Overdue
- **{Task title}** — was due {date}, {importance} importance

### 📆 Schedule
{One line: meeting count and any focus window ≥ 1 h}

| Time | Subject | Location | Organizer | Status |
|---|---|---|---|---|
| 09:00–09:30 | Stand-up | Teams | Alice Smith | Accepted |
| 11:00–13:00 | *(focus window)* | | | |
| 14:00–15:00 | Design review | Room 3.4 | Bob Jones | Not responded |

### ✅ Tasks due today
| Title | List | Importance | Due |
|---|---|---|---|

### 📧 Needs response
- **{Subject}** from {Sender} — {importance}, received {time}

### Summary
{N} meetings · {N} tasks due today · {N} overdue · {N} mails needing response
{Optional one-line nudge, e.g. "Your 11:00–13:00 gap fits the overdue report."}
{Coverage notes for unavailable sources}
```

## Output — weekly

```
### 📋 Week of {DD–DD Month YYYY}

{One line: total meetings, busiest day, biggest focus window.}

### 📆 Schedule
**Monday DD**
| Time | Subject | Location |
|---|---|---|

(repeat for Mon–Fri; omit days without events)

### ✅ Open tasks due this week
| Title | List | Importance | Due |
|---|---|---|---|

### 🔴 Overdue
- **{Title}** — overdue since {date}

### Summary
{N} meetings · {N} tasks due · {N} overdue
{Optional one-line nudge}
{Coverage notes for unavailable sources}
```

## Composition rules

- **Time format:** 24-hour in the event's own timezone; append the offset, for
  example `(UTC+1)`, when it differs from the user's timezone.
- **Focus window:** any gap of at least 60 minutes between meetings within
  09:00–17:00, shown as a row in the schedule table.
- **Overdue:** at the top for the daily agenda; its own section for weekly.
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
