# Voice profiles

`Test-BriefingSsmlCandidate` derives the allowed elements from the single
`voice` element. Model output must pass it before it is published, and
`synthesize.ps1` checks the structure again before a Speech request.

| Profile | Voices | Allowed elements |
|---|---|---|
| German neural | `de-DE-<Name>Neural`, for example `de-DE-ConradNeural`, `de-DE-KatjaNeural` | `speak`, `voice`, `prosody`, `p`, `break`, `say-as`, `sub`, `phoneme` |
| German multilingual | `de-DE-<Name>MultilingualNeural`, for example `de-DE-SeraphinaMultilingualNeural` | the above plus `lang` |

## Structure and attributes

| Element | Parent | Attributes and values |
|---|---|---|
| `speak` | root | `version="1.0"`, `xml:lang="de-DE"`, SSML namespace |
| `voice` | `speak`, exactly one | `name` matching a profile |
| `prosody` | `voice` | `rate`: `x-slow`, `slow`, `medium`, `fast` or `-30%` to `+30%` |
| `p`, `break` | `prosody` | `break time` up to `3000ms` |
| `say-as` | `p` | `interpret-as` `date` (`dmy`, `dm`, `y`), `time` (`hms24`), `cardinal`, `ordinal`, `number_digit`, `characters`, `telephone` |
| `sub` | `p` | `alias` required |
| `phoneme` | `p` | `alphabet="ipa"`, `ph` required |
| `lang` | `p`, multilingual only | `xml:lang` as `xx-XX`, not `de-DE` |

Inline elements hold text only and cannot nest. Comments, processing
instructions, DTDs and external entities are rejected.

## Not allowed

- `audio` and `lexicon`: external resources.
- `emphasis`, `mstts:*` styles and voice switches: not supported by every
  German voice; plain prosody keeps all voices equivalent.
- `lang` on non-multilingual voices: use the lexicon `sub alias` instead.
