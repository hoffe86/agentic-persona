# Local Copilot hosts

This page covers the two local hosts. Both run the same
[local runner](../../skills/daily-briefing/references/run-local.md), which holds
the runtime rules. There is no copied phase logic.

| Host | Meaning |
|---|---|
| Copilot desktop | The Copilot desktop app, not Microsoft 365 Copilot or the consumer Microsoft Copilot service. |
| GitHub Copilot | A local GitHub Copilot CLI or IDE agent session with file, shell and connected Microsoft 365 tools. Not a GitHub-hosted coding agent or a GitHub Actions workflow. |

## Setup

Open a local session with access to the [standard per-user folder](../configuration.md#file-location-and-startup-settings)
for private DATA outside any repository.
Use this instruction for a manual run or a recurring automation
that the user configures:

```text
Use the daily-briefing:daily-briefing agent to run the Daily Briefing.
```

Follow the [common host contract](README.md)
for user-managed WorkIQ connection trust, permissions, credentials and an authorized dry run.
The agent's native `skills` field preloads its skills into context. The Briefing
skill uses the supplied base directory to resolve its runner and resources. The
caller supplies no bindings; the skill resolves DATA itself.

## Per-host differences

| Topic | Copilot desktop | GitHub Copilot |
|---|---|---|
| Scheduling | The app's own scheduling UI, if the user configures it. | The installed host's supported scheduler or an approved OS scheduler that launches the local CLI. No portable CLI scheduling flag or IDE scheduler is assumed. |
| Azure CLI for audio | The app's runner account needs `az` and its prepared sign-in. | The actual CLI, IDE or scheduler OS account needs `az` and its sign-in. |
| Separate sign-ins | The app and Microsoft 365 connector sign-ins do not authenticate `az` or the browser. | Copilot, GitHub and Microsoft 365 sign-ins do not authenticate `az` or the browser. |
| Results | Returned in the app session. | Returned in the local session and private files. Nothing goes to GitHub. |

The opt-in
[self-chat delivery](../../skills/daily-briefing/references/teams-delivery.md)
is the only Teams post, and only when its tools and account checks pass.
To Do uses the [UI adapter](../../skills/daily-briefing/references/todo-browser.md):
installed desktop app through supported computer-use tools first, then the
Browser plugin or Playwright. Follow the [To Do setup](README.md#to-do-browser-setup).
It selects the exact WorkIQ account, tries browser sign-in when needed, requests
user help if it cannot complete and verifies the account menu;
desktop, Microsoft 365, Browser plugin and Playwright sign-ins are never assumed
to be shared.

The runner is a local prompt, not a verified native import schema. Scheduling,
connected tools and Teams destination read/send tools must be checked on the installed host.
