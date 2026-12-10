# Adding a provider

Microsoft 365 is the only implemented provider. Other meeting, chat or mail
systems (for example Zoom, Slack or Google Workspace) are not supported by
this plugin. No connector, recording or transcription service for them exists
here, and no category reference may assume one.

A new provider is a reference file in this folder plus tests. It is supported
only when all of these exist:

1. **Identity.** How the provider exposes the signed-in account, and who
   maintains the tenant or workspace selection. WorkIQ uses user-managed
   connection trust, not runtime tenant proof. Document source filtering
   against `config.microsoft_tenant_id` where metadata is available, or a new,
   explicitly configured scope rule. Configuration is not authentication proof.
   Customer systems and explicit other-tenant sources stay out of scope.
2. **Operation map.** For each category it serves, the logical operation, the
   actual connected tool and its paging contract.
3. **Evidence mapping.** How returned fields become the evidence shape of the
   category reference: IDs, timestamps, authors, returned links and
   sensitivity metadata. Missing fields stay missing.
4. **Coverage.** How the provider reports end of data, caps, refusals and
   unpublished items, so that `complete`, `empty`, `incomplete`, `denied` and
   `missing` stay distinct.
5. **Transcripts.** Only transcripts the provider already holds. Speaker
   attribution must be explicit; otherwise the transcript is a gap.
6. **Write tools.** None for research. A provider used for delivery documents
   its single write operation separately and keeps it opt-in.
7. **Tests.** Offline tests with synthetic data for the evidence mapping and
   the coverage states.

Until then, a category whose only source is an unsupported provider is
reported as `missing`.
