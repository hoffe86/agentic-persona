# SSML generation

The model that runs the briefing in Copilot desktop or the GitHub Copilot
agent writes the podcast SSML itself. This reference of the
[podcast skill](../SKILL.md) is its instruction set. No template, regex
converter, extra model API, key or Azure inference resource is involved.
Deterministic code only checks the model output.

## Contract

- **Input:** the filtered spoken transcript `<publication run folder>/<stem>.podcast.md`
  written by the [podcast skill](../SKILL.md), and the
  configured voice (`BRIEFING_VOICE`, default `de-DE-ConradNeural`).
- **Output:** `runs/<run_id>/04-podcast.attempt-1.ssml` and, only after a
  rejection, `04-podcast.attempt-2.ssml`. The publish helper copies the
  accepted attempt beside the report as `<stem>.podcast.ssml`.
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
5. Save the attempt file and validate it (next section).

## Guardrail and retry

```powershell
& "$SKILL\scripts\Test-BriefingSsmlFile.ps1" `
    -SsmlPath "$DATA\runs\$runId\04-podcast.attempt-1.ssml" `
    -TranscriptPath (Join-Path $publication "$stem.podcast.md") -DataPath $DATA
```

`$publication` is the absolute run folder returned by `prepare-publication.ps1`;
it is not derived from DATA when `local_output_folder` is set.

The script prints `{"valid":…,"errors":[{"code","detail"}]}` and exits `0`
when valid, `2` when invalid. Errors hold fixed codes and positions only,
never content. It checks:

- well-formed XML without DTD, comments or processing instructions;
- only the elements and attributes of the configured voice profile;
- transcript fidelity per paragraph;
- no raw markup, entity syntax, URL or mail address in text or attributes;
- no passage of a labelled or unknown-sensitivity signal from the current run
  (`01-collect.json`) in the spoken text or any alias.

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

## Validation

Offline fixture tests cover accepted and rejected samples for each entity type:

```powershell
pwsh -NoProfile -File tests\test-ssml.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\test-ssml.ps1
```

The tests do not judge live model output or Azure pronunciation. Listen to a
sample after lexicon or voice changes.
