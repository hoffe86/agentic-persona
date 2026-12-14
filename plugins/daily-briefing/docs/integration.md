# Daily Briefing integration

How the plugin fits into a host, what installing it does and which behaviour is
verified only offline. Settings are in the
[configuration reference](configuration.md); host-specific setup is in the
[host contract](hosts/README.md).

## Package and discovery

The plugin is a self-contained package under `plugins/daily-briefing`. Its
manifest (`.github/plugin/plugin.json`) declares three relative locations:

| Manifest entry | Contents |
|---|---|
| `agents/` | The `daily-briefing` agent. |
| `skills/` | `briefing-source-research`, `daily-briefing`, `daily-agenda`, `daily-briefing-podcast`. |
| `extensions/` | The optional `daily-briefing-config` canvas extension. |

References resolve from the loaded skill's harness-provided base directory.
Nothing points into a user profile, a
source checkout or the `agentic-persona` plugin of this repository, and that
plugin does not reference this package.

The agent's native `skills` field preloads the four packaged skills into
context. Routing and hand-offs use that content without reading the skill
files. `copilot skill list --json` reports their plain names. A missing listed
skill stops that path; no other skill can substitute for it. To Do UI tools
are providers outside this list: supported computer-use tools for the installed
desktop app first, then the Browser plugin or Playwright MCP tools. Load the
selected provider's tool guide.
The allowlist is an instruction boundary, not a host-enforced restriction.
Native `skills` preloads content; it does not restrict skill access.

The agent has no frontmatter `tools` filter. It needs skill loading and tool
discovery, local file read/create/edit and PowerShell/Python execution.
To Do uses computer-use, Browser or Playwright UI tools. Source reads use connected WorkIQ
or Agent 365 tools; optional delivery adds Teams chat and file metadata
reads and chat send. Exact M365 and Teams tool names vary by host, so a complete
portable filter cannot be set. Standalone skill use can also need the harness
`skill` tool. Host permissions and each skill's limits still
apply.

Installing the plugin activates nothing: there is no schedule, automation,
connector registration, Teams relay or private configuration in the package.
The Copilot host operator supplies DATA, sets tool permissions and, if wanted,
a schedule.

```mermaid
flowchart LR
    H[Copilot desktop / GitHub Copilot] -->|loads| PR[Installed plugin]
    H -->|binds| D[(DATA<br/>private, outside repos)]
    PR --> AG[Agent + skills<br/>harness base directory]
    PR -.optional.-> CV[config canvas]
    AG --> D
    CV -->|explicit save| D
```

## Local hosts

| Host | Entry | Notes |
|---|---|---|
| Copilot desktop, GitHub Copilot (CLI/IDE) | [`run-local.md`](../skills/daily-briefing/references/run-local.md) | One local runner for the four phases; setup and host differences are in [local hosts](hosts/local.md). |

## Editing configuration

The private `<DATA>/config.json` can be maintained in two equivalent ways.
Neither runs a briefing, agenda, podcast, To Do or Teams operation.

### JSON fallback

Copy [`config.example.json`](../configuration/config.example.json), edit it
and check it with the offline validator
(`python "<Briefing skill base>\..\..\configuration\validate_config.py" "<DATA>\config.json"`).
The validator reports JSON pointers and rule names only, never values. This path
works on every host and is the reference behaviour.

### Config canvas

`extensions/daily-briefing-config` contributes the `daily-briefing-config`
canvas for hosts that render extension canvases. Open it with
`{ "configPath": "<absolute DATA path>/config.json" }`, or omit the input.
An unbound canvas asks for the absolute path in the host's native input dialog;
it never searches for DATA or chooses a default file. Cancelling opens no file.
Reopening the same panel without input reuses its bound file. Hosts without
native input dialogs require an explicit `configPath`.

- **Fields:** every supported setting from the schema, shown as set, default
  or absent, so that leaving a value out (inheriting the default) differs from
  writing the default explicitly. Properties unknown to the schema are listed
  and preserved on save.
  `todo.evidence_list_aliases` is an optional JSON-object field mapping evidence
  names to string arrays. Invalid JSON stays unsaved; invalid map entries block
  saving. The editor does not infer aliases from observed lists.
- **Explicit save:** edits stay in an in-memory draft. Saving requires a fresh
  diff preview of exactly the text to be written and a draft without
  validation errors.
- **Safe write:** an existing file is first copied to a timestamped
  `config.json.bak-*` beside it; the new text is written to a temporary file
  and atomically renamed. A file changed on disk since loading is not
  overwritten.
- **Path binding:** only an absolute local file named `config.json` in an
  existing directory outside the plugin; no UNC paths, symbolic links or other
  files.
- **Isolation:** a loopback-only HTTP server per canvas instance, a random
  bearer token in the URL fragment, Host and Origin checks, JSON-only mutations,
  bounded request size and timeouts, and a strict content security policy.
- **No leakage:** agent-facing actions (`status`, `validate`) return counts and
  JSON pointers, never config values. Drafts are not written to session state
  or logs. The config contains no secrets; Speech settings are resource
  identifiers only.

The core workflow does not depend on the canvas. Where no renderer exists, use
the JSON fallback.

## Podcast SSML

The model available in the running host writes the podcast SSML, following
the podcast skill's [SSML generation reference](../skills/daily-briefing-podcast/references/ssml-generation.md). No extra
model API, key or inference resource is involved. Deterministic code acts only
as a guardrail: well-formed XML, allowed elements and attributes for the
configured voice, unchanged transcript words, no raw source markup or links and
no protected content. A rejected document gets one retry with the error codes;
a second rejection stops the podcast step without a plain-text fallback. The
written briefing and tasks are unaffected.

## Teams delivery

On Copilot hosts an opt-in step posts one short sanitized summary with verified
web links to the report and podcast into the user's own Teams self-chat (see
the [delivery contract](../skills/daily-briefing/references/teams-delivery.md)).
It requires a supported Teams chat tool on the same exact signed-in WorkIQ
account and a self-chat URL matching the configured source tenant filter,
not proof of the connection's tenant. It never sends in `dry_run`, records the
send intent and returned evidence, and holds an uncertain send for reconciliation.
The plugin is the only supported delivery owner. Do not configure a separate
host relay.

## Verification status

Offline tests cover manifest and discovery layout, links, JSON, configuration
validation, the canvas server and file handling, the SSML guardrail with
fixture documents, the podcast wrapper with a mocked Azure CLI and HTTP, the
To Do UI evidence validator and the delivery record helper.

Not verified by this package:

- Discovery of the `extensions/` entry and rendering of the canvas from an
  installed plugin on each host.
- Availability, schema and account binding of Teams self-chat tools.
- Quality of live model-written SSML and Azure Speech pronunciation.
- Host scheduling, Microsoft 365 and Azure sign-in, RBAC, desktop app access,
  exact account chooser behaviour and browser selectors.

Confirm these per host with a user-authorized dry run before relying on them.
