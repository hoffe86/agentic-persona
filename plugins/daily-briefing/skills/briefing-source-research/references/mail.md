# Mail research

Read-only. Logical operations use the provider's mapping; see
[Microsoft 365](providers/microsoft-365.md) for tool facts.

## Folders and tiers

1. List message rules. Use only enabled rules. Map each move-to and copy-to
   folder ID to its rule names.
2. List mail folders recursively. A recursive result can be capped: for each
   parent that has more children than the result shows, list its children
   until each rule target has a path. A missing path is a label gap only; scan
   the folder by its ID.
3. Give each folder one tier from the caller's `selection`. The first match wins:
   1. `excluded`: the name is in the excluded folder list.
   2. `notifications`: the path is in the notification folder list.
   3. `priority`: Inbox, Sent Items, a configured priority path (`/*` means all
      subfolders), or the target of a rule whose display name is a configured
      priority rule.
   4. `secondary`: all other rule targets, and other user folders with mail in
      the window.

## Messages

1. For each folder that is not excluded, list messages received in
   `[since, until)`, oldest first. Page until the provider shows the end; a
   partial page is never a complete folder.
2. Skip mail from configured excluded senders and count it in
   `scope_skips.excluded_senders`.
3. Full bodies count against `limits.max_bodies`. Read folders in this order:
   Sent Items, Inbox, other `priority`, then `secondary`; oldest first.
   - `priority`: every mail. Do not skip newsletters or digests; organisation
     mails often hide registration and survey deadlines.
   - Sent Items: every mail. Use only the new text above the first quoted
     header line.
   - `secondary`: only when the subject or preview contains a configured
     deadline keyword.
   - `notifications`: never. Use sender, subject and date.
4. When the budget runs out, stop. Mark each unfinished folder `incomplete`
   with `processed_until` = the received time of the last processed mail. The
   caller retains its cursor there.
5. For a reply or a sent mail, find the earlier mail of the thread when the
   request is needed: use a returned thread ID, else the provider's thread
   search fallback.
6. Done checks: when the caller passes open items that came from mail, search
   their threads for new mails since the window start.

## Sensitivity

Before quoting a mail, read its headers. A Confidential or Highly Confidential
label means `labelled`: keep only sender, date, a neutral title and the link.
Unreadable headers mean `unknown`: no quote. Preview-only mails never yield
copied preview text.

## Coverage unit

One record per folder: `mail:<folder path>`, with tier, rule names, items,
bodies read, state and `processed_until`. One failed folder is recorded and the
next folder continues.
