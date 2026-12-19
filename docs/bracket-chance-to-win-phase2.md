# Chance to Win — Phase 2 engine checkpoint

Local implementation, December 19, 2026. The production Insights, leaderboard, Game Center, result sync and contest administration routes do not consume estimates in this phase.

## Model and legal tournament paths

- `lib/bracket/probabilityModel.ts` contains the Phase 1 coefficients for football and men's basketball, an explicit home/neutral venue input, and a versioned team-rating snapshot. CFP round-one hosting uses the verified higher seed; subsequent bowls and title game use neutral venues. Future tournament formats supply their own venue mapping.
- `lib/bracket/scenarioTraversal.ts` is the existing incremental legal winner/score traversal extracted from the mathematical scenario engine. Both mathematical and weighted analysis use it. Confirmed official winners contribute probability factor 1, and every hypothetical game branches according to its actual possible opponents. Missing required probability inputs make the estimate unavailable.
- `lib/bracket/competitionProbability.ts` accumulates outright-first, shared-first, first-or-shared, and expected fractional first-place share per frozen entry. It uses the canonical rank function for integer championship-score intervals separated by prediction midpoints; equal distances share rank. Conditional outcomes are available for determined, unfinished matchups. Expected shares sum to 1 within floating-point precision.
- Complete results with valid official championship totals use authoritative standings and need no forecasts. A completed championship without valid score evidence returns pending if a points tie could be affected by the tiebreaker. Missing predictions, zero predictions, and scores corrected without a winner change are covered.
- Mathematical elimination and clinching remain independent. The estimate never assigns mathematical status; the simulator gets those statuses from the existing exact engine. Small positive estimates remain positive. Score intervals above the largest prediction include the entire upper tail.

### Championship total distribution

The matchup mean uses the existing Phase 1 team scoring/defensive average method, with five prior games of shrinkage. The model approximates the pooled residual distribution with a smooth logistic distribution fitted to the historical 10th/90th percentiles, discretized to positive integer totals. This avoids zero mass for extreme but mathematically possible predictions. The score distribution depends on the hypothetical finalists; treating remaining winner and total uncertainty as conditionally independent given the finalists is the initial approximation.

Retesting this exact approximation with the archived Phase 1 sample:

| Neutral postseason held-out metric | Football | Men's basketball |
|---|---:|---:|
| Games | 82 | 173 |
| Historical unconditional distribution CRPS | 10.14 | 11.52 |
| Smoothed matchup-dependent distribution CRPS | 10.02 | 9.22 |
| Nominal 80% prediction interval coverage | 79.3% | 87.3% |

Lower CRPS indicates a better probabilistic score forecast. Football accuracy is modest and title-specific data is sparse. These are estimated score distributions, with a wide uncertainty interval.

## Provider and caching

The server-only adapter in `lib/bracket/probabilityProvider.server.ts` uses `CFBD_API_KEY` with the existing local environment configuration. It returns a normalized sport/season rating snapshot plus provider identities, and team scoring aggregates. It does not expose the raw responses or key to the client. Identity mapping requires an explicit verified crosswalk; the simulator never imports this adapter.

- Model version: `cfbd-elo-2026-12-v1`. Snapshot `observedAt` is retrieval time; it does not imply the underlying rating publisher supplies an exact update timestamp.
- One Next.js Data Cache record per sport and season, shared across Groups, with a 24-hour revalidation interval. The consumer rejects snapshots older than 36 hours or from another model version. All requests inside the cached acquisition are uncached to make the snapshot cohesive.
- football: three requests per refresh (ratings, team directory, completed game history).
- basketball: ratings, directory and date-partitioned game history, splitting at the documented 3,000-row limit. At the historical workload, the combined daily refresh for both sports should fit comfortably within the 1,000-call monthly limit. Provider credentials, failure details and raw responses stay server-side.
- Missing key, request failure, ambiguous/missing team mapping, invalid venue, missing team strength or missing required score history produce unavailable estimates. A provider failure is cached for the refresh interval to avoid request bursts. An already-eliminated team need not have a rating if it cannot occur in a remaining matchup.
- Before Phase 3 release, integrate the cache with the existing authorized Insights loading and scheduled synchronization. A daily prewarm can reuse existing scheduling, and Group forecasts must be keyed to contest/results (including championship score corrections)/frozen cohort/topology/model and snapshot timestamp. Current official outcomes can refresh Group forecasts immediately using the latest valid shared rating snapshot. The provider cache does not store any Group entries.
- No database migration or additional service is required for this phase. Persistent historical estimate snapshots and a shared refresh/retry mechanism can be considered with the Phase 3 presentation/history requirements.

An isolated server-adapter smoke test with the configured key returned ratings and score histories for all 138 FBS and 365 men's basketball directory teams. The local harness substituted the framework cache wrapper to verify data conversion and reuse; actual Vercel cache behavior remains a Phase 3 integration check.

## Simulator

Open `/dev/cfp-simulation`, select Chance to Win — Before first game or Shared first, or select any existing exact competition scenario and switch the Simulation experience to Chance to Win. The panel shows the three winning measures, selected game's conditional outcomes, changes from the previous result, and separately derived elimination status. Lock and unavailable/stale rating controls remain independent. Provider-final and live changes do not settle outcomes. Existing championship correction controls also work with the new scenarios. All data and probabilities in the simulator are fictional and local.

## Performance

Measured using synthetic entries and all currently determined matchups' conditional estimates on the development machine. Times exclude network, exact mathematical summaries, and UI rendering.

| Remaining tournament | Entries | Paths | Runtime |
|---|---:|---:|---:|
| CFP | 11 | 2,048 | 20–37 ms |
| CFP | 30 | 2,048 | 23–28 ms |
| CFP | 100 | 2,048 | 39–50 ms |
| Sweet 16 | 11 | 32,768 | 162–174 ms |
| Sweet 16 | 30 | 32,768 | 224–234 ms |
| Sweet 16 | 100 | 32,768 | 519–533 ms |

Sweet 16 was a synthetic topology feasibility test with an explicit 15-game enumeration cap, not a March Madness feature. The default cap remains 11. Early-round simulation remains deferred.

The new independent brute force test uses canonical scoring, integer score enumeration and canonical ranking to compare all 2,048 CFP paths against the optimized weighted traversal. Other tests cover venue symmetry, conditional weighting, small nonzero chances, tied predictions, missing/zero predictions, partial brackets, different scoring rules, official corrections, privacy, missing and stale inputs and separate cohorts. The simulator browser check covers 320 px, 390 px and desktop views.
