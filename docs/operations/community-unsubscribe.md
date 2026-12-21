# Community email preferences

The registration form records consent for community mail. The unsubscribe route updates the existing scoped community_participants subscription fields. It never deletes a member or changes permissions. No schema migration is needed.

Configure COMMUNITY_UNSUBSCRIBE_KEY as 32 random bytes encoded as 64 hexadecimal characters. Keep separate production and development keys. The production weekly sender and site share the production value through private service configuration. Retain access to existing link keys before any rotation. Use the canonical production NEXT_PUBLIC_SITE_URL and keep RESEND_API_KEY server-side with contact read access. Never log unsubscribe URLs or exclusion credentials.

Deploy the routes before enabling Nori. Verify the confirmation form with a synthetic address. Check that a mail scanner GET has no effect, a one-click POST succeeds without cookies, and a repeated POST is harmless. Test the active subscription filter and historical Resend exclusions. The exclusions endpoint returns time-specific tags and no addresses. A provider error blocks the weekly sender.

Transactional messages expose the community opt-out while preserving requested security and service mail. Static Supabase Auth and import templates provide a monitored admin mailbox fallback. Process these requests by stopping the relevant subscription without deleting the participant. Sync hosted templates separately. If using a provider-hosted template, render the UNSUBSCRIBE_URL variable as a visible link before enabling it. Keep the unsubscribe endpoint available if the sender is paused.
