# Scout host rules

Runtime rules for the native Scout template. Every step reads this file.

1. Bindings: PLUGIN_ROOT and DATA come from the step prompt. RULES is
   `<PLUGIN_ROOT>\skills\daily-briefing\references`. `HOST_TEAMS_RELAY = on`.
   Keep the same bindings in all four steps. Never switch installations.
2. Before phase 1, use `m_m365_status` and supported account metadata to check
   connection availability and obtain the exact signed-in account identifier.
   The user maintains the correct WorkIQ tenant. Missing tenant metadata does
   not block collection or To Do account matching; actual authentication
   failures and access denials still block the affected work.
   `m_compact` is optional; it is not a phase prerequisite.
3. Non-To-Do sources use Scout's `workiq_*` tools as the
   [Microsoft 365 provider](../../../briefing-source-research/references/providers/microsoft-365.md)
   defines. A read-only WorkIQ ask may use only a local WorkIQ command that the
   user configured during setup.
4. To Do uses [todo-browser.md](../todo-browser.md): the browser plugin first,
   then Playwright tools with their own verified account. Scout's Microsoft 365
   session does not prove a browser sign-in. There is no WorkIQ To Do fallback.
   Never enable a server, change headless mode or sign in during a run.
5. Scout's native `teamsNotify` relay is the only Teams post. Plugin Teams
   delivery never posts here; it records the status that
   [teams-delivery.md](../teams-delivery.md) defines for a host relay.
6. Audio uses the runner's existing Azure CLI sign-in and the Speech User role.
   Scout's Microsoft 365 connection supplies no Azure token. No keys are read.
   A missing sign-in or access blocks audio without a login.
7. Use Scout's native file tools. Read a temporary result file only at a path
   that a tool returned. The shared write limits apply even when the host
   exposes more operations.
