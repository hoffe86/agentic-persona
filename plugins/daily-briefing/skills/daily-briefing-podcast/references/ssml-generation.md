# SSML generation

The model that runs the briefing in Copilot desktop or the GitHub Copilot
agent writes the podcast SSML itself. This reference of the
[podcast skill](../SKILL.md) is its instruction set. No template, regex
converter, extra model API, key or Azure inference resource is involved.
Deterministic code only checks the model output.

## Spoken German

- Address the user as "Du". Use short, natural German sentences.
- Open with the local date and the information cutoff. Say when coverage is
  partial. Do not call older carried items "new" or a source gap "no updates".
- Start with TL;DR priorities: urgent or overdue personal actions and deadlines.
  Then cover today's key meetings and preparation, waiting approvals, unanswered
  asks and decisions. Include relevant org updates already selected by the
  briefing; keep its limits (at most five per organisation). Mention the week
  ahead on Mondays when supplied. Deduplicate topics across sections.
- Preserve concrete dates, times and uncertainty. Write dates, times, amounts
  and IDs in normal German notation (`08.12.2026`, `09:30 Uhr`, `1.234,50 €`);
  the SSML step marks them up as spoken entities.
  Say "the written briefing has the link", rather than reading URLs, IDs,
  checkbox markers or tables. Decisions remain for the user to answer in writing.
- Close with a short summary based only on the source priorities.
- Aim for 450-750 spoken words daily (up to 1200 weekly), but stay shorter when
  little changed. Never add filler or unsupported news to reach a duration.

Save exactly the filtered spoken words as `<stem>.podcast.md` in UTF-8:
plain paragraphs separated by blank lines, without headings, metadata or markup.

## Contract

- **Input:** the filtered spoken transcript `<stem>.podcast.md` and the
  configured voice (`BRIEFING_VOICE`, default `de-DE-ConradNeural`).
- **Output:** use the selected procedure's attempt paths. Only a validated
  attempt becomes `<stem>.podcast.ssml` beside the transcript.
- **Text fidelity:** the text inside each `p` equals one transcript paragraph,
  character for character after whitespace normalization. Markup only wraps
  the original words. Spoken expansions go into `sub alias`; the model never
  rewrites, adds or drops words.

## Writing the SSML

1. Read the transcript, the [entity rules](ssml/entity-rules.md), the
   [voice profile](ssml/voice-profiles.md) and the
   [lexicon](ssml/lexicon.de-DE.json).
2. Write one document: `speak` → one `voice` → one `prosody` → `p` per
   transcript paragraph, with `break` elements between paragraphs.
3. Mark up every entity in place: dates, times, durations, cardinal and
   ordinal numbers, percentages, currency, ranges, versions, phone numbers,
   IDs, acronyms and foreign terms. Follow the [examples](ssml/examples.md).
4. Escape `&`, `<` and `>` in text and `"` in attributes. Never copy markup,
   HTML, links or mail addresses from any source; the transcript has none.
5. Save the attempt file and run the selected procedure's guardrail command.

## Guardrail and retry

The script prints `{"valid":…,"errors":[{"code","detail"}]}` and exits `0`
when valid, `2` when invalid. Errors hold fixed codes and positions only,
never content. It checks:

- well-formed XML without DTD, comments or processing instructions;
- only the elements and attributes of the configured voice profile;
- transcript fidelity per paragraph;
- no raw markup, entity syntax, URL or mail address in text or attributes;
- in automation, no passage of a labelled or unknown-sensitivity signal from
  the current run (`01-collect.json`) in the spoken text or any alias.

On exit `2`, write `attempt-2.ssml` once, fixing the reported codes, and
validate again. If the second attempt fails, stop. The podcast step then
records `failed` with the error codes. There is no third attempt and no
plain-text fallback. `publish-podcast.ps1` re-runs the same check before any
Speech request, and `synthesize.ps1` checks the structure again.

| Code | Fix |
|---|---|
| `xml_malformed`, `root_invalid`, `voice_count`, `structure_invalid`, `text_outside_paragraph` | Rebuild the document skeleton. |
| `voice_invalid`, `voice_mismatch` | Use the configured voice name. |
| `element_not_allowed`, `attribute_not_allowed`, `node_not_allowed` | Use only the voice profile. |
| `say_as_invalid`, `break_invalid`, `prosody_rate_invalid`, `phoneme_invalid`, `lang_invalid`, `sub_alias_invalid` | Use the allowed values. |
| `transcript_mismatch` | Restore the original words; put readings in `sub alias`. |
| `raw_markup`, `link_present` | Remove markup and links; escape text. |
| `protected_content` | Return to the transcript step: the transcript must not contain the passage. |

## Automation

Use the actual Markdown briefing's `$stem` (including `.dry-run` or rerun
suffix) and `$publication`, the absolute folder from `prepare-publication.ps1`:
`config.local_output_folder/<run_id>/` or, when omitted, `DATA/Briefings/<run_id>/`.
The report phase prepares it. DATA must already exist. Keep attempts and
private records in `DATA/runs/<run_id>/`.

Validate each saved attempt with the current run's protected passages.
For the single permitted correction, change `attempt-1` to `attempt-2`:

```powershell
& "$SKILL\scripts\Test-BriefingSsmlFile.ps1" `
    -SsmlPath "$DATA\runs\$runId\04-podcast.attempt-1.ssml" `
    -TranscriptPath (Join-Path $publication "$stem.podcast.md") -DataPath $DATA
```

Follow phase 4. Invoke the wrapper once with the actual Markdown path:

```powershell
& "$SKILL\scripts\publish-podcast.ps1" -DataPath $DATA -BriefingPath $briefingPath
```

It rejects redirected ancestors, cross-run paths, repeated runs and existing
outputs. It reads the run and config, accepts only attempt 1 or attempt 2
after attempt 1, and rechecks the guardrail. Missing, extra or invalid attempts
record `failed` with available codes in `ssml_errors`. The wrapper publishes
valid SSML, synthesizes only when approved and not a dry run, and writes
`DATA/runs/<run_id>/04-podcast.json`. Output paths are absolute with a configured
root, otherwise DATA-relative `Briefings/<run_id>/<stem>.podcast.*`. Phase 4
reports missing execution permission as `blocked`; never bypass the host.

## Standalone

Use `BRIEFING_OUT_DIR` or `Join-Path $HOME "briefings"` with a local
`YYYY-MM-DD` subfolder as `$out`. Use `briefing-YYYY-MM-DD` as `$stem`,
adding `-HHmmss` if any output exists. Filter sensitive content at source;
do not read an unrelated automation run. Validate locally, substituting
`attempt-2` only for the permitted correction:

```powershell
& "$SKILL\scripts\Test-BriefingSsmlFile.ps1" `
    -SsmlPath "$out\$stem.podcast.attempt-1.ssml" `
    -TranscriptPath "$out\$stem.podcast.md"
```

Copy only the accepted attempt to `$out\$stem.podcast.ssml`. Stop here in
`dry_run`. Only with explicit processing approval, host permission, the
required Azure CLI sign-in and the resource settings from `podcast.speech`:

```powershell
& "$SKILL\scripts\synthesize.ps1" `
    -SsmlPath "$out\$stem.podcast.ssml" `
    -OutPath "$out\$stem.podcast.mp3" -SpeechApproved `
    -TenantId $tenantId -ResourceId $resourceId -Region $region
```

The helper checks the token tenant, rejects external SSML resources and
verifies MP3 data before replacing the output. Missing settings, CLI,
sign-in, tenant match or Speech access block audio with a fixed reason.

## Validation

Offline fixture tests cover accepted and rejected samples for each entity type:

```powershell
pwsh -NoProfile -File tests\test-ssml.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\test-ssml.ps1
```

The tests do not judge live model output or Azure pronunciation. Listen to a
sample after lexicon or voice changes.
