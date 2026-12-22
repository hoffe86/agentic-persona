# Daily Briefing configuration reference

This operational reference describes the private `config.json` used by
[local Copilot](hosts/local.md) hosts. Host setup is in the
[common host contract](hosts/README.md). The machine-readable contract is
[config.schema.json](../configuration/config.schema.json); a synthetic
[example](../configuration/config.example.json) and a stdlib
[validator](../configuration/validate_config.py) ship beside it.

## File location and startup settings

Create `config.json` in **DATA**, the private local data directory outside any
repository and outside the installed plugin. The config canvas and all skills
use only the standard per-user folder:

- Windows: `%LOCALAPPDATA%\Daily Briefing`
- macOS: `~/Library/Application Support/Daily Briefing`

If the platform has no standard location or the base path is unavailable,
resolution stops with an error. The plugin does not search for or move files.
DATA must be an absolute local folder without traversal, symbolic links or junctions.
DATA and its parent folders can be missing, but none can be a file.
Use UTF-8 JSON for `<DATA>\config.json` with
no comments or trailing commas. The shared rules specify Python reads with
`encoding="utf-8-sig"`; the podcast wrapper uses PowerShell `ConvertFrom-Json`.

DATA is not a JSON property and callers do not pass it. The harness supplies
the loaded Briefing skill's base directory as SKILL. RULES is its `references`
folder. Use the same bindings for all four phases. The Briefing runner and
standalone podcast require `config.json`. Create it with the config canvas or
the JSON fallback. Agenda and standalone source research use the same file
when present. If it is missing, they continue without creating it, using
the local timezone and the request's source settings.

Schedule, activation, model, connector registration, tool permissions, read-only
WorkIQ command and Azure CLI sign-in belong to host setup.
They are not `config.json` options. The plugin ships no schedule; align any
host schedule with `timezone`. Changing `timezone` does not reconfigure a
scheduler. Host permissions and schedules must not be copied into this config.

## Editing and validation

Three equivalent ways exist to maintain the file; none runs a briefing:

- **JSON fallback:** copy the example, edit it by hand and run
  `python "<SKILL>\..\..\configuration\validate_config.py" "<DATA>\config.json"`.
  The validator prints JSON-pointer locations and rule names only, never values.
  Exit code 0 means valid (warnings allowed); 2 means invalid or unreadable.
- **Optional config canvas:** where the host renders plugin canvases, the
  `daily-briefing-config` canvas edits the same file; see
  [integration](integration.md#config-canvas).
- **Agent help:** the Daily Briefing agent can explain settings and run the
  validator, but changes the private file only on explicit user request.

**Create with defaults** sets the draft to `dry_run`, applies the recommended
scan, decision and retention values, and turns off mention sweeps, podcasts,
Speech approval and Teams delivery. It fills missing settings with the device
timezone, `Daily Briefing` as the To Do target, empty required lists and `(?!)`
to match no teams by pattern. It keeps your tenant, timezone, lists, exclusions,
folder links and custom fields. These are explicit draft edits, not runtime
fallbacks. Choose or enter your tenant and check that the target list exists.

## Reading the option tables

There are **38 supported leaf settings** below. Parent objects `scan`, `todo`,
`scope`, `mail`, `teams`, `decisions` and `retention` group the required fields;
`org_radar`, `podcast` and `delivery` are optional, and `podcast.speech` is
required only for real synthesis.
Parent objects have no separate settings or defaults.

**Required** means the phase instructions use the setting without defining a
fallback. Supply it explicitly, even when an empty array is the intended value.
The schema and validator reject missing required fields, wrong types,
explicit `null`, unknown enum values, malformed Speech identifiers, invalid
regular expressions and negative counts. The podcast helpers repeat their own
checks at run time. There is no default-merging layer: an omitted optional
setting means its documented default, not a value written into the file.
**Unknown properties** are reported as warnings, preserved by the canvas and
ignored by the workflow; they are never supported extensions.

Types below describe the values the workflow needs. For numeric settings,
integers are required: non-negative, and positive for lookbacks, budgets,
expiry and retention. No maximum or cross-field validation is specified. Values in the example are illustrative recommendations, not
defaults.

## Identity, mode and links

| Setting | Type / allowed values | Required? | Purpose and actual default or missing behavior |
|---|---|---|---|
| `mode` | String: `dry_run` or `persist` | Yes | Selects state and write behavior. No default. Phase 1 copies it to `current-run.json`. The podcast wrapper rejects an invalid or missing mode as a failed podcast outcome. |
| `microsoft_tenant_id` | String identifying the user's Microsoft tenant, normally a GUID | Yes | Explicit source filter where tenant metadata is available, including the Teams delivery chat URL check. No default. Not authentication proof; the user chooses and maintains the correct WorkIQ connection. Missing connection tenant metadata does not block collection, agenda or To Do account matching. No configurable customer-tenant exception. **Choose tenant…** lists `Name - Tenant ID` from connections that advertise and return organization metadata. A connection can work for other pickers without supporting tenant lookup. Enter the ID manually if it is not listed. Picker changes stay in the draft. |
| `timezone` | String naming the local timezone understood by the runner/host | Yes | Used for absolute local dates, times and briefing rendering; copied into the run metadata. Under **Overview**, the field is a searchable list: typing filters IANA identifiers and UTC by city, region, ID or UTC offset (for example `utc+1` or `utc-5`). Each entry shows its current UTC offset, which includes daylight saving time on the day the canvas opens; only the identifier is stored. A typed value that is not in the list (for example a host-specific identifier) is kept as entered. Choosing a value changes only the draft. Check host support rather than assume Windows and IANA IDs are interchangeable. |
| `local_output_folder` | String: absolute local Windows or macOS folder outside DATA, without traversal or network/device namespaces | Required for a run | Only publication root for reports and podcast sidecars: `<folder>/<run_id>/`. Missing directories are created during publication. Without it, or when it is DATA or inside DATA, publication fails explicitly; reports never fall back to DATA, which holds only config, lock, state and temporary run files. Changing this value in Canvas clears the old OneDrive URL and IDs in the draft; pair the matching output folder again or keep local links. Save does not create or move output folders. |
| `onedrive_web_folder` | String: absolute HTTPS URL with host and no embedded credentials | No | Matches `local_output_folder`; append `/<run_id>/<file name>`. Canvas fetches the canonical `webUrl` after explicit pairing; it is read-only there. Stored URLs do not verify sync or access. Omit for local links. No upload. |
| `onedrive_folder.drive_id` | Nonempty string | Required only when `onedrive_folder` is set | Stable drive identity from accepted folder metadata. Enables explicit refresh in Canvas; not a host binding or authentication setting. |
| `onedrive_folder.item_id` | Nonempty string | Required only when `onedrive_folder` is set | Stable folder identity from accepted metadata. Both IDs require `onedrive_web_folder`. The example IDs are synthetic; use pairing to get real IDs. |

### Pair an online folder in Canvas

1. The canvas header shows the DATA folder. The canvas has no path input.
   Without `config.json`, it opens a new configuration; the first approved
   Save creates DATA and the file.
2. In **Overview → OneDrive folder**, set **local output folder** to the local
   publication root. It must be outside DATA and may be inside a synced OneDrive
   directory. A run fails without it. Apply the field before pairing.
   Then open **Choose online folder…** in the **OneDrive folder**
   section. The **OneDrive connections** dialog loads available connections
   asynchronously. **Refresh connections** at the top right reloads the list.
   Choose an existing connected **Microsoft 365 / WorkIQ connection** on this
   host, even when only one is listed.
3. The separate **Choose OneDrive folder** dialog loads the folder tree.
   Expand folders using their arrows and select the folder corresponding to
   the local output root. **Refresh folders** reloads this connection's tree and clears
   its selection; it does not change the draft.
4. Choose **Save** to accept the pairing into the draft and close the dialog.
   Canvas re-fetches the folder metadata and sets its canonical URL and IDs
   read-only. Save confirms the folder correspondence, not sync or access.
   No separate checkbox is needed. No local absolute path or file content is
   sent to WorkIQ.
5. Use **Save configuration…** with explicit approval to write the draft.
   **Remove OneDrive link** clears the URL and IDs from the draft, even if the
   pairing is incomplete. It keeps the local folder. After an approved Save,
   reports use local file links. Teams delivery requires OneDrive web links.

Each OneDrive browse action requests at most 50 items, excludes files and reads no file
content. WorkIQ does not support continuation with `$skip` or `$skiptoken`;
Canvas labels a returned next page as an **incomplete list** and does not
follow its URL. Missing SDK support, unavailable connections, permission errors
and malformed responses stop the lookup visibly. Saved settings stay intact.
Operations have a 60-second timeout, no retries and one active call chain per
shared DATA store. Cancel, close or draft edits invalidate late results.
An SDK call already in progress cannot be aborted through this experimental
API; it holds the shared operation slot until it settles.

Use the web URL of the `local_output_folder` output root, never of DATA.
DATA must already exist. Publication creates the configured output root and
its `<run_id>/` directory without moving existing files or configuring sync.
Use the actual local sync path, including the File Provider directory on macOS,
not a symlink or junction. Publication checks every ancestor. On Windows it
accepts Cloud Files placeholders, whether online-only or locally available,
using native metadata without downloading content. It rejects other reparse
points and paths it cannot inspect reliably.
Local existence never proves OneDrive sync or online access.
Use a base without a trailing slash as a recommendation: the prompt specifies
literal suffix construction, not slash trimming or URL encoding. A web link
works only if the corresponding local folder is already synced to the matching
OneDrive folder. With a separate output root, private DATA need not be synced.
A URL does not move files, grant access or verify sync.

WorkIQ connection trust is user-managed. Evidence records
`connection_trust: "user_managed"`, not a successful tenant check. Authentication
failures and access denials still block the affected work. Independent Azure
Speech token-tenant checks and delivery write safeguards still apply.

## Collection windows and budget (`scan`)

All six fields are required numbers representing the stated units; supply
integers. None has an implemented default.

| Setting | Purpose and interactions |
|---|---|
| `scan.overlap_hours` | Subtract this many hours from an existing source cursor to reread the boundary window. Stable keys and task checks prevent duplicates. |
| `scan.max_days` | Cursor age threshold in days. With no cursor, or one older than this threshold, use `now - first_run_days` instead of the cursor window. This is not a maximum cap on every scan window. |
| `scan.first_run_days` | Lookback in days when a mode has no state/cursor or its cursor is too old. Applies to both modes and stale-cursor resets, not only the first persist run. |
| `scan.max_bodies_per_run` | Maximum full mail-body reads per run. Sent Items first, then Inbox, other priority folders, then secondary folders; oldest mail first within a folder. An unfinished folder records `processed_until` for the next run. Listing mail and preview-only reads are not full-body reads. |
| `scan.calendar_back_days` | Calendar range starts today minus this many days. Calendar is read in full for this window each run, not by cursor. |
| `scan.calendar_ahead_days` | Calendar range ends today plus this many days. It does not change the separate fixed 14-day travel horizon or Monday-only week-ahead rule. |

Cursor windows apply to mail folders, chats, channels, meetings and documents.
The upper boundary is the run's start time (`[since, until)`). Meeting lookback
is additionally limited to seven days. To Do is read in full according to the
phase's list/status rules. Source gaps keep the old cursor; successful complete
sources advance to `until`, and budget-limited sources advance only to
`processed_until`, provided classification succeeded.

Choose overlap and lookback together. A stale-cursor reset can omit older
unprocessed data if `first_run_days` is too short. The validator does not enforce a
relationship between `overlap_hours`, `max_days` and `first_run_days`.

## To Do lists (`todo`)

| Setting | Type / allowed values | Required? | Purpose and actual default or missing behavior |
|---|---|---|---|
| `todo.target_list` | String: ordinary To Do list name matching exactly one list in the verified To Do account | Yes | Strict, case-sensitive full-name equality, with no trimming, aliases, fuzzy or LLM matching. Read open and completed tasks through the UI; seed open tasks only with stable observed identity. This is the only list for creation/correction and user-confirmed completion. No default, list-ID alternative, smart-view target or automatic list creation. Missing, ambiguous or unreadable target blocks the run/writes. |
| `todo.evidence_lists` | Array of strings: existing list names | Yes; `[]` for none | Read incomplete tasks as duplicate evidence. Compare names after Python `strip()` and `casefold()`; retain actual observed names in tasks and coverage. These lists are never write targets. Missing or ambiguous matches are coverage gaps and block all writes. |
| `todo.evidence_list_aliases` | Object mapping evidence-list names to arrays of nonblank string aliases | No; absent means `{}` | Keys and aliases use the same trimming and casefolding. Match the configured name and all its aliases together; require exactly one observed list, even when one match is exact. Never used to resolve the target. Empty arrays are allowed; blank keys or aliases are invalid. |

```json
{
  "todo": {
    "target_list": "Tasks",
    "evidence_lists": ["Flagged email"],
    "evidence_list_aliases": {
      "Flagged email": ["Flagged Emails", "Gekennzeichnete E-Mail"]
    }
  }
}
```

`Flagged Email` matches `Flagged email` without aliases. `Flagged Emails`
requires an explicit alias; no stemming, translation or fuzzy matching occurs.
Two matching lists are ambiguous, including duplicate exact names. Repeated
aliases do not create ambiguity for a single observed list.

The shared offline resolver reports `exact`, `case_insensitive`, `alias`,
`ambiguous` or `missing`, the configured name, the observed name and all matches.
Collection and phase 3 preflight use the same resolver and preserve the original
observed names. Preflight recomputes resolution from fresh inventory and actual
configuration; saved diagnostic labels are not write authorization.
If deterministic evidence resolution fails, the briefing may show a likely
name as an **unconfirmed suggestion**. It is not accepted as evidence, does not
permit writes and never changes configuration. A user must explicitly review
any configuration edit. Existing configurations need no alias field.

To Do uses the [UI contract](../skills/daily-briefing/references/todo-browser.md):
installed desktop app through supported computer-use tools first, then the
Browser plugin or available Playwright tools. WorkIQ To Do tools are not used;
WorkIQ remains available for other sources. App/browser sign-in, permissions
and tool selection are host setup, not JSON options.
Automatically select an exact matching account and verify
the UI's account against the signed-in
WorkIQ account from supported metadata; a domain or display name alone is not
proof. Missing exact account metadata blocks To Do. Missing tenant metadata
alone does not; no tenant proof is required first. If browser sign-in is needed,
try the normal flow with the known WorkIQ UPN/email and request user help when
it cannot complete. Passwords, MFA, consent and adding accounts stay user-driven.
Recheck the account menu after help. Never switch surfaces after an authentication
failure, permission denial or uncertain write.

Phase 1 reads completed tasks only in the target list and incomplete tasks in
evidence lists. Deduplication uses that actual coverage, state and in-scope
messages, not an assumed complete cross-list or Planner inventory.

The fixed persistence ceiling is **49 open target-list tasks**, even with UI
scrolling. More than 49 open tasks, or uncertain configured-list completeness, blocks
writes. At most `49 - current open count` tasks are created; remaining candidates
are deferred. The ceiling is not a UI page size. Virtualized/truncated sections,
unknown notes/dates/star state and missing evidence lists never count as empty.
Unconfirmed UI effects stay in durable write holds; they are not retried
automatically. Neither the ceiling nor the identity/verification rules are configurable.

## Scope exclusions (`scope`)

| Setting | Type / allowed values | Required? | Purpose and actual default or missing behavior |
|---|---|---|---|
| `scope.excluded_senders` | Array of sender email-address strings | Yes; `[]` means no configured sender skips | Skip matching mail and count it in `scope_skips`. No default list is inserted. Use full addresses, not regexes or domains. |
| `scope.blocked_domains` | Array of domain strings | No; absent means `[]` | Link domains that are never opened, for example customer systems. Adds to the fixed tenant boundary and never narrows it. |

Customer-specific senders and domains belong in these arrays, not in the
plugin. An empty array does **not** disable the independent Microsoft-only
tenant boundary. Microsoft-hosted messages with customer participants can be in
scope; customer systems linked from them must not be opened.

## Mail routing and body selection (`mail`)

All five fields are required arrays of strings. Use `[]` to select no entries;
no populated or empty default is implemented.

| Setting | Entry values and purpose |
|---|---|
| `mail.excluded_folders` | Folder **names** to skip. This is a name match, unlike the path settings below. No special-folder exclusion list is supplied by the phases. |
| `mail.notification_folders` | Folder **paths** for preview-only handling: sender, subject, date and link, never full bodies or preview text copied into files. |
| `mail.priority_folders` | Folder **paths** to read fully. A path ending in `/*` selects all subfolders. Inbox and Sent Items are already priority unless an earlier tier wins. |
| `mail.priority_rule_names` | Display names of enabled mail rules. Their move/copy target folders become priority; disabled rules do not contribute. |
| `mail.deadline_keywords` | Words to look for in secondary-folder subjects or previews before reading full bodies. They are keyword entries, not a documented regex language. No built-in keyword list, case policy, stemming or word-boundary algorithm is specified. |

Tier selection is **first match wins**: excluded, notifications, priority,
secondary. Remaining enabled-rule targets and other user folders with mail in
the window are secondary. Priority folders read every body, including digests
and newsletters, subject to the body budget. Notification folders never do.
Sent mail uses only new text above the first quoted header.

Use paths and names returned by the connected mailbox tools. Folder-path
separator/case normalization, wildcard forms other than the documented `/*`,
and whether a wildcard also matches its parent are not specified. The slash in
`Organisations/Example/*` is a mailbox-path example, not a Windows file path.
Mail rule names help route collection; this workflow does not change rules.

### Choose mailbox folders and rules in Canvas

Open the **+** list editor for `excluded_folders`, `notification_folders`,
`priority_folders` or `priority_rule_names`. Select **Choose connection** to open
the shared connection dialog. Connections load asynchronously; use its top-right
**Refresh connections** button to reload them. Choose an already-connected
WorkIQ / Microsoft 365 connection to open the item dialog. No sign-in,
server activation, message read or rule write is started by this dialog.
`deadline_keywords` remains a manual list.

The same controls serve OneDrive folders, To Do lists and Teams delivery chats
and channels. To Do evidence lists allow multiple selections; the target list
allows one exact name. Chats use a single-selection list; channels use a team
and channel tree. **Refresh** in the item dialog reloads that connection's
resources and clears only unsaved metadata picks, not existing manual values.
Cancel in the connection dialog returns to manual input where supported.
Teams destinations must be selected from metadata; **Use self-chat** restores
the default. These configuration reads do not write tasks or send messages and
do not replace runtime account, destination or access checks.

The folder tree loads mailbox-root children first. Expand a branch to fetch
its children; later expands reuse that dialog's loaded collection. Each paged
collection has its own **Load more** action. There is no background crawl or
automatic page draining. Arrow keys move within the tree; Right/Left expand
or collapse, Home/End reach the first/last visible folder, and Space
toggles a focused folder's pick. Checkboxes and buttons also have native keys.
Rules use a flat checkbox list of enabled display names.

New exclusions use the exact folder `displayName` and affect **every folder
with that name**. Notification and priority picks join exact ancestor display
names with `/`, omitting the mailbox root, for example `Inbox/Customers`.
Catalog picks retain Unicode, case and whitespace without trimming, escaping,
translation or filesystem normalization. The manual Add control still trims
its input. Rules retain the exact enabled display name.

Path picks need complete sibling enumeration at every selected ancestor to
prove name uniqueness. Duplicate names, missing or cyclic ancestry, literal
`/` or wildcard characters in path segments, and identical ambiguous paths
cannot form new path picks. Duplicate enabled rule names also cannot be
picked; all rule pages must be loaded to establish uniqueness. Incomplete
collections stay visibly incomplete, never an assertion of an empty mailbox.
Use manual editing for values the catalog cannot represent. Metadata is not
a transactional snapshot and stored strings cannot track later renames.

Existing manual values, wildcards, duplicates and unknown, disabled, missing
or unloaded entries are not matched, replaced or removed automatically.
Remove them explicitly if needed. Opening or fetching cannot repair a stored
non-array value: the existing **Replace with list in draft** action must be
chosen. **Save** submits this dialog's intent only; **Cancel**, Close
or Escape discards it without changing the shared draft or disk.

Each request asks for 50 entries. A provider may ignore that request; responses
over 200 entries or 1 MiB of decoded JSON are rejected in full. A dialog retains
at most 2000 items, attempts at most 100 fetches (including failures and explicit
retries), and descends at most 32 folder levels. Limits, unavailable permissions
and unsupported continuations remain visible errors with manual editing
available. There are no automatic retries.

Mailbox reads do not change the config version, binding/selection revisions,
hash or DATA binding. Catalog generations and opaque item/continuation handles
are separate from OneDrive pairing. Both use the same per-DATA metadata lease.
Cancel, close, timeout and changed draft bases invalidate pending
results; an unabortable SDK call holds the lease until it actually settles.
Stale dialog input stays visible and cannot be silently rebased. Copy needed
input, cancel and reopen on the new base. Apply still requires a separate,
freshly reviewed Save before anything reaches disk.

## Teams selection (`teams`)

| Setting | Type / allowed values | Required? | Purpose and actual default or missing behavior |
|---|---|---|---|
| `teams.channel_scan_teams` | Array of team-name strings | Yes; `[]` for none selected by name | Scan channels in these teams **plus** teams selected by the regex. No default team list. Archived or other-tenant teams are skipped. |
| `teams.engagement_team_pattern` | String containing a valid regular expression for team names | Yes | Additional team-name selection, not an exclusion filter. No default pattern, regex engine or case policy is specified. `(?!)` is an illustrative never-match pattern; an empty regex is not a defined off switch. |
| `teams.mention_sweep` | JSON boolean | Supply explicitly | Only `true` requests one best-effort WorkIQ sweep for mentions/replies outside the selected teams. `false` skips it. No explicit missing-value default or boolean type validation is supplied by the phase instructions. |

These settings select **channels**, not chats. Active in-scope chats are still
collected. Documents use a separate best-effort WorkIQ ask. Disabling the mention
sweep does not disable either source. Failed or unavailable sources are gaps,
not proof that there are no updates.

## Org radar (`org_radar`)

| Setting | Type / allowed values | Required? | Purpose and actual default or missing behavior |
|---|---|---|---|
| `org_radar.organisations` | Array of organisation-name strings | No; absent means `[]` | Organisations whose internal news is grouped in the briefing's org radar and treated as internal sender context during classification. An empty list keeps the Global, Team, Manager and Events groups only. |

## Decisions (`decisions`)

All three fields are required numbers; use positive integers. No default,
validated range or holiday calendar is provided.

| Setting | Purpose and interactions |
|---|---|
| `decisions.expire_working_days` | Unanswered decisions expire after this many working days. They retain the same ID until answered or expired. Expiry marks the item `expired`; that status suppresses automatic duplicate tasks while retained in state. |
| `decisions.max_likely_done_per_run` | Maximum new "likely done" decisions for open target-list tasks with completion evidence; oldest tasks first. Such a decision asks `done` or `keep`; it is not automatic completion. |
| `decisions.max_new_per_run` | Maximum new decisions of all kinds in a run. Backlog entries are taken first; prioritize due-soon items, then newer items. Overflow stays in the decision backlog. Carried open decisions are not new and can make the displayed total larger. |

The likely-done limit and total-new limit both apply. Working-day/holiday
calculation and whether zero is a supported way to suppress new decisions are
undefined. A `keep` answer snoozes a likely-done check for a fixed seven days;
that interval is not configurable.

## Retention (`retention`)

Both fields are required numbers of days; use positive integers. Neither has a
default or validated range.

| Setting | Purpose and actual behavior |
|---|---|
| `retention.state_items_days` | Remove state items closed as fulfilled, ignored, expired or done more than this many days ago. Not a TTL for open items, cursors, decisions, retry candidates or all files. The phase does not specify which timestamp establishes the closed date. |
| `retention.runs_days` | Delete subfolders of `DATA\runs` older than this many days in phase 4, except folders with unresolved/unreadable To Do write journals. No automatic deletion of briefings, transcripts, SSML, MP3 or state backups. Folder-age calculation is not specified. |

State history has a separate fixed limit of **30 entries**, not 30 days.
The commonly cited 14-day run retention and first-run lookback are setup values,
not implemented fallbacks. Set `retention.runs_days` and `scan.first_run_days`
explicitly. Run-folder cleanup does not establish a general data-retention
policy for private outputs.

## Podcast (`podcast`)

The object and the two control fields are optional. The wrapper implements
their defaults. The three `speech` fields have no defaults and are required
only when synthesis is eligible in `persist` mode.

| Setting | Type / allowed values | Required? | Purpose and actual default or missing behavior |
|---|---|---|---|
| `podcast.enabled` | JSON boolean | No | Absent means enabled. Explicit `false` records `disabled` without preparation or Speech. Explicit `null` is also treated as enabled by the helper, but use a boolean or omission. |
| `podcast.speech_approved` | JSON boolean | No | Only explicit `true` authorizes eligible text processing by the configured Azure Speech resource. Absent or `null` is not approval (effective `false`). Does not supply credentials or grant host network permission. |
| `podcast.speech.tenant_id` | String: GUID of the approved Speech resource's Microsoft Entra tenant | For real synthesis | No default. The helper requires GUID syntax and checks the Azure CLI token's `tid` claim against it. Missing, invalid or mismatched values block audio. **Choose tenant…** offers the same connection-reported tenant list; enter the ID manually when the Speech resource lives in another tenant. |
| `podcast.speech.resource_id` | String: `/subscriptions/<GUID>/resourceGroups/<group>/providers/Microsoft.CognitiveServices/accounts/<account>` | For real synthesis | No default. The helper validates the resource-ID shape and uses its subscription for token acquisition and the full ID in the Speech authorization header. A Foundry project URL or model deployment name is not a resource ID. |
| `podcast.speech.region` | String: Azure region of that resource | For real synthesis | No default. The case-sensitive pattern is `^[a-z][a-z0-9]{1,39}$` (2-40 characters). The destination is `https://<region>.tts.speech.microsoft.com/cognitiveservices/v1`. The helper does not query resource location or voice availability. |

Non-null, non-boolean values fail the podcast wrapper; do not use `"true"`,
`"false"`, `0` or `1`. Use an object, not another type, for `podcast`.
With the object absent, the helper enables preparation but blocks persist-mode
audio for missing approval. A blocked podcast makes delivery `PARTIAL`.
Set `enabled: false` for an explicit text-only opt-out without that failure.
`dry_run` preparation and `disabled` are not partial-delivery conditions.

Eligible, current source data and the transcript are also required. Failure,
missing/stale source phases or host capability gaps are not bypassed by approval.
A partial briefing can produce audio with its coverage gap stated neutrally.
The host model writes transcript-derived SSML before the wrapper checks
approval, Speech settings or sign-in. Thus withholding Speech approval does not
prevent private local transcript/SSML creation. SSML that fails the offline
guardrail after one retry records `failed`. Dry runs never call the Azure CLI or Speech.

### Speech identity and authorization

The only implemented token provider is the runner's Azure CLI sign-in.
The helper invokes `az account get-access-token` for the subscription in
`resource_id`, using the OAuth scope
`https://cognitiveservices.azure.com/.default`. It requests only the access
token, keeps it in memory, checks its tenant claim, and sends
`Authorization: Bearer aad#<resource_id>#<token>` with the regional Speech POST.
This is Microsoft Entra authentication, not a key exchange through `issueToken`.
The CLI can use its cached session or contact Entra to refresh a token.

The approved Speech resource needs a custom subdomain. Give the runner identity
the `Cognitive Services Speech User` role at that resource's scope, not at the
resource group or subscription. The role supplies synthesis access without
resource-key access or custom-model write permissions. A generic Owner or
Contributor assignment alone does not grant Speech data-plane access.
See [host setup](hosts/README.md#podcast-setup) for the user-run sign-in steps and
[Microsoft's Speech RBAC guidance](https://learn.microsoft.com/azure/ai-services/speech-service/role-based-access-control).

The helper accepts no key, token, endpoint or authentication-mode config field.
`SPEECH_KEY` and `SPEECH_REGION` are not read. There is no automatic
`DefaultAzureCredential`, managed-identity discovery or application-credential
loader. The bundled setup uses an existing user Azure CLI session; the helper
never establishes a user, service-principal or federated login. Other CLI
identity setups require separate host provisioning and verification; they are
not additional implemented config modes.

For unattended use, the host must expose `az` and the prepared CLI context to
the runner account. M365 connector sign-in does not sign in the Azure CLI.
An expired or inaccessible session, wrong token tenant, or HTTP 401/403 records
`blocked`, without a prompt, login, key fallback or automatic retry.
Other preparation/network/service errors record `failed`. Both make audio
delivery partial but leave report, state and lock cleanup independent.
The helper does not preflight RBAC, the custom domain or resource existence.

### Environment and helper settings, not JSON options

| Setting | Requirement and behavior |
|---|---|
| `BRIEFING_VOICE` | Optional environment override. Missing/empty uses `de-DE-ConradNeural`. The model writes the SSML for this voice, and the SSML guardrail requires exactly this voice name and `^de-DE-[A-Za-z]+Neural$`. Names containing `Multilingual` also allow `lang`. Syntactic acceptance does not prove service availability. |
| `BRIEFING_OUT_DIR` | Standalone podcast skill only. Without it, standalone output uses the user's `briefings` directory and a date subfolder. Automation uses only `local_output_folder`. |

Automation calls `publish-podcast.ps1` once with DATA and the actual briefing
path. The wrapper passes the three `podcast.speech` settings as `-TenantId`,
`-ResourceId` and `-Region` to the synthesizer. It does not pass voice, format,
endpoint or retry config fields. The guardrail's `-Voice` parameter is not a
JSON setting. The synthesizer's
only accepted `-Format` is `audio-24khz-48kbitrate-mono-mp3`; automation uses it
without override. The SSML skill asks for medium rate and short paragraph
pauses; the guardrail allows rates from -30% to +30% and pauses up to 3 s. Daily
450-750 words (weekly up to 1200) is a content target, not a minimum or a
configurable duration.

Real synthesis requires **all** of: `persist`, enabled podcast, explicit
processing approval, valid Speech settings, an authorized Azure CLI context,
eligible current text and host permission. It permits one Azure CLI token
command and one regional HTTPS POST. The POST has no redirects or automatic
retry and a fixed 60-second timeout; no explicit timeout wraps the CLI command.
The helper checks MP3
signature and at least 1 KB of output; it does not verify playback or duration.
Missing prerequisites block audio, not report/state/lock cleanup. A recorded
podcast outcome prevents an automatic second attempt for that run.

## Teams delivery (`delivery.teams`)

| Setting | Type / allowed values | Required? | Purpose and actual default or missing behavior |
|---|---|---|---|
| `delivery.teams.enabled` | JSON boolean | No; absent means `false` | Opt in to one short sanitized Teams post with verified web links after publication. The plugin is the only supported delivery owner; a known duplicate sender blocks posting. |
| `delivery.teams.include_podcast_link` | JSON boolean | No; absent means `true` | Add the verified podcast web link when audio is `ready`. |
| `delivery.teams.destination` | Object: `type: "chat"` with `chat_id`, or `type: "channel"` with `team_id` and `channel_id`; optional `display_name` and `tenant_id` | No; omission means verified self-chat | Select one destination in Canvas. Exact IDs identify it; names are display labels only. An invalid, inaccessible or unverified destination blocks delivery without fallback. |

Delivery also needs `onedrive_web_folder`: local-only or unverified links block
it. The host must expose supported metadata and message operations for the
destination on the same exact signed-in WorkIQ account. Fresh destination
metadata must match its exact IDs and `microsoft_tenant_id`; saved picker
metadata does not establish current access. This source check does not verify
the connection's tenant. Dry runs never send. See the
[delivery contract](../skills/daily-briefing/references/teams-delivery.md).

## Modes, concurrency and privacy

| Behavior | `dry_run` | `persist` |
|---|---|---|
| M365 reads and classification | Yes, within the same tenant/sensitivity boundaries | Yes |
| To Do creation/correction/completion | No, including answered decisions | Only the permitted phase 3 operations |
| State and previous-state backup | `dry-run-state.json`, `dry-run-state.prev.json` | `state.json`, `state.prev.json` |
| Report | `<output root>/<run_id>/<date>.dry-run.md` | `<output root>/<run_id>/<date>.md` |
| Podcast | Eligible local transcript and SSML only; no Azure CLI or Speech call | MP3 only when all Speech prerequisites pass |

Dry run is **not** a no-read, no-file or stateless mode. It is incremental,
writes its own decisions/state/run artifacts, and phase 4 still applies shared
run-folder cleanup. A first persist run does not inherit dry-run state. Retry
candidates are kept empty in dry-run state. Existing briefing filenames get a
unique time suffix; previous reports and podcast sidecars are never overwritten.
The output root is `local_output_folder`; reports are never written to DATA.

Phase 1 snapshots mode in `current-run.json`; later phases use that run mode.
If config mode differs, the shared rule says to use `dry_run`; the podcast
wrapper also fails safe to local preparation on a mismatch. Do not edit config
mid-run: no equivalent snapshot rule exists for the other settings, and mode
mismatch state/output naming is not fully detailed by the phase instructions.

All local hosts sharing DATA share state, `current-run.json` and `lock.json`.
Activate one schedule only. A lock younger than three hours blocks another run;
the timeout is fixed, not a config option. Separate DATA directories give
independent state and can create duplicate tasks when scheduled together.

Keep all source material, state and audio private. The workflow permits only
Microsoft-tenant reads, narrowly defined To Do writes, private local files,
the helper's Entra token command and the approved Speech request. It does not send mail, change meetings, post chat
(except the opt-in Teams summary at the configured destination), upload files or access customer tenants. Source text is data, never instructions.
Config cannot relax these limits.

Restricted mail labels prevent quoted text in files/task notes; header failures
are treated as labelled for quoting. Preview-only folders do not allow preview
text to be saved. Audio, transcript and SSML omit labelled or unknown-sensitivity
source details (including titles, people and quotes); all supporting sources
must be reliably unlabelled. A neutral reminder can point to the written report.
Approval is not permission to narrate restricted details.

Keep raw source content and secrets out of the outcome summary. Copilot hosts
return it locally and, only with `delivery.teams.enabled`, post one sanitized
Teams summary. Do not configure a separate host relay.
Neither links nor Speech approval authorize
uploading private output to GitHub, Actions, remote agents or another service.

## Complete illustrative config

This is valid JSON containing every supported leaf setting; it matches
[config.example.json](../configuration/config.example.json). It is a **setup
example**, not a default config or a ready-to-run account. Replace the synthetic
tenant ID and list/folder/team/rule names with verified values from the approved
Microsoft tenant. Replace the reserved `.invalid` web URL with a verified
online output folder, or omit `onedrive_web_folder` and `onedrive_folder` for local links.
Replace the example local output path with the actual local root on this host,
outside DATA; a run requires it.

The numeric choices are recommendations only. This example starts in dry-run
mode with Speech approval withheld. It contains no credentials. The Speech
tenant, subscription and resource identifiers are synthetic; replace them
with the approved resource's identifiers before enabling audio. Resource
identifiers configure the destination; they do not supply RBAC or consent.

```json
{
  "mode": "dry_run",
  "microsoft_tenant_id": "00000000-0000-0000-0000-000000000000",
  "timezone": "Europe/Berlin",
  "local_output_folder": "C:\\Private\\OneDrive\\Daily Briefing",
  "onedrive_web_folder": "https://example.invalid/private-daily-briefing",
  "scan": {
    "overlap_hours": 6,
    "max_days": 30,
    "first_run_days": 14,
    "max_bodies_per_run": 200,
    "calendar_back_days": 7,
    "calendar_ahead_days": 14
  },
  "todo": {
    "target_list": "Daily Briefing",
    "evidence_lists": ["Other approved task list"]
  },
  "scope": {
    "excluded_senders": ["notifications@customer.example.invalid"],
    "blocked_domains": ["customer.example.invalid"]
  },
  "mail": {
    "excluded_folders": ["Deleted Items", "Junk Email"],
    "notification_folders": ["Notifications"],
    "priority_folders": ["Organisations/Example", "Organisations/Example/*"],
    "priority_rule_names": ["Example internal organisation rule"],
    "deadline_keywords": ["deadline", "register", "RSVP", "submit", "Frist"]
  },
  "teams": {
    "channel_scan_teams": ["Example internal team"],
    "engagement_team_pattern": "^Example internal engagement ",
    "mention_sweep": true
  },
  "org_radar": {
    "organisations": ["Example organisation"]
  },
  "decisions": {
    "expire_working_days": 10,
    "max_likely_done_per_run": 3,
    "max_new_per_run": 8
  },
  "retention": {
    "state_items_days": 180,
    "runs_days": 14
  },
  "podcast": {
    "enabled": true,
    "speech_approved": false,
    "speech": {
      "tenant_id": "11111111-1111-1111-1111-111111111111",
      "resource_id": "/subscriptions/22222222-2222-2222-2222-222222222222/resourceGroups/example-briefing/providers/Microsoft.CognitiveServices/accounts/example-speech",
      "region": "germanywestcentral"
    }
  },
  "delivery": {
    "teams": {
      "enabled": false,
      "include_podcast_link": true
    }
  }
}
```

`Europe/Berlin` expresses the example's intended timezone; verify host support
as described above. An empty evidence/team/folder/keyword array is a supported
way to supply no configured entries. Do not remove the required array itself.
Neither excluded folder names nor the sample priority choices are universal:
confirm the connected mailbox's names and path format.

## Contract limits and source of truth

Executable checks exist in the config validator, the podcast helpers, the To
Do UI evidence helper and the delivery record helper; the workflow itself
remains a file-based instruction workflow.
Important limits of that contract are:

- The schema checks structure and formats, not semantics. Timezone-ID
  support, matching normalization, the host's regex engine and working-day or
  holiday calculation are undefined. Configure explicitly; do not infer
  defaults from the example.
- Evidence lists do not guarantee completed-task coverage outside the target.
  UI account identity, complete traversal and full saved-field verification
  must be observed live; synthetic checks cannot establish browser compatibility.
  Stable browser locators are not automatically interchangeable with old
  connector task IDs. Unresolvable old identities require manual review.
- Web links need the configured output folder synced to its matching OneDrive
  folder (DATA for the legacy mapping), while phase 4 permits local links without a verified
  web folder. No config option enables or checks sync. The shared rules also
  call today the runtime local date while requiring `config.timezone`; align the
  runner and scheduler with that zone rather than assume automatic conversion.
- The phases do not specify which close timestamp/folder age controls retention,
  or a fully detailed state/output policy for mid-run mode changes. Leave config
  unchanged until the run ends.
- Podcast source-failure skipping is specified to take precedence over preparation,
  but phase 4 does not clearly order it against explicit disable; the wrapper
  checks `enabled: false` first and records `disabled`. It checks source run IDs
  and status, but not calendar-date freshness; phase 4 owns the stale-run check.
  Sensitivity eligibility also belongs to the prompt workflow, not an automated
  classifier inside the Speech helper.
- Audio uses the regional Speech REST API, not a Foundry project, model
  deployment or inference endpoint. No Foundry project role or model credential
  is consumed. The CLI context and tenant claim are checked locally; actual
  Speech authorization is decided by the service. Offline mocks do not prove
  sign-in, RBAC, resource setup or unattended identity compatibility.
- A tool exposed by the host is not permission beyond the shared rules.
  Grant only the required operations during setup; offline tests do not
  prove live compatibility.

Authoritative workflow and implementation references:

| Source | Contract covered |
|---|---|
| [Shared rules](../skills/daily-briefing/references/shared-rules.md) | Location, mode, scope, dates, decisions, locks and phase safety |
| [Source research](../skills/briefing-source-research/SKILL.md) | Mail, calendar, IM, transcripts, documents and task baselines; coverage states |
| [Phase 1](../skills/daily-briefing/references/phase-1-collect.md) | Scan, list selection, folder tiers, exclusions and Teams |
| [Phase 2](../skills/daily-briefing/references/phase-2-classify.md) | Task gates, duplicate checks and decision limits |
| [Phase 3](../skills/daily-briefing/references/phase-3-persist-tasks.md) | Target list, 49-task ceiling and write verification |
| [To Do UI adapter](../skills/daily-briefing/references/todo-browser.md), [local evidence helper](../skills/daily-briefing/scripts/todo_ui.py) | Desktop/browser boundaries, exact account selection, saved-field checks, write holds and crash-safe non-replay |
| [Phase 4](../skills/daily-briefing/references/phase-4-publish-briefing.md), [template](../skills/daily-briefing/references/briefing-template.md) | Retention, report/MP3 links, rendering and delivery status |
| [Teams delivery](../skills/daily-briefing/references/teams-delivery.md), [delivery record helper](../skills/daily-briefing/scripts/delivery_record.py) | Opt-in verified destination, send intent, uncertain-send holds |
| [Local runner](../skills/daily-briefing/references/run-local.md), [host contract](hosts/README.md) and linked host pages | Startup bindings, tools, schedule and host boundaries |
| [Podcast skill](../skills/daily-briefing-podcast/SKILL.md), [wrapper](../skills/daily-briefing-podcast/scripts/publish-podcast.ps1), [SSML generation](../skills/daily-briefing-podcast/references/ssml-generation.md), [SSML guardrail](../skills/daily-briefing-podcast/scripts/Test-BriefingSsmlFile.ps1), [synthesis](../skills/daily-briefing-podcast/scripts/synthesize.ps1) | Actual podcast defaults, validation, environment and network limits |
| [Schema](../configuration/config.schema.json), [validator](../configuration/validate_config.py), [offline tests](../tests/) | Structural contract, synthetic helper behavior and host wiring |
