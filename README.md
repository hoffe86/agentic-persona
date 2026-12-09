# agentic-persona

Optional Copilot CLI plugins by [hoffe86](https://github.com/hoffe86). Each
plugin is a separate package under `plugins/` and installs and loads
independently. Read the plugin README for components, installation, checks and
limits.

The root `.github/plugin/plugin.json` is a compatibility entry for existing
`agentic-persona` installs from the repository root. It loads the same skills
from `plugins/agentic-persona/skills/` and does not load Daily Briefing. It is
an alternate entry point, not a second plugin.

| Plugin | Location | Purpose | README |
|---|---|---|---|
| `agentic-persona` | `plugins/agentic-persona` | Personal working-style, architecture, testing, planning-tool, coding-style and Git workflow skills. Native user instructions are a separate opt-in; installing the plugin does not activate them. | [agentic-persona](plugins/agentic-persona/README.md) |
| `daily-briefing` | `plugins/daily-briefing` | Microsoft 365 Daily Briefing, read-only agenda and optional German podcast. | [Daily Briefing](plugins/daily-briefing/README.md) |

Install the `agentic-persona` plugin from the shared `agentic-universe`
catalog or directly from its repository subdirectory, as its
[installation section](plugins/agentic-persona/README.md#install-from-the-shared-marketplace)
describes. Host setup for the Daily Briefing plugin is in its
[host contract](plugins/daily-briefing/docs/hosts/README.md).

Run the repository and package checks from the repository root:

```sh
python3 -B -m unittest discover -s tests -v
python3 -B -m unittest discover -s plugins/agentic-persona/tests -v
git diff --check
```

The package code and authored guidance use the [MIT license](LICENSE).
