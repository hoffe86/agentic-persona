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
The Copilot host operator sets tool permissions and, if wanted, a schedule.
The canvas and skills resolve the same private DATA folder.

```mermaid
flowchart LR
    H[Copilot desktop / GitHub Copilot] -->|loads| PR[Installed plugin]
    PR --> AG[Agent + skills<br/>harness base directory]
    PR -.optional.-> CV[config canvas]
    AG -->|resolves| D[(DATA<br/>private, outside repos)]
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
canvas for hosts that render extension canvases. Open it without input. It
edits `config.json` only in the [standard DATA folder](configuration.md#file-location-and-startup-settings).
Without `config.json` the canvas opens a new
configuration; only an approved Save creates the DATA folder and the file.
Reopening the same panel reuses its bound file.

**Callers upgrading to 0.5.0:** remove `configPath` and open with `{}` or
no input. Files outside the standard folder are not loaded or moved.

In this repository, `.github/extensions/daily-briefing-config` loads the same
extension directly from the worktree as a repository canvas. Reload extensions
after source edits; the installed plugin copy remains separate and unchanged.

The UI ships as local bundled assets, including third-party license notices.
Installed canvases do not download scripts, contact a CDN or run npm at startup.
To rebuild after editing its React sources, run these commands from the repository
root, then reload extensions when no unsaved canvas input needs to be kept:

```powershell
npm --prefix plugins\daily-briefing\extensions\daily-briefing-config ci
npm --prefix plugins\daily-briefing\extensions\daily-briefing-config run build
```

- **Navigation:** the Fluent UI React toolbar provides field search, Fields,
  JSON and Changes views, Commands, More options and panel-lifetime toolbar pins.
  It follows the Solution Profile canvas layout: search, labelled icon actions
  for Views, Commands and More options, then the always-visible Save action.
  Options open in an anchored popover, not an extra toolbar row. Views indicate
  the active view; Escape dismisses popovers and restores the trigger's focus.
  Section tabs fit the available width with separate count and error
  badges. Tabs support arrow keys, Home/End and an anchored **More** menu with
  hidden-section counts and validation markers.
  Tab panels have a section heading and bordered subsection cards with a
  full-width title band, divider and separately padded content. Fields sharing
  a parent form one card; each tab's direct settings appear under **General**.
  The **Overview** tab includes a separate **Scan** subsection for scan settings.
  The **Sources** tab groups the **To Do**, **Mail** and **Teams** source
  settings in separate subsections. Teams delivery stays under **Delivery**.
  Field search keeps only matching subsections visible.
  Field headers place help beside the label and a compact state badge at the
  opposite edge. Tooltips explain set, unset, read-only and unapplied states.
  Controls, dialogs, tags and spacing use the same visual hierarchy as the
  Solution Profile canvas, while Fluent owns their interaction behavior.
  Navigation never saves or starts metadata lookups. Fluent components own
  dialogs, menus, tooltips, disclosures and keyboard focus; the native HTML
  dialog API is not required.
- **Code rendering:** locally bundled Monaco enhances JSON-object inputs and
  the read-only complete JSON draft. Inline diff editors compare the full disk
  snapshot with the exact draft in Changes and Save. JSON-object edits still
  use the allowlisted field-edit boundary; the full JSON view cannot mutate the
  configuration. Unapplied field text remains separate from the shared draft.
  Monaco follows the same host semantic theme resources as the controls.
  Editor models and listeners are disposed when their view closes. Plain-text
  controls remain available if loading fails, with an explicit error. Editor
  code, JSON validation workers, fonts and styles come only from the same
  loopback origin; built-in image glyphs can also use data URLs. External JSON
  schema fetching is disabled.
- **DATA location:** the header shows the folder as a read-only path.
- **Create with defaults** in **More options** or **Commands** applies the
  [starter settings](configuration.md#editing-and-validation) to the draft.
  If `config.json` exists or the draft contains settings, the canvas asks
  first. Cancel, Close or Escape keeps the draft unchanged. If another view
  edits the draft, the canvas rejects the old confirmation.
- **OneDrive folder section:** a dedicated subsection in **Overview** holds the
  editable local output folder, read-only web URL and folder IDs,
  **Remove OneDrive link** and **Choose online folder…**. Output is independent of private DATA. An unset
  output folder keeps `DATA/Briefings` and the legacy DATA web mapping.
  Changing the output root clears the old web binding in the draft; the matching
  online output root needs a new pairing. Save creates no output directories;
  it writes only a missing DATA folder, the approved configuration and its backup.
  Opening the connection dialog loads available connections asynchronously.
  Its top-right refresh button reloads the list. Choosing a connection opens a
  separate folder-tree dialog with folder icons and its own refresh button.
  Tree refresh clears the selection without changing the draft. **Save**
  confirms the selected folder's correspondence with the displayed local folder,
  updates only the draft and closes the dialog; there is no confirmation checkbox.
  Cancel, Close and Escape discard online selection and invalidate pending results
  without changing DATA or the saved file.
  Failed cancellation stays visible in the dialog; late results are discarded.
  There is no separate OneDrive tab. Its command opens the Overview subsection.
- **Fields:** every supported setting from the schema, shown as set, default
  or absent, so that leaving a value out (inheriting the default) differs from
  writing the default explicitly. Properties unknown to the schema are listed
  and preserved on save. Field headings use readable labels, with full setting
  paths in smaller muted monospace text beneath them. A help icon beside each field name shows its description
  on hover, focus or click; Escape dismisses it. Descriptions remain searchable.
  Writable fields are editable without enabling checkboxes. Editing sets a value;
  clearing an optional input removes the setting so its default applies. Blank
  optional text, empty lists and empty JSON objects count as unset. Boolean
  selectors distinguish **Not set**, **true** and **false**; required fields have
  no unset choice. Explicit `false` and `0` remain values. Required empty inputs
  follow schema validation, and required empty lists remain explicit `[]`.
  `todo.evidence_list_aliases` is an optional JSON-object field mapping evidence
  names to string arrays. Invalid JSON stays unsaved; invalid map entries block
  saving. The editor does not infer aliases from observed lists. Arrays use
  Apply/Cancel list dialogs and permit repeated values. Mail lists, including
  deadline keywords, appear as tags with an inline **+** button. In list dialogs,
  **Enter** adds the typed item; selecting an item removes it from the dialog.
  **Apply to draft**, or **Save** in a resource picker, changes only the configuration draft. Unapplied field text
  survives navigation and recovery; it blocks Save until applied or explicitly
  discarded. Stale list intent cannot apply to a changed draft.
- **Shared resource picker:** content-independent connection, dialog, tree and
  list controls serve OneDrive folders, mail folders/rules, To Do lists and
  Teams delivery chats/channels. Opening the connection dialog loads metadata
  asynchronously; selecting a connection opens the item dialog. Each dialog
  has its own refresh button. Resource adapters own read operations, selection
  rules and projection; UI controls cannot choose API paths or write remotely.
  Trees load children on first expand and cache them for the dialog; pages
  require explicit Load more. Rules offer enabled names only. Existing entries
  stay independent of metadata. Mail and To Do picks retain exact configured
  names; Teams picks retain explicit destination identities. See
  [mailbox selection](configuration.md#choose-mailbox-folders-and-rules-in-canvas).
- **Theme:** the host mirrors its active theme's documented semantic colours,
  typography resources and Rampa stylesheet into the isolated canvas. An adapter
  maps semantic resources to Fluent tokens and follows theme changes without
  reloading the configuration. Missing resources use Fluent's light/dark defaults.
  The canvas does not depend on app-internal classes or raw palette values.
- **Explicit save:** edits stay in an in-memory draft. Saving requires a fresh
  diff preview of exactly the text to be written and a draft without
  validation errors. **Save configuration…** fetches that fresh preview and
  shows checks and an explicit approval box. Cancel/Escape closes the dialog
  without discarding the draft. Any edit, metadata action or error revokes
  approval. Failed writes refresh revisions without an automatic retry.
- **Safe write:** the canvas writes, syncs and closes a private temporary file in
  DATA. First Save uses a hard link so a competing Save cannot overwrite
  the new file. If the volume cannot create hard links, the draft stays open;
  use the [JSON fallback](#json-fallback). For an existing file, the canvas
  checks for changes, backs it up as `config.json.bak-*` and atomically
  replaces it. A conflict requires a reload before saving.
- **Path binding:** only `config.json` in DATA, an absolute local folder
  outside the plugin and Git checkouts; no UNC paths, traversal, symbolic
  links or junctions. A `.git` file or directory in DATA or any parent
  disqualifies that location. Status, Reload and Save recheck the bound
  location. If it becomes invalid, the canvas keeps the draft without rebinding.
  A missing DATA folder is created only by an approved Save.
- **Online pairing:** an explicit connection and online-folder selection,
  followed by the folder dialog's **Save**, resolves the folder's
  canonical URL and stable IDs into the draft. URL/ID fields cannot be edited
  through the generic editor. An explicitly approved Save is still required.
  Connection and tree refreshes read metadata only. Removal through
  **Remove OneDrive link** changes only the draft.
  See [the pairing steps](configuration.md#pair-an-online-folder-in-canvas).
- **Isolation:** a loopback-only HTTP server per canvas instance, a random
  bearer token in the URL fragment, Host and Origin checks, JSON-only mutations,
  bounded request size and timeouts, and a strict content security policy.
- **No leakage:** agent-facing actions (`status`, `validate`) return counts and
  JSON pointers, never config values. Drafts are not written to session state
  or logs. The config contains no secrets; Speech settings are resource
  identifiers only.

The core workflow does not depend on the canvas. Where no renderer exists, use
the JSON fallback.

### Metadata boundary and host support

The owning Canvas callback's `ctx.session.rpc.mcp` is the only external lookup
boundary. Its experimental `listConfigured`, `listTools({serverName})` and
`callTool({serverName, toolName, arguments})` methods preserve the SDK's server
admission and permission policy. The extension never calls materializing
`mcp.list`, starts or enables servers, signs in, sends model messages or uses
an agent callback. It adds no Graph client, token handling, OS sync database
inspection or native library.

Effect-free configuration discovery lists already-connected Microsoft 365 /
WorkIQ candidates. The user must choose one; only that server's connected
tool schemas and fixed metadata operations are used. OneDrive pairing uses
`search_paths` and `fetch`; mailbox selection feature-detects `fetch` directly.
The rule endpoint can work even when path discovery omits it, so discovery
is not a rule capability gate. Unsupported fetch schemas fail closed.
The browser sends opaque backend connection/folder handles and binding,
selection and draft revisions, never server/tool names, arbitrary resource
paths, tool arguments or continuation URLs. Local DATA paths stay local.
For OneDrive, the backend requests only drive identity and folder
`id,name,folder,parentReference,webUrl`, with `$top=50` for children.
There is no recursive scan, automatic page draining or cloud write.

The [Work IQ MCP reference](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/mcp/tool-reference)
defines fetch results as `results[].data` with `statusCode`, and blocks
`$skip`/`$skiptoken`. OneDrive pairing therefore gives an explicit incomplete-list
notice, not a continuation request. Unknown envelopes and mismatched or
non-folder selections fail closed. Selected metadata is fetched again before
acceptance; the [Graph driveItem contract](https://learn.microsoft.com/en-us/graph/api/resources/driveitem)
defines the canonical `webUrl` and folder facet.

The internal resource catalog uses only fixed read paths:

- `/me/mailFolders` and `/me/mailFolders/{id}/childFolders` with
  `id,displayName,parentFolderId,childFolderCount`.
- `/me/mailFolders/inbox/messageRules` with `id,displayName,isEnabled`.
- `/me/todo/lists` with `id,displayName`.
- `/me/chats` with a bounded page size and expanded members for untitled labels.
- `/me/joinedTeams`, then `/teams/{id}/channels` with
  `id,displayName,membershipType`.

The validated root collection anchors ancestry; child collections validate
their requested parent. No mailbox-root lookup or hidden ancestor crawl is
needed. Rule conditions, actions, targets and messages are never fetched.
The Graph [folder list](https://learn.microsoft.com/en-us/graph/api/user-list-mailfolders)
and [rule list](https://learn.microsoft.com/en-us/graph/api/mailfolder-list-messagerules)
contracts describe those collections. Permission and continuation support
still depend on the selected connection.

Mailbox continuations may be relative. The backend validates their exact
collection and fixed projection, accepts only bounded `$skip` or `$skiptoken`,
then rebuilds the fixed request. Foreign paths, unknown parameters and repeated
cursors reject the entire batch. The browser receives only opaque continuation
handles. No arbitrary URL can become an SDK call. Limits are enforced on actual
response size and item count, not the requested `$top=50`.

Catalog state is ephemeral and separate from OneDrive selection state and the
shared config draft. Metadata reads never advance config or selection revisions.
The same store-wide lease covers both metadata boundaries and all panels, even
after a logical cancel/timeout while the SDK settles. Apply validates the
original revision tuple and catalog handles at the serialized leaf-edit
boundary, and consumes valid intent atomically with that draft edit. Stale
requests cannot be replayed or auto-rebased. Close discards the catalog; it is
not exposed through agent-facing actions, persisted or logged.

Both Windows and macOS use Node's host-native filesystem/path APIs and the
same owning-session SDK boundary. Each host needs the experimental API and an
existing authenticated connection. Offline path-dialect and mocked SDK tests
are portable evidence, not proof of live macOS execution, tenant permissions,
folder correspondence or sync. No actual user DATA or live OneDrive reads are
part of author verification.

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
web links to the report and podcast into the user's own Teams self-chat by
default, or an explicitly configured chat or channel (see
the [delivery contract](../skills/daily-briefing/references/teams-delivery.md)).
It requires supported destination read/send operations on the same exact
signed-in WorkIQ account. Fresh metadata must prove exact destination IDs,
the configured source tenant and current access; a saved label or picker
result cannot authorize a send. This is not proof of the connection's tenant.
It never sends in `dry_run`, records the
send intent and returned evidence, and holds an uncertain send for reconciliation.
The plugin is the only supported delivery owner. Do not configure a separate
host relay.

## Verification status

Offline tests cover manifest and discovery layout, links, JSON, configuration
validation, the canvas server and file handling, the SSML guardrail with
fixture documents, the podcast wrapper with a mocked Azure CLI and HTTP, the
To Do UI evidence validator and the delivery record helper.
Canvas metadata tests use only synthetic SDK responses. They also start and
close the real loopback server and check authenticated `GET /api/state`
readiness. No new standalone HTTP app is deployed.

Not verified by this package:

- Discovery of the `extensions/` entry and rendering of the canvas from an
  installed plugin on each host.
- Availability, schema and account binding of Teams destination tools.
- Quality of live model-written SSML and Azure Speech pronunciation.
- Host scheduling, Microsoft 365 and Azure sign-in, RBAC, desktop app access,
  exact account chooser behaviour and browser selectors.

Confirm these per host with a user-authorized dry run before relying on them.
