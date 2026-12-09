# Examples

Accepted and rejected model output for the configured voice
`de-DE-ConradNeural` unless noted. The offline tests use the same cases.

## Accepted document

Transcript:

```text
Guten Morgen. Am 08.12.2026 um 09:30 Uhr startet das Review in Teams.

Der Pull Request für Version 2.4.1 braucht 90 Min. Budget: 1.200 EUR, plus 20 % im Q3.
```

SSML:

```xml
<speak version="1.0" xml:lang="de-DE" xmlns="http://www.w3.org/2001/10/synthesis">
  <voice name="de-DE-ConradNeural">
    <prosody rate="medium">
      <p>Guten Morgen. Am <say-as interpret-as="date" format="dmy">08.12.2026</say-as> um <say-as interpret-as="time" format="hms24">09:30</say-as> Uhr startet das Review in <sub alias="Tiems">Teams</sub>.</p>
      <break time="600ms"/>
      <p>Der <sub alias="Pull Rikwest">Pull Request</sub> für Version <sub alias="zwei Punkt vier Punkt eins">2.4.1</sub> braucht <sub alias="neunzig Minuten">90 Min.</sub> Budget: <sub alias="eintausendzweihundert Euro">1.200 EUR</sub>, plus <sub alias="zwanzig Prozent">20 %</sub> im <sub alias="dritten Quartal">Q3</sub>.</p>
    </prosody>
  </voice>
</speak>
```

With `de-DE-SeraphinaMultilingualNeural`, `<lang xml:lang="en-US">Teams</lang>`
and `<lang xml:lang="en-US">Pull Request</lang>` replace the two aliases.

## Rejected output

| Model output | Code |
|---|---|
| `Am vierzehnten März.` for `Am 14.03.2025.` | `transcript_mismatch` |
| `<say-as interpret-as="date" format="mdy">` | `say_as_invalid` |
| `<say-as interpret-as="duration">90 Min.</say-as>` | `say_as_invalid` |
| `<say-as interpret-as="currency">1.200 EUR</say-as>` | `say_as_invalid` |
| `<lang xml:lang="en-US">` with `de-DE-ConradNeural` | `element_not_allowed` |
| `<emphasis>`, `<audio>`, `<mstts:express-as>` | `element_not_allowed` |
| `<sub alias="https://…">` | `link_present` |
| `&lt;script&gt;` copied from a source | `raw_markup` |
| A labelled passage from the source, also inside an alias | `protected_content` |
| `<break time="5000ms"/>` | `break_invalid` |
| An added closing sentence | `transcript_mismatch` |
