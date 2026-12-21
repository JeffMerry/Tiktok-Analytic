# RapidAPI / TikWM live staging review

Reviewed 16 December 2026 for the existing `tiktok-scraper7.p.rapidapi.com` integration and a private functional test of `jjayallday`. This records observed public terms and operational safeguards, not a legal opinion or production data licence.

## Sources and findings

- [RapidAPI Terms, updated 13 May 2026](https://rapidapi.com/page/terms): API-specific use and rights are agreed between consumer and provider. A marketplace subscription does not establish an unrestricted storage licence from RapidAPI.
- [Provider listing](https://rapidapi.com/tikwm-tikwm-default/api/tiktok-scraper7/details): TikWM offers user/post data and invites endpoint experimentation; it links to `tikwmapi.com` for its service. The listing did not expose a separate numerical retention rule in the inspected view.
- [TikWM API terms](https://tikwmapi.com/terms): programmatic service for registered users; use must stay within authorised scope, avoid infringement/unlawful use and third-party policy violations. The inspected terms specify no numerical retention period or explicit permission for indefinite historical storage.
- [RapidAPI provider pricing](https://rapidapi.com/tikwm-tikwm-default/api/tiktok-scraper7/pricing): plans have different quotas and overage arrangements. Public pricing is not evidence of the account's active plan or remaining quota. The signed-in subscription-specific agreement was not accessible in the research browser.
- [TikWM website privacy notice](https://www.tikwm.com/privacy.html) concerns the website and is not a licence for storing returned API statistics.

## Scope ruling

Proceed only with the user-authorised, existing-key functional test against the public channel, within the provider's documented API interface. The review does **not** approve production retention, redistribution, a new subscription, or other platform permissions. No agreement is accepted or account setting changed through the browser.

No provider retention duration is inferred. `retention_days=1` in the temporary local policy is an operator upper bound, not a provider-mandated or provider-granted duration. The stronger control for this experiment is immediate destruction of the newly owned disposable PostgreSQL cluster on handled completion/failure. No new API data is backed up. Retained evidence contains counts, booleans, HTTP status/quota metadata and parser field names, not returned statistics, captions, external IDs, images or response bodies.

## Open question for the provider

Before durable production storage, obtain the subscription-specific answer from the provider covering: internal channel analytics and historical snapshot storage; retention/deletion limits; permission for growth/engagement calculations; display or redistribution limits. The successful functional test does not resolve those unanswered licence questions.
