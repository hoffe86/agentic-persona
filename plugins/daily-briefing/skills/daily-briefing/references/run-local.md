# Daily Briefing - local runner

Run the four-phase Daily Briefing, including its German podcast, in a local
Copilot desktop app session or a local GitHub Copilot CLI or IDE agent
session.

## Host differences

| Host | Rule |
|---|---|
| Copilot desktop | An existing local session of the desktop app. Do not create another session. |
| GitHub Copilot | A local CLI or IDE agent session with file and shell access. Never a GitHub-hosted coding agent or Actions; never publish files, source material or credentials to GitHub. |

## Bindings and preflight

1. Use the `daily-briefing` skill's harness-provided base directory as SKILL.
   Derive RULES as `SKILL\references`.
   Require explicit absolute DATA, the private local folder with `config.json`,
   from the invocation. DATA must already exist. Phase 4 creates only the
   configured `local_output_folder` and its `<run_id>/` subfolder, or
   `DATA/Briefings/<run_id>/` when the setting is omitted;
   it does not configure OneDrive or prove sync. Use the actual absolute
   path without symlink/junction ancestors on Windows or macOS.
   If a binding is missing,
   stop with the missing prerequisite. Do not search other plugin copies,
   checkouts or user folders.
2. Read `shared-rules.md` and `todo-browser.md` in RULES. Read `config.json`
   from DATA. Do not print its contents.
3. Discover the session's connected tool schemas. Map the logical operations
   in the phase files to them:
   - Non-To-Do sources: as the source-research skill and its provider
     reference define. Use only paging parameters declared by the connected
     schema. A partial page is never a complete list. Prefer returned deep
     links; never infer a URL from an unverified ID format.
   - Read-only WorkIQ ask: a connected read-only ask tool or the configured
     local WorkIQ command. Never assume a profile-local CLI path.
   - To Do: only `todo-browser.md`.
   Do not manufacture parameters, fields, links or tenant identity.
4. Use the user-selected authenticated WorkIQ connection. The user maintains
   the correct tenant; missing tenant metadata does not block the run.
   Obtain the exact signed-in account identifier from supported metadata for
   To Do matching. Keep actual authentication failures and access denials.
   To Do automatically selects an existing exact matching account under
   `todo-browser.md`, preferring the installed desktop app, then the browser.
   If the browser needs sign-in, attempt the bounded WorkIQ-account sign-in
   flow and request user help when it cannot complete. A disconnected browser
   follows the UI contract's bounded supported launch/readiness check; an
   unattended run reports unresolved startup or approval prerequisites without
   waiting and keeps task writes blocked. Do not repair the WorkIQ
   connection, change settings, create or change a schedule or broaden permissions.
5. Require local file reads/writes, PowerShell and Python. Missing To Do
   prerequisites block To Do; other source gaps follow the shared rules.
6. Use one runner at a time for a shared DATA directory. Honor `lock.json`,
   `current-run.json`, run modes and skip status lines across all hosts.
   Do not start a parallel agenda or podcast job.

## Execute

Read each phase file completely just before running it, in this order:

1. `phase-1-collect.md`
2. `phase-2-classify.md`
3. `phase-3-persist-tasks.md`
4. `phase-4-publish-briefing.md`, `briefing-template.md` and, when Teams
   delivery is enabled, `teams-delivery.md`

Exchange data only through the defined files. Keep each phase's one-line
status locally as control flow; do not use prior chat content as source data.
Phase 4 runs after a failed phase, but an active-run lock means no files may
be touched. Compaction between completed phases is optional; it never
replaces reading their persisted inputs.

The final response is phase 4's outcome summary. Return it in the current
session. The only permitted Teams post is the opt-in self-chat delivery or an
explicitly configured chat/channel delivery in
`teams-delivery.md`. Never call upload, publish-to-GitHub or
automation-management tools.
