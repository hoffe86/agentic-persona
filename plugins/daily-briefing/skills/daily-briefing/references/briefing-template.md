# Briefing template

Phase 4 renders the daily briefing with this template.

## Rules

1. Write in English, in ASD-STE100 style: short sentences, active voice, common words. Keep quotes in their original language.
2. Omit a section when it is empty. Always keep "TL;DR" and "Run health".
3. Use tables only where the template shows them. Max 8 rows in a table. Below a longer table, write "+ <n> more".
4. Links: `[Open](url)`. Write `—` when there is no link. Never invent links.
5. Use local times in `config.timezone`.
6. Show "Week ahead" on Mondays only.
7. For a labelled source, show no quote. Write "(labelled — open the link)".

## Template

````markdown
---
date: {YYYY-MM-DD}
run: {run_id}
mode: {persist|dry_run}
status: {ok|partial|failed}
---

# Daily Briefing — {Weekday}, {DD Mon YYYY}

## TL;DR
- {most important thing today}
- {second}
- {third}

## Today
{n} meetings · focus {HH:mm–HH:mm} · {out-of-office or travel note}

| Time | Meeting | Organizer | Preparation |
|---|---|---|---|
| {HH:mm–HH:mm} | {subject} | {name} | {preparation or —} |

## Week ahead
- {busiest days, deadlines this week, key meetings}

## Your commitments
**New tasks ({n})**

| Task | Your words | For | Due | Source |
|---|---|---|---|---|
| {title} | "{quote}" | {person} | {YYYY-MM-DD or —} | [Open]({link}) |

**Due soon or overdue ({n})**

| Task | Due | Status |
|---|---|---|
| {title} | {YYYY-MM-DD} | {overdue / today / in n days} |

Fulfilled: {titles} · Tracked elsewhere: {title (system)}

## Deadlines & registrations

| Action | Deadline | From | Links | Status |
|---|---|---|---|---|
| {Register for <event>} | {YYYY-MM-DD} | {sender} | [Mail]({link}) · [Register]({action link}) | {✅ task created / ✔ done / ⏭ tracked} |

## Waiting for you
- {personal action, approval, review request or flagged mail} — [Open]({link})

## Needs response (no commitment yet)

| From | Ask | Received | Link |
|---|---|---|---|
| {name} | {short ask} | {YYYY-MM-DD} | [Open]({link}) |

## Org radar
- **{organisation from `config.org_radar.organisations` | Global | Team | Manager | Events}:** {news in one line} — [Open]({link})

## Decisions for you
Tick one box for each decision and save this file. The next run applies your answer.

**{D20261118-01}** — {question}
> "{quote}" — {where}, {YYYY-MM-DD} · [Open]({link})

- [ ] {Create task "<title>"} <!-- d:{D20261118-01}:create -->
- [ ] Ignore <!-- d:{D20261118-01}:ignore -->

## Run health
- Window: {since} → {until} · mode {mode} · status {status}
- Mail: {n} folders ({p} priority) · {m} mails · {b} bodies read · gaps: {list or none}
- Teams: {c} chats · {ch} channel posts · mention sweep {ok | gap}
- Meetings: {t} transcripts · Documents: {ok | best effort | gap}
- Tasks: {created} created · {existing} existing · {done} marked done · {failed} failed
- Scope: {s} customer-tenant notifications skipped
- Podcast: {ready | disabled | dry_run | blocked | failed | skipped} — {non-sensitive reason, if any}

## Podcast
{Only when enabled: links to this run's German transcript and verified MP3.
If audio is not ready, show its status and the missing prerequisite or error.
Do not link an older MP3. The written briefing remains the place to answer decisions.}
````

## Failure version

````markdown
# Daily Briefing — {Weekday}, {DD Mon YYYY} — FAILED

- Failed in: phase {n}
- Error: {short error}
- Tasks written: {n or none}
- Next run: it scans again from the last successful cursor of each source. No data is lost.
````
