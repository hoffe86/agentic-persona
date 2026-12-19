# Common local host contract

The shared four-phase workflow uses file-based references. The Copilot
agent's native `skills` field preloads skill content.
Each host still needs its own scheduler, Microsoft 365 connection and local
execution permissions. "Copilot desktop" here means the desktop app specified
by the user, not Microsoft 365 Copilot or the consumer Microsoft Copilot service.
GitHub Copilot below means a local agent session with shell and file access.

## Host versions

| Host | Entry point | Scheduling and delivery |
|---|---|---|
| [Copilot desktop app](local.md) | [run-local.md](../../skills/daily-briefing/references/run-local.md) in an existing local session. | The host's recurring automation if the user configures one; results in that session; optional plugin self-chat delivery. |
| [GitHub Copilot](local.md) | [run-local.md](../../skills/daily-briefing/references/run-local.md) in a local CLI or IDE agent session. | A supported local scheduler; results in private local files and the session; optional plugin self-chat delivery. |

Do not assume tool names match between hosts. GitHub-hosted coding agents and
Actions are not local hosts: private briefing state, source material and Speech credentials never go
to a repository or public CI.

Both local Copilot hosts call the same
[local runner](../../skills/daily-briefing/references/run-local.md). All hosts use
[shared-rules.md](../../skills/daily-briefing/references/shared-rules.md), the
same four phase files, the [source-research skill](../../skills/briefing-source-research/SKILL.md)
and the podcast skill. There are no host-specific copies of selection or task rules.

## Bindings

| Binding | Value |
|---|---|
| `SKILL` | The Briefing skill's harness-provided base directory. |
| `RULES` | The `references` folder under the loaded Briefing skill. |
| `DATA` | Standard per-user folder outside Git that holds private `config.json`, state, runs and the lock. |

Copilot callers supply no bindings. They do not pass DATA or an
installed plugin path. See [file location](../configuration.md#file-location-and-startup-settings).

Scheduling happens in the host's own UI or tools during setup, never during a
run, and the plugin ships no schedule. Verify any schedule against
`config.timezone`. Installing the plugin does not activate a live automation.

Create the private DATA `config.json` from the
[configuration reference](../configuration.md), the bundled validator or the
optional config canvas. Bindings and host scheduling are not JSON properties.

## Teams delivery ownership

The plugin's opt-in
[self-chat delivery](../../skills/daily-briefing/references/teams-delivery.md)
is the only supported Teams path. `delivery.teams.enabled` must be `true`.
It requires a supported Teams chat tool on the same exact signed-in WorkIQ
account and a self-chat URL matching `config.microsoft_tenant_id`.
No connection tenant proof is required. Do not configure a separate host relay;
a known duplicate sender blocks posting with `duplicate_owner`.

Self-chat delivery posts a short sanitized summary with verified web links only;
[teams-delivery.md](../../skills/daily-briefing/references/teams-delivery.md)
defines its checks, send intent and reconciliation. Whether a host exposes a
self-chat capable Teams tool is not verified by this plugin and must be
checked on the installed host.

## Tool mapping contract

The [local runner](../../skills/daily-briefing/references/run-local.md) maps
logical source operations to connected tool schemas at run time.
Connected WorkIQ may expose a generic `call_function`, and Agent 365 MCP tools
may supply typed reads. Unattended execution needs permissions granted during
setup, without blanket approval of mail or calendar writes or arbitrary
network calls.

The user chooses and maintains the correct WorkIQ tenant. Hosts trust the
user-selected authenticated connection without runtime tenant proof.
Missing tenant metadata does not block collection or agenda. Authentication
failures and access denials still block affected work. Use
`config.microsoft_tenant_id` to filter explicit source tenant mismatches when
metadata is available; configuration is not authentication proof.

## To Do browser setup

The installed Microsoft To Do desktop app is preferred when the runner has
supported computer-use tools. Enable those tools during user setup and prepare
the app with the same work account as WorkIQ. The agent discovers and opens
the app through visible desktop controls, not shell commands or app internals.
If the app, computer-use tools or required UI capabilities are unavailable
before task writes, the runner uses the browser.

Desktop capability includes opening the correct task detail pane, reading full
notes and importance, and traversing all required tasks. The UI adapter checks
the pane title; row selection alone is not enough. Unreadable dates do not
require browser fallback. Only a new task with an explicit deadline requires
setting and verifying the saved date.

For browser fallback, activate/connect the bundled Browser plugin in the actual
runner host, or configure supported Playwright MCP tools, during user setup.
The Browser plugin is preferred over Playwright; it has
tab ownership and its own browser tool guide/Code Mode interface. Load that
guide through the harness `skill` tool at run time; it is not a Daily Briefing
skill. Playwright has separate tabs, refs and browser profiles; discover
its schemas rather than assuming it shares the user's plugin session.

A browser need not already be open when the host permits a supported launch.
When disconnected, the runner makes one bounded launch attempt through the
browser provider or supported computer-use tools, then checks the live
connection before opening To Do. It does not launch from shell, guess a
profile, repair registration or grant permissions. A successful launch does
not replace the exact account check. Prepare required launch/origin approvals
in the actual scheduler host during setup. If that host cannot launch/connect
without user help, keep the approved work-profile browser running for scheduled
runs; otherwise To Do remains blocked while other sources and the report continue.

On either surface, reuse the exact signed-in WorkIQ work account from supported
metadata. The agent automatically selects an existing account entry only when
its exact identifier matches uniquely, then verifies the To Do account menu.
It never chooses a default/recent account or matches by display name or domain.
When the browser needs sign-in, the agent first tries the normal Microsoft
sign-in flow using that WorkIQ account, including its known UPN/email when
needed and permitted by the browser provider. It requests user help if sign-in
cannot complete. The user completes passwords, MFA, consent and adding an
account when needed. After help, the agent checks the account menu again;
confirmation alone is not proof of the signed-in account.
Missing tenant metadata alone does not block this match. Personal/customer
accounts, missing exact account metadata, an account mismatch,
duplicate list names and missing task-detail controls block the affected work.
M365/WorkIQ sign-in alone does not authenticate To Do. The agent never
enters passwords, codes or tokens, accepts MFA/consent, reads browser storage or
calls Graph or private APIs. An unattended run includes the required user action
in its outcome instead of waiting for help.

During setup, the user decides browser, origin and write permissions. Never
grant them automatically. WorkIQ stays enabled for mail, calendar, Teams,
meetings and documents, not To Do. The
[UI procedure](../../skills/daily-briefing/references/todo-browser.md)
defines the run-time read, write, verification and crash-recovery rules.

The plugin does not install apps, enable a live browser server, submit password
forms, change headless mode or approve origins. A scheduled/headless host may
not have an accessible signed-in app or browser. Check the actual host's installed tools and authenticated
context; missing capability records a blocked To Do outcome. No successful live
UI run is implied by these instructions or the synthetic offline tests.
The selected surface stays fixed for the run; an authentication failure,
permission denial or uncertain task save never triggers a fallback.

## Podcast setup

Add these non-secret settings to the existing private `config.json`:

```json
{
  "podcast": {
    "enabled": true,
    "speech_approved": false,
    "speech": {
      "tenant_id": "<Microsoft Entra tenant ID of the Speech resource>",
      "resource_id": "/subscriptions/<subscription ID>/resourceGroups/<resource group>/providers/Microsoft.CognitiveServices/accounts/<Speech resource>",
      "region": "<region of the Speech resource, for example westeurope>"
    }
  }
}
```

Merge the `podcast` object; do not replace the rest of the config. Set
`speech_approved` to `true` only after the configured Azure Speech resource,
region and eligible text processing have been approved. `BRIEFING_VOICE` is
optional.

The supported destination is the regional Speech REST API. A Speech-capable
Foundry resource can supply the `Microsoft.CognitiveServices/accounts` resource
ID, but no Foundry project endpoint, model deployment or project role is used.
The helper has no `auth_mode` selector, key fallback, SDK credential chain,
direct managed-identity discovery or application-credential loader.

Speech uses Microsoft Entra ID and Azure RBAC; resource keys are not used. The
bundled helper gets a short-lived access token from the runner's Azure CLI
sign-in for the subscription in `resource_id`, checks that the token belongs to
`tenant_id`, and sends it with one regional HTTPS request. It never signs in or
prompts. Do not put tokens, keys or Azure CLI output in automation prompts,
JSON or logs.

The CLI scope is `https://cognitiveservices.azure.com/.default`. The Speech
header is `Authorization: Bearer aad#<resource_id>#<token>` as described in the
[Speech REST authentication reference](https://learn.microsoft.com/azure/ai-services/speech-service/rest-text-to-speech#use-microsoft-entra-authentication).
The helper extracts the subscription from `resource_id` and checks the returned
token's tenant claim; it does not pass `--tenant` or switch the default subscription.
The custom subdomain is a resource prerequisite, not a configurable request
endpoint: this helper still sends the POST to the regional host.

One-time Azure setup, done by the user and never during a run (see
[Microsoft Entra authentication for Speech](https://learn.microsoft.com/azure/ai-services/speech-service/how-to-configure-azure-ad-auth)):

1. Add a custom domain to the Speech resource. Entra ID authentication needs it.
   It cannot be undone; only a new resource returns to the regional name.
2. Assign the `Cognitive Services Speech User` role on the Speech resource to
   the account that signs in to the Azure CLI. Use the exact resource ID as the
   assignment scope, not the resource group, subscription or Foundry project.
   This Speech-specific role allows synthesis without resource-key access or
   custom-model writes; Speech Contributor is not needed. Owner or Contributor
   alone gives no Speech data access. See
   [Speech role definitions](https://learn.microsoft.com/azure/ai-services/speech-service/role-based-access-control).
3. On the runner, sign in as that account: `az login --tenant <tenant_id>`.
   Check the sign-in without printing the token:
   `az account get-access-token --subscription <subscription ID> --scope https://cognitiveservices.azure.com/.default --query expiresOn --output tsv`
4. Recommended: disable key (local) authentication on the resource when no
   other client uses its keys.

The runner needs `az` on `PATH` and access to the prepared Azure CLI context
under its own OS account, including the same private CLI config directory if
one was selected during setup. An interactive desktop session is not itself
required, but a scheduler running as another account does not inherit the
user's CLI sign-in. M365/WorkIQ sign-in is separate from Azure sign-in.

The bundled setup uses a user identity. The helper never runs `az login`,
bootstraps a service principal, selects a managed identity or reads application
credentials. Azure CLI supports other identity sign-ins, but this plugin
does not supply or verify their host setup. Do not treat them as automatic
fallbacks or infer support from a managed-identity-enabled host. See
[Azure CLI sign-in options](https://learn.microsoft.com/cli/azure/authenticate-azure-cli).

The CLI can use a cached access token or refresh it using its existing session.
MFA or Conditional Access can require a new user sign-in; the helper cannot
repair that during an unattended run. Missing settings/CLI/sign-in, token-tenant
mismatch and HTTP 401/403 leave audio `blocked`; other synthesis errors record
`failed`. Neither causes an automatic retry, consent change or key fallback.
The helper does not query RBAC or custom-domain configuration before synthesis.
The host must permit the helper's one CLI token command and its one regional
HTTPS POST. The POST has a 60-second timeout; the CLI command has no explicit
wrapper timeout. No other network permission is added.

Default behavior with an older config: podcast enabled, local transcript and
model-written SSML created, audio explicitly blocked until processing approval is set. Because
the podcast is one of the run's three outcomes, a blocked podcast marks each run
`PARTIAL` until approval, Speech settings and the Azure CLI sign-in are in
place. Setting `enabled: false` is an explicit opt-out to text-only delivery.
Dry runs never call the Azure CLI or Speech, even when settings, sign-in and
approval exist.

All hosts sharing DATA share the same state and lock; activate only one
schedule. Different DATA directories give independent state and can create
duplicate To Do tasks if scheduled together. Keep the existing private folder
outside any repository. Copilot runners must have local OneDrive access if
they reuse the same `onedrive_web_folder` mapping and web links.

## Evidence and runtime verification

The plugin contains a shared local runner and entry prompts,
not captured successful runs on any host. Offline checks cover the prompt
wiring, JSON shape, config validator, delivery record helper, config canvas and audio
helpers using synthetic data, a mocked Azure CLI and mocked HTTP. They do not
establish host scheduling, M365 or Azure sign-in, RBAC, permissions, Teams
self-chat tools, plugin canvas discovery, live model-written SSML, speech
quality or OneDrive sync.

At setup, check each host separately: tools and the user-selected WorkIQ connection, the separate
To Do desktop/browser account selection, list/virtualized traversal, runner environment, local
files, scheduler/timezone, and a user-authorized dry run.
Include a cold-start check with no browser connection: verify a permitted
launch and account check, or an explicit blocked To Do outcome without writes.
Confirm the fully read task count matches each list/status total. Unknown
dates must stay distinct from confirmed absence without reducing coverage.
Confirm no To Do writes, Teams send, Azure CLI token command or Speech request in dry-run mode. A real synthesis
and listening check requires separate authorization for private content and
Azure usage. Do not claim runtime compatibility from a product name alone.
