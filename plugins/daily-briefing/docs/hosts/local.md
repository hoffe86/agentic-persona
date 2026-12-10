# Local Copilot hosts

This page covers the two local hosts. Both run the same
[local runner](../../skills/daily-briefing/references/run-local.md), which holds
the runtime rules. There is no Scout template import or copied phase logic.

| Host | Meaning |
|---|---|
| Copilot desktop | The Copilot desktop app, not Microsoft 365 Copilot or the consumer Microsoft Copilot service. |
| GitHub Copilot | A local GitHub Copilot CLI or IDE agent session with file, shell and connected Microsoft 365 tools. Not a GitHub-hosted coding agent or a GitHub Actions workflow. |

## Setup

Open a local session with access to the private DATA folder outside any
repository. Use this instruction for a manual run or a recurring automation
that the user configures:

```text
Use the daily-briefing:daily-briefing agent to run the Daily Briefing.
DATA = <private local data directory>
HOST_TEAMS_RELAY = off
```

Replace the placeholders before use. Follow the [common host contract](README.md)
for user-managed WorkIQ connection trust, permissions, credentials and an authorized dry run.
The agent's native `skills` field preloads its skills into context. The Briefing
skill uses the supplied base directory to resolve its runner and resources. The
caller does not supply PLUGIN_ROOT. DATA and HOST_TEAMS_RELAY are not JSON options.

## Per-host differences

| Topic | Copilot desktop | GitHub Copilot |
|---|---|---|
| Scheduling | The app's own scheduling UI, if the user configures it. | The installed host's supported scheduler or an approved OS scheduler that launches the local CLI. No portable CLI scheduling flag or IDE scheduler is assumed. |
| Azure CLI for audio | The app's runner account needs `az` and its prepared sign-in. | The actual CLI, IDE or scheduler OS account needs `az` and its sign-in. |
| Separate sign-ins | The app and Microsoft 365 connector sign-ins do not authenticate `az` or the browser. | Copilot, GitHub and Microsoft 365 sign-ins do not authenticate `az` or the browser. |
| Results | Returned in the app session. | Returned in the local session and private files. Nothing goes to GitHub. |

Both hosts use `HOST_TEAMS_RELAY = off`. The opt-in
[self-chat delivery](../../skills/daily-briefing/references/teams-delivery.md)
is the only Teams post, and only when its tools and account checks pass.
To Do uses the [browser adapter](../../skills/daily-briefing/references/todo-browser.md)
with the [browser setup](README.md#to-do-browser-setup); app, Microsoft 365,
plugin and Playwright sessions are never assumed to be shared.

The runner is a local prompt, not a verified native import schema. Scheduling,
connected tools and Teams self-chat tools must be checked on the installed host.
