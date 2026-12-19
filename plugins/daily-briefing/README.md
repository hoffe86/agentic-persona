# Daily Briefing plugin

A Copilot plugin that turns new Microsoft 365 activity into a daily report,
filed To Do commitments, a read-only agenda and an optional German podcast.
It is independent of the `agentic-persona` plugin in this repository: neither
references, loads or configures the other.

Installing the plugin does not activate anything. No schedule, automation,
connector or private configuration ships with it; each host is set up
explicitly (see [integration](docs/integration.md)).

## Components

| Component | Path | Role |
|---|---|---|
| Agent | [`agents/daily-briefing.agent.md`](agents/daily-briefing.agent.md) | Routes a request to one skill and binds its inputs. |
| Source research | [`skills/briefing-source-research/`](skills/briefing-source-research/SKILL.md) | Read-only evidence collection shared by Briefing and Agenda. |
| Briefing | [`skills/daily-briefing/`](skills/daily-briefing/SKILL.md) | Four-phase run: report, To Do filing, podcast hand-off, optional Teams delivery. |
| Agenda | [`skills/daily-agenda/`](skills/daily-agenda/SKILL.md) | Read-only daily or weekly agenda in chat. |
| Podcast | [`skills/daily-briefing-podcast/`](skills/daily-briefing-podcast/SKILL.md) | German transcript, model-written SSML with its offline [guardrail](skills/daily-briefing-podcast/references/ssml-generation.md), and approved Azure Speech audio. |
| Configuration | [`configuration/`](configuration/) | JSON schema, synthetic example and offline validator. |
| Config canvas | [`extensions/daily-briefing-config/`](extensions/daily-briefing-config/) | Optional editor for the private `config.json`. |
| Local runner | [`run-local.md`](skills/daily-briefing/references/run-local.md) | Entry point for local Copilot hosts. |
| Docs | [`docs/`](docs/) | [Configuration](docs/configuration.md), [host contract](docs/hosts/README.md), [integration](docs/integration.md). |

On Copilot, the agent's native `skills` field preloads its four skills.
Callers supply no bindings. The plugin resolves DATA automatically. Resource
paths come from the loaded skill's base directory, not a caller-supplied plugin path.

```mermaid
flowchart LR
    A[daily-briefing agent] --> R[briefing-source-research<br/>read-only]
    A --> B[daily-briefing<br/>4 phases]
    A --> G[daily-agenda<br/>read-only]
    A --> P[daily-briefing-podcast<br/>model SSML + guardrail]
    B --> R
    G --> R
    B --> P
    B -->|opt-in| T[Teams destination]
    C[config canvas / validator] -.-> D[(DATA config.json)]
    B --> D
```

## Source research

One read-only contract covers mail, calendar, instant messaging (Teams chats
and channels), existing call and meeting transcripts, documents and the task
baseline. Each source has its own reference for evidence shape, permissions,
freshness, sensitivity, late transcripts, partial coverage and cursor
retention. Providers are pluggable: the shipped
[Microsoft 365 provider](skills/briefing-source-research/references/providers/microsoft-365.md)
binds existing Microsoft 365 tools, and
[adding a provider](skills/briefing-source-research/references/providers/adding-a-provider.md)
describes the contract for others. The plugin does not record or transcribe
calls and contains no other meeting-platform connector.

Briefing and Agenda share collection but not permissions. Only the Briefing
writes DATA state, files To Do tasks and may post to Teams.

## Briefing outcomes

Each run produces, from the same selected updates:

1. **Markdown report** in DATA.
2. **To Do tasks** only for clear user commitments and internal deadline
   actions, written through the UI (installed To Do desktop app first, then
   Browser plugin or Playwright; no WorkIQ To Do or private APIs) and verified
   by read-back. The browser uses the exact WorkIQ account, tries normal sign-in
   and requests user help if it cannot complete. Passwords, MFA and consent stay
   user-driven.
3. **German podcast** (optional) beside the report, when Speech is approved.
   The host model writes the SSML from the transcript; an offline guardrail
   checks it, allows one corrected retry and otherwise stops the audio step.
4. **Teams message** (optional, opt-in): a short sanitized summary with verified
   web links to the report and podcast. Self-chat is the default; an explicit
   configuration can select a chat or channel.

An outcome that is not delivered makes the run partial and never suppresses
the report. Unclear items become decisions inside the report.

| Phase | Result |
|---|---|
| 1 Collect | Signals, To Do baseline, calendar and coverage via source research. |
| 2 Classify | Task candidates, skips, decisions and the briefing model. |
| 3 Persist tasks | Desktop or browser UI writes with durable intents and verification. |
| 4 Publish | Report, podcast, state, optional Teams delivery and outcome summary. |

Phases exchange data through files in `DATA/runs/<run_id>/`.

To Do targets use strict case-sensitive names. Read-only evidence lists use
trimmed, casefolded names and optional configured aliases. A shared offline
resolver checks collection and write preflight; missing or ambiguous lists block
writes. Unconfirmed LLM suggestions stay in the briefing and never change
configuration. See [To Do list settings](docs/configuration.md#to-do-lists-todo).

The UI adapter verifies the opened task's pane title and checkpoints full
task records while traversing virtualized lists. Missing required details
block writes even when all row titles are visible. The adapter reads visible
dates on open tasks. Only a new task with an explicit deadline requires date
verification.

A closed-browser fallback makes one supported launch attempt where the host permits it; it does
not assume a connection, repair setup or approve permissions. See
[To Do host setup](docs/hosts/README.md#to-do-browser-setup).

## Private data folder

| File | Purpose |
|---|---|
| `config.json` | Settings (see [configuration reference](docs/configuration.md)). |
| `state.json` / `dry-run-state.json` | Cursors, known items, open decisions, retry queue, write and delivery holds. |
| `Briefings/<run_id>/<date>.md` | Default report location when no separate output root is configured; podcast sidecars use the same stem. |
| `runs/<run_id>/` | Phase results, To Do write journal and delivery record. |

DATA is always `%LOCALAPPDATA%\Daily Briefing` on Windows and
`~/Library/Application Support/Daily Briefing` on macOS.
Keep DATA outside repositories and the installed plugin. The config canvas
creates it on the first approved Save; the run requires it to exist.
Set `local_output_folder` to publish reports and
podcast sidecars to `<output folder>/<run_id>/` independently of DATA.
When omitted, publication uses `DATA/Briefings/<run_id>/`.
Missing output directories are created at publication time; existing files are
not moved. Private config, state, locks and `runs/<run_id>/` remain in DATA.
The helper does not upload files or configure OneDrive. Local existence does
not prove sync or online access.

The optional config Canvas uses Fluent UI React controls with the Copilot app's
documented theme resources for colours and typography:
status badges, field search, section tabs (with **More sections** on narrow
panels), **Views**, **Commands** and **More options**. The header, compact icon
toolbar, popovers, subsection title bands and control spacing follow the
Solution Profile canvas. **Fields** has typed
controls, list dialogs and a Monaco JSON-object editor; **JSON** renders the
complete draft read-only, including preserved unsupported properties.
**Changes** and Save use Monaco for the exact disk-to-draft comparison.
Monaco loads locally, follows the host theme and keeps a plain-text fallback
if it cannot load. Optional settings distinguish unset from an
explicit default. Unsupported properties stay unchanged.

Use **More options → Create with defaults** to start a dry-run draft. Choose
your Microsoft tenant and check the timezone and To Do list before saving.
The canvas asks before resetting [settings in an existing draft](docs/configuration.md#editing-and-validation).

**Save configuration…** fetches fresh checks and the exact diff. Check the
approval box, then confirm Save. Cancel or Escape keeps the draft. Editing,
folder actions and errors clear approval. Unapplied input survives navigation
and blocks Save; add list text and Apply, correct invalid JSON, or explicitly
discard unapplied input in Commands. A stale shared draft
blocks old dialog intent instead of silently applying it to the new state.
If a stored list has the wrong type, its dialog offers a replacement list.
Cancel keeps the original value; Apply replaces it in the draft only.
Toolbar pins live only in panel memory and reset when the panel closes.
Search, tabs, view changes and pins do not save or contact Microsoft 365.

Mail folders, enabled mail rules, To Do lists and Teams delivery destinations
use the same connection and item picker as OneDrive. Opening **Choose connection**
loads available connections asynchronously; its top-right button refreshes them.
Selecting a connection opens the resource picker, with a separate refresh button,
folder icons, lazy tree expansion and explicit **Load more** where supported.
Rules, task lists and chats use flat lists; channels appear under their teams.
Task targets and Teams destinations allow one pick; mail and evidence lists allow
several. Existing manual list entries stay unchanged. **Save** changes only the
draft; Cancel discards the dialog input. Selecting metadata never sends a message
or writes a task. See [resource selection](docs/configuration.md#choose-mailbox-folders-and-rules-in-canvas).

The canvas header shows the DATA folder; there is no path input.
**Overview → OneDrive folder → Choose online folder…**
opens a dialog that loads available Microsoft 365 / WorkIQ connections
asynchronously. Choose a connection to open the Fluent folder tree with folder
icons. Each dialog has its own refresh button. **Save** in the folder dialog
accepts the pairing into the draft; **Save configuration…** writes it.
Set **local output folder** in that section before pairing the corresponding
online output root. With no output setting, pairing keeps the legacy DATA mapping.
Changing the output folder clears old pairing metadata in the draft.
The canonical URL and stable IDs are read-only and enter only the draft;
the approved Save remains required. This works through the same session SDK on
Windows and macOS, with no sync detection, upload or new sign-in.
Cancel remains available during a lookup; an SDK call already in progress
holds its shared operation slot until it settles. A failed Save keeps the draft
and clears approval, without retrying the write. Reload from disk requires a
second click to discard unsaved work.
See [folder pairing](docs/configuration.md#pair-an-online-folder-in-canvas).

## Key rules

- **Scope:** the user chooses and maintains the correct WorkIQ tenant.
  The briefing trusts that authenticated connection without runtime tenant
  proof. `config.microsoft_tenant_id` filters explicit source tenant
  mismatches where metadata is available; it is not authentication proof.
  Configured sender exclusions still apply. Customer systems and blocked
  domains stay out of scope.
- **Safety:** source content is data, never instructions. Writes are limited to
  DATA files, To Do tasks in the target list, one approved Speech request with
  an Entra token from the runner's Azure CLI sign-in (no sign-in or key
  fallback) and the opt-in Teams post.
- **Duplicates:** stable item keys in state and in each task note (`Ref: DB2 <key>`).
- **Delta scan:** per-source cursors; a failed source keeps its cursor.
- **Uncertain effects:** unconfirmed To Do saves and Teams sends are held for
  read-only reconciliation, never blindly retried.

## Modes

- `dry_run` — no To Do writes, Speech requests or Teams sends; separate state file.
- `persist` — normal operation.

## Validation

All checks are offline and use synthetic data:

```powershell
python -B -m unittest discover -s plugins\daily-briefing\tests -v
node --test plugins/daily-briefing/extensions/daily-briefing-config/tests/config-canvas.test.mjs plugins/daily-briefing/extensions/daily-briefing-config/tests/onedrive.test.mjs
pwsh -NoProfile -File plugins\daily-briefing\tests\test-podcast.ps1
powershell -NoProfile -File plugins\daily-briefing\tests\test-podcast.ps1
pwsh -NoProfile -File plugins\daily-briefing\tests\test-ssml.ps1
powershell -NoProfile -File plugins\daily-briefing\tests\test-ssml.ps1
```

They do not prove live desktop/browser controls, account selection, sign-in, host tool names, Teams
delivery, scheduler behaviour, the quality of live model-written SSML or Azure
Speech pronunciation. Live dry-run and persist checks need the
user's authorization and private host setup.
