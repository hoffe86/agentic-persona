# Entity rules

Mark up each entity where it appears. The text inside the element stays exactly
as the transcript writes it. A reading that differs from the written text goes
into `sub alias`.

| Entity | Transcript | SSML |
|---|---|---|
| Full date | `08.12.2026` | `<say-as interpret-as="date" format="dmy">08.12.2026</say-as>` |
| Day and month | `24.12.` | `say-as date dm` |
| Year | `2026` | `say-as date y` |
| Date with month name | `8. Dezember 2026` | plain text; Speech reads it naturally |
| Time | `09:30` (followed by `Uhr`) | `<say-as interpret-as="time" format="hms24">09:30</say-as> Uhr` |
| Time range | `09:00-10:30 Uhr` | `<sub alias="neun bis zehn Uhr dreißig">09:00-10:30 Uhr</sub>` |
| Duration | `90 Min.`, `1 Std.` | `<sub alias="neunzig Minuten">90 Min.</sub>` |
| Cardinal | `1.250`, `1,5` | `say-as cardinal` |
| Ordinal | `3.` before a noun | `say-as ordinal` |
| Percent | `20 %`, `+3,5 %` | `<sub alias="plus drei Komma fünf Prozent">+3,5 %</sub>` |
| Currency | `1.200 EUR`, `1,5 Mio. €` | `<sub alias="eineinhalb Millionen Euro">1,5 Mio. €</sub>` |
| Range | `5-10`, `10-12 Uhr` | `<sub alias="fünf bis zehn">5-10</sub>` |
| Version | `2.4.1` | `<sub alias="zwei Punkt vier Punkt eins">2.4.1</sub>` |
| Quarter, calendar week | `Q3`, `KW 50` | `<sub alias="drittes Quartal">Q3</sub>` |
| Phone number | `+49 89 1234567` | `say-as telephone` |
| ID with letters | `INC0012345`, `PRJ-1042` | `say-as characters` |
| Digit string | `4711`, `0049` | `say-as number_digit` |
| Acronym spoken as letters | `KI`, `PR` | `say-as characters` |
| Acronym or product with a reading | `M365` | `sub alias` from the lexicon |
| English term | `Pull Request`, `Teams` | multilingual voice: `<lang xml:lang="en-US">…</lang>`; other voices: lexicon `sub alias` |
| Unknown foreign term | any | multilingual voice: `lang`; other voices: plain text |
| Pronunciation fix | tested IPA | `<phoneme alphabet="ipa" ph="…">…</phoneme>` |

## German specifics

- German has no `say-as duration` or `currency` in Azure Speech: use `sub`.
- Dates use only `dmy`, `dm` and `y`; times use only `hms24`.
- The comma is the decimal separator, the dot the thousands separator.
- Aliases are plain German words, at most 120 characters, without markup,
  links or content that is not already in the written text.

## Lexicon

[`lexicon.de-DE.json`](lexicon.de-DE.json) lists bundled readings. Each entry
has one treatment: `alias` (use `sub`), `lang` with an `alias` fallback for
non-multilingual voices, `ph` (use `phoneme`), or `spell: true` (use
`say-as characters`). Prefer the lexicon over improvising a reading.
