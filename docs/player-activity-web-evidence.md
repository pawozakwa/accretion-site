# Public regional activity — local implementation

This document supersedes the former detailed web Flight Board report. Scope is only /home/claw/projects/accretion-site on existing branch daedalus/player-activity-web. No commit, push, deploy, Unity, API production traffic, Discord posts or credentials used.

## Contract and release gate

- /home/claw/projects/accretion-site/public/play now shows only current aggregated network-region pilot counts, freshness, Discord links and joining instructions. Network region is explicitly not geographic location. No totals, mode breakdown, compatibility selector, room counts, record, history, recommendations or individual identities remain in the public activity client or markup.
- /home/claw/projects/accretion-site/public/assets/player-activity.js accepts exactly {schema_version:1,as_of:ISO,quality:complete|partial|unavailable,regions:[{region,pilots}]}. Both object levels reject extra fields. Counts must be nonnegative safe integers; duplicate region codes, malformed data and future timestamps fail closed. No client-side total or inference is calculated.
- The sole fetch is GET https://api.accretionvr.com/v1/public/population, without query parameters, bearer, cookies or referrer; redirects are rejected. There are no filters, stored profiles or authenticated API calls.
- Production stays OFF: public/play contains data-population-enabled="false". The script returns before fetch, timers or refresh listeners. No URL parameter enables it. Browser tests change only their loopback HTML response to exercise fixtures; no mock data is shipped as live.
- Partial coverage is labelled; absent regions are unknown. Empty data, errors, invalid payloads and declared unavailable never display zero. Only an explicit measured regional zero displays zero. At >120 seconds counts disappear as delayed; at >300 seconds they are unavailable. Repeated HTTP success cannot reset as_of age.
- /home/claw/projects/accretion-site/public/assets/player-activity.css provides responsive regional cards, readable label/count pairs, visible keyboard focus and large controls. Asset version is now v=2; existing revalidation/security headers remain.
- /home/claw/projects/accretion-site/public/discord retains the invite and direct looking-for-a-party link, no script/login embed or activity data. It links to regional activity rather than a detailed board.

## Executed local checks

Commands (run from /home/claw/projects/accretion-site):

    node /home/claw/projects/accretion-site/tools/check-player-activity.cjs
    npm test --prefix /home/claw/projects/accretion-site
    node --check /home/claw/projects/accretion-site/public/assets/player-activity.js
    node --check /home/claw/projects/accretion-site/tools/check-player-activity.cjs
    git diff --check

Local Playwright/Chromium runs passed. Coverage: default OFF produces zero API requests even after three simulated minutes; exact GET without filters/auth; accessible network-region label and pilot count; explicit zero, unknown, partial, unavailable, malformed and extra-field rejection; stale timestamp aging; failures/timeouts; visibility-paused polling and resume; no-JS links; served /play and /discord return 200 without redirects; canonical hrefs read from the browser DOM equal https://accretionvr.com/play and https://accretionvr.com/discord at 1440/390/320 px; no horizontal overflow; keyboard skip link; invite/channel links; asset revalidation. Fixtures are synthetic and intercepted; these are not live-count or production-CORS results. The assertion total can vary with timer-driven requests, each of which is checked.

Existing npm test is the activity test, not a separate suite. No check-landing.cjs or check-cached-upgrade.cjs is present. Tracked diff is empty for functions/, public/privacy, public/terms, public/support, public/_redirects, wrangler.toml and package-lock.json. No new dependencies. No claim of visual screenshot review for this revision.

## Real-world prerequisites — BLOCKED / not verified here

1. Backend owner must implement and verify the strict public allowlist server-side, unfiltered regional aggregation from observed network connections, correct quality/as_of and unknown semantics. Client rejection cannot prevent a server from leaking extra fields over the wire.
2. API CORS must allow only the approved canonical site https://accretionvr.com, not wildcard, reflected arbitrary origins or credentialed access. Test approved and denied origins against the real service before enabling. Site CSP is not API CORS; changing site _headers cannot enforce the remote API policy.
3. Detailed flight board counts and record must stay behind verified game bearer; reports and pseudonyms stay private. Their authorization and all Discord bot behavior are outside this site-only change and have not been verified or changed.
4. Verify actual TLS, authoritative ingest/coverage, privacy approval, region-code limits (client accepts lowercase network codes up to 16 characters, at most 100 unique rows), Cloudflare extensionless routing/CDN upgrades and existing Functions in an explicitly authorized integration environment. The local server only simulates Pages headers.
5. Real Discord membership/link handoff and Quest game joining require device/account tests. No confirmation of joining or playtest access is inferred from clicks.
6. Only after these gates and explicit activation approval should data-population-enabled be changed. Production remains off; nothing published.