# Draft only — public regional activity privacy wording

NOT APPROVED. NOT PUBLIC COPY. Existing public privacy, terms, support, voice and deletion commitments are unchanged. This draft supersedes the former compatibility-filter Flight Board wording.

## Proposed wording for owner/legal review

When public reporting is enabled, the activity page requests current aggregated pilot counts by observed multiplayer network region from ACCRETION's first-party public API. A network region does not establish a pilot's geographic location. The public response contains only schema version, measurement timestamp, quality and regional pilot counts. No public filters, global totals, mode breakdowns, room details, records, histories, recommendations, reports, pseudonyms or individual identities are provided. Unknown, incomplete and delayed observations are labelled; missing observations are not replaced with zero.

No account login, bearer, browser profile storage or third-party analytics tracker is used by this page. Hosting/security logs may still be generated. Discord links open Discord under its own terms; login is not embedded and invitation acceptance is not tracked. Production regional fetching is currently disabled.

## Unresolved before any legal update / release

- Verify backend allowlisting, network-region aggregation and anti-inference policy, including quality and missing-data semantics.
- Keep detailed board counts and record game-only under verified bearer, reports/pseudonyms private. Pseudonymous reports remain personal data; they must not be described as anonymous public statistics.
- Establish actual collection purposes, legal basis, eligibility/age rules, processors/locations, retention, withdrawal/deletion and exercised rights. No proposed retention duration is a deployed promise.
- Verify Meta disclosures and actual production configuration. Site-only local tests do not establish service authorization or privacy compliance.
- Confirm API CORS allows only the approved site before public activation.

No release or legal approval is implied by these local changes.