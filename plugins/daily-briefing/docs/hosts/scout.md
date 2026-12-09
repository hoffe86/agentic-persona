# Scout host

Use [automation.json](../../adapters/scout/automation.json), a native four-step
Scout template. Do not import it into another harness. Each step reads the
[Scout runtime rules](../../skills/daily-briefing/references/hosts/scout.md),
the shared rules and its phase file. This page covers setup only.

## Setup

1. Replace `<PLUGIN_ROOT>` (the installed plugin directory) and `<DATA>` (the
   private data folder outside any repository) in every step.
2. Create `config.json` in DATA with the [configuration reference](../configuration.md),
   the validator or the optional config canvas. The template is not a config
   template.
3. For audio, follow [podcast setup](README.md#podcast-setup). Give the
   runner's Azure CLI identity `Cognitive Services Speech User` on the
   approved Speech resource.
4. Prepare the To Do browser as [browser setup](README.md#to-do-browser-setup)
   describes. The template leaves the Playwright server disabled, registers no
   browser plugin and grants no origin access. A headless or scheduled Scout
   process may not share the user's browser context.
5. The template ships disabled with a placeholder schedule. Choose and enable
   the schedule, and verify the host timezone against `config.timezone`.

Scout's native `teamsNotify` relay delivers phase 4's outcome summary. To Do
WorkIQ permissions and write or management tools stay disabled in the template.
