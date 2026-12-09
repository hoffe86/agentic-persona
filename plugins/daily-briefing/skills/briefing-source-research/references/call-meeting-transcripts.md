# Call and meeting transcript research

Read-only. This category uses only transcripts and recaps that the provider
already holds. It never starts, records, transcribes, joins or summarizes a
call through a new service.

## Kinds of evidence

| Kind | Meaning | Usable as |
|---|---|---|
| Meeting | A calendar-backed online meeting. | Context and attendee list. |
| Call | An ad-hoc or 1:1 call without a calendar item. | Context only when the provider exposes it. |
| Recording | A media file. | Never read or processed. Mention only that it exists. |
| Recap | Provider-generated notes or summary. | Context; never quoted as the user's own words. |
| Verbatim transcript | Speaker-attributed segments. | The only source of `user_words` from meetings. |

## Procedure

1. List meetings from the window start to now. The meetings window is never
   older than 7 days, so a late transcript is rechecked on the following runs
   within those 7 days.
2. For each meeting that has ended, list its transcripts. If one exists, read
   it in segments and follow the continuation index to the end.
3. Keep only the user's segments plus the 2 segments before each of them.
4. Speaker certainty: when segments have no speaker names, or the user's
   identity cannot be matched to a speaker, do not use the transcript. Record a
   gap (`incomplete`, reason `speaker_uncertain`).

## Late transcripts and cursors

A meeting that has ended without a published transcript is `missing`, not
`empty`. Report it in `pending_transcripts` with the meeting ID and end time.
The caller then retains the `meetings` cursor at the earliest pending meeting
end, so the next run looks again. After 7 days the meeting leaves the window and
the gap is reported once as expired.

Coverage unit: `meetings`, plus one entry per meeting with a pending,
uncertain or capped transcript.
