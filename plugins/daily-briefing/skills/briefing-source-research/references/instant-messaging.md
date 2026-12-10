# Instant messaging research

Read-only. Microsoft Teams chats and channels in the user-selected Microsoft
connection are the implemented sources. The user maintains the correct tenant.

## Chats

1. List chats with their last message preview, newest first. Page until the
   last message is older than the window start.
2. When available, compare the tenant ID in the chat web URL with the source
   filter from the request. Skip explicit mismatches and count them in
   `scope_skips.other_tenant`. Missing tenant metadata alone does not block reads.
3. For each chat with activity in the window, list messages modified after
   `since`, newest first, and page to the end. This also finds edited messages.
4. When a message of the user answers a request, read up to 10 earlier
   messages for context.
5. Done checks: for each open item the caller passes from a chat, read the new
   messages of that chat.

Coverage unit: `teams_chats`.

## Channels

1. Teams to scan: the configured team names and the team names that match the
   configured engagement pattern. Skip archived teams and explicit source
   tenant mismatches when metadata is available.
2. For each team, list channels; for each channel, list posts with replies.
   Keep posts and replies written or changed in the window. Stop paging after
   3 posts in a row that are older than the window start and have no newer reply.
3. Optional mention sweep (when enabled): ask the provider's read-only
   question tool once for channel posts and replies since `since`, in teams
   outside the scanned list, that @mention the user or reply to the user's
   post. Ask for team, channel, author, date, text and link. The answer is best
   effort; record it as `incomplete` when the tool cannot prove completeness.

Coverage unit: `teams_channels`.

## Links

Use the returned message link. Without one, apply only a provider link rule
that matches the ID format.
