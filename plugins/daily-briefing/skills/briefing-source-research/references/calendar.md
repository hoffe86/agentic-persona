# Calendar research

Read-only. Calendar is not cursor-based: the caller passes an absolute range
(for the briefing: today minus `scan.calendar_back_days` to today plus
`scan.calendar_ahead_days`; for the agenda: today or the work week).

1. List events in the range and page until the provider shows the end.
2. Keep per event: ID, subject, start, end, organizer, show-as, all-day,
   cancelled, location or online meeting, series ID and attendee count. Keep the
   preview text only for events of today and only when the caller asks for it.
3. Response semantics depend on the provider. When the user's response is not
   returned, follow the provider rule (Microsoft 365: a non-cancelled event
   shown as busy, out of office or working elsewhere counts as accepted;
   tentative or free with the user as attendee counts as not answered).
4. `ooo_days`: days with an all-day out-of-office block, or an out-of-office
   block for the full working day.
5. Build no calendar links. Show calendar items without a link unless the
   provider returns one.

Coverage unit: `calendar` for the whole range. A failed page makes it
`incomplete`; a refused call makes it `denied`.
