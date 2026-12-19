# Chance to Win — Phase 3 review checkpoint

Local implementation, December 19, 2026. Includes the Phase 1 data research and Phase 2 engine. No production deployment or database writes.

## Production integration

The authorized contest implications read model is the single entry point. It validates the active Group, contest, requested entrant, effective lock and complete frozen cohort before requesting public team ratings or evaluating probabilities. Both Insights perspectives and Game Center use the same weighted path engine and rating cache. Games to Watch and subject-list-only requests bypass probability loading. No mutable master picks are used for Group forecasts.

The CFBD football team IDs are matched to the existing ESPN team IDs and checked against the school name after the established nickname normalization. Only explicitly matching identities are mapped; missing required ratings make the forecast unavailable. All 12 current CFP field identities matched the cached provider FBS directory. Teams already out of the tournament do not need ratings to calculate legal remaining outcomes.

The API returns model version, ratings retrieval timestamp and official-result version (including score corrections). It returns only estimates and the authorized frozen bracket display identities. Raw ratings, provider key and scoring histories stay server-side. Group-wide forecasts are absent before lock and during pending frozen snapshots. A forecast failure falls back to the existing Insights and Game Center without percentages.

The live scoreboard's official-result fingerprint invalidates the Game Center request as soon as a refreshed authoritative result or score correction arrives. Conditional estimates are shown only for unconfirmed matchups; after official final the current forecast is shown without obsolete alternate probabilities. User-facing text labels team-rating estimates explicitly, including during live play.

## Presentation

- Competition Insights begins with Chance to Win, using expected fractional first-place share for the interactive donut and sorted compact rows. Every entry appears in the list, including mathematically eliminated brackets. The chart features the viewer's own primary bracket by default, then their managed bracket if applicable, then the leading expected share. Pie segments and row summaries select the displayed bracket. Stable colors are assigned from the frozen entry-ID ordering.
- Row details show outright wins, shared first, first or shared, and expected share, with existing elimination evidence, necessary winners and example paths. Meaningful positive conditional changes can provide additional rooting context.
- By Participant shows the literal estimated chance of first or shared first in the established summary, with an outright/shared breakdown where applicable.
- Game Center shows the same literal winning chance and conditional changes within existing outcome cards. No historical percentage-point comparison is manufactured.
- The development simulator has an eleven-entry scenario and uses the same production components. The detailed Phase 2 diagnostic preview remains available for inspecting legal path counts and comparable fictional result changes.

## Configuration and operation

Set `CFBD_API_KEY` in the Vercel **Production** environment before deploying the approved feature. Use a server-only variable without a NEXT_PUBLIC prefix. The local developer key already works. No database migration or new external persistence service is required.

The existing Next.js Data Cache is keyed by sport, season and model version with a 24-hour refresh interval. The weighted engine rejects snapshots older than 36 hours. The public data acquisition is on demand on the first eligible read, with cached reuse thereafter; no individual view, Group or entrant triggers its own rating refresh. The application recalculates the lightweight Group probability calculation against the current official results rather than persisting private cohort data. Request failures return an unavailable state until the cache refreshes. Vercel's actual cache reuse should be confirmed during the first post-release review. Daily football refresh requires three provider requests, well within the free quota.

Official game outcomes condition the existing rating snapshot immediately. The snapshot may be refreshed on the following daily cache cycle; these are two different causes of probability movement.

## Future history strategy

Store an append-only forecast snapshot per contest and event, using stable entry IDs, a digest of the frozen cohort/rules, topology version, official winner/score fingerprint, model version, rating snapshot ID/content hash and timestamps. Persist the three raw probability measures and an event reason. Keep public rating inputs separately from private contest forecasts so two Groups can share the same rating version.

- On an official result or correction, recompute against the previous comparable rating snapshot and record the official-result change. Exclude provider-only finals and scoring-recovery marker changes from the historical result fingerprint.
- On a rating refresh, recompute against the same official-result fingerprint and record the model-input change. Skip unchanged input content.
- When both change together, archive the needed input versions and compute an intermediate comparable estimate if attribution is desired. Otherwise label the combined change; never infer a previous percentage from current data.
- Include the model version in every record. A model update may require a separate series or an explicitly labeled discontinuity.

This work deliberately adds no persistence for historical probabilities. The result and model snapshot identifiers in the current read model support this later without changing the ranking/traversal engine.

## Verification

The isolated server fixture checks authorization, no provider calls before lock/pending snapshots, matching Group/participant/game estimates and rating snapshots, provider-cache reuse in the test harness, and fresh conditional calculations after the official result. The full current CFP school/ID crosswalk matched 12/12 public provider field participants.

Browser checks exercise the actual chart/participant/Game Center components in the simulator at 320, 390 and 1024 px, including row and chart focus, tap/click and keyboard interaction, official result updates, missing/stale ratings and pre-lock privacy. The production-route fixture verifies navigation and the original 71 px visible mobile bar with the chart present. No shared navigation CSS or other sports changed.

The Phase 2 measured weighted calculation times remain applicable (20–37 ms for 11 CFP entries across all 2,048 paths with four game conditionals), with small additional presentation overhead. No March Madness simulation is included.
