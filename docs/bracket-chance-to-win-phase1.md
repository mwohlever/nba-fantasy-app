# Chance to Win — Phase 1 research checkpoint

Verified December 19, 2026. Local research only. No application, schema, contest, or production data changes.

## Provider and coverage

One CFBD API key in the ignored development environment file works for both CollegeFootballData and CollegeBasketballData. The free account reported 80 of 1,000 monthly calls used before the final one-call CFP venue check. Its monthly reset is January 1, 2027. Raw responses are private in the validation script's cache under the user's home directory.

- Football 2026: 138 of 138 FBS directory teams and 12 of 12 CFP participants have finite Elo ratings. All 12 CFP ratings matched the provider's most recent completed-game postgame value, including the first CFP result. FPI returned 138 finite rows, SP+ returned 139, and SRS returned 268 across classifications.
- Men's basketball 2026–27 (API season 2027): 365 of 365 directory teams have finite Elo ratings. All 352 directory teams observed in completed games over the preceding week matched their latest observed game-ending ratings. Adjusted efficiency and SRS each returned 365 finite rows.
- The CFP game's venue metadata was available for all four current first-round games and identified each as a home-site game. Future matchups need the verified tournament venue rules (neutral-site bowls and championship), with an explicit venue field in the probability calculation.
- FPI/SP+/adjusted efficiency are useful current rating comparisons. Historical season-end ratings would leak future outcomes into a backtest. CBBD's daily historical efficiency snapshots are a paid endpoint. The game records already supply pregame Elo in both sports.

References: [CFBD ratings](https://api.collegefootballdata.com/api/ratings), [CBBD ratings](https://api.collegebasketballdata.com/api/ratings), [CFBD games](https://api.collegefootballdata.com/api/games), [CBBD games](https://api.collegebasketballdata.com/api/games), [access tiers](https://collegefootballdata.com/api-tiers), [terms](https://collegefootballdata.com/terms).

## Reproduction

From the repository root, run:

```sh
node scripts/bracket/validate-probability-model.mjs --self-check
node --env-file=.env.local scripts/bracket/validate-probability-model.mjs
```

The script uses date-partitioned basketball requests to avoid the 3,000-row response limit and caches historical queries. It prints aggregate metrics and model coefficients. Use start ratings as features and final scores as labels. Independent Elo and score-average baselines replay earlier results with a conservative 24-hour minimum kickoff lag and same-day exclusion. Historical stored start ratings may be retrospective recalculations; the independent replay provides an additional check against dependence on the provider's calibration process.

Football: 2017 warmup, 2018–22 training (3,626 games), 2023 validation (792), 2024–25 test (1,606). 6,800 completed FBS-versus-FBS games with pregame ratings in the full sample.

Basketball: 2018 warmup, 2019–23 training (28,289 games), 2024 validation (6,243), 2025–26 test (12,592). 53,092 completed games with pregame ratings in the full sample. Basketball season labels use ending years. The season containing the canceled 2020 NCAA tournament has no tournament games.

## Matchup probability model

For A versus B, use logistic(slope * (EloA - EloB) / 100 + homeLogOdds * venue), where venue is +1 for A at home, 0 for neutral, and -1 for B at home. Complement the result for B.

| Sport | Slope per 100 rating points | Home log-odds | Equal-strength home chance |
|---|---:|---:|---:|
| Football | 0.4359739036 | 0.3698985808 | 59.1% |
| Basketball | 0.4785691561 | 0.6806094370 | 66.4% |

Held-out Brier scores (lower is better):

| Model | Football | Basketball |
|---|---:|---:|
| Equal chance | 0.2500 | 0.2500 |
| Venue only | 0.2415 | 0.2219 |
| Standard Elo | 0.1960 | 0.2018 |
| Standard Elo plus venue | 0.1914 | 0.1832 |
| Calibrated provider Elo | 0.1890 | 0.1819 |
| Calibrated replay Elo | 0.2058 | 0.1855 |

Calibrated provider Elo also led the validation samples, with Brier scores of 0.1856 and 0.1807. Held-out log loss was 0.5545 and 0.5396, and accuracy was 69.8% and 72.5%. Neutral-game Brier scores were 0.2196 and 0.2123 respectively.

Tournament-only samples are smaller. Across 34 rolling-origin CFP games, standard Elo had Brier 0.1672 and calibrated Elo 0.1729. Across 401 rolling-origin NCAA tournament games, standard Elo had Brier 0.2100 and calibrated Elo 0.2090. Use the full validation-selected model initially and monitor postseason-specific calibration. Those results do not establish an advantage for calibrated football probabilities specifically in the CFP.

## Championship score estimates

Use final combined scores including overtime. Historical championship samples were small (nine football title games; eight basketball title games). Fit distributions using broader neutral-site postseason data, with team scoring and defensive averages derived from earlier same-season games, shrunk toward sport-level priors.

| Neutral postseason test sample | Football | Basketball |
|---|---:|---:|
| Training games | 183 | 330 |
| Test games | 82 | 173 |
| Historical mean MAE | 15.03 | 16.14 |
| Team-average total MAE | 14.46 | 12.81 |
| Unconditional historical distribution CRPS | 10.14 | 11.52 |
| Team-average residual distribution CRPS | 9.85 | 9.34 |
| Favorite-won/underdog-won conditional residual CRPS | 9.84 | 9.33 |
| Pooled residual nominal 80% interval observed coverage | 79.3% | 87.3% |

The conditional residual improvement is marginal and football interval coverage falls to 76.8%. Start with a broad pooled residual distribution centered on the matchup's team-average total; preserve the ability to estimate conditional distributions by simulated winner as evidence improves. Treat conditional independence of winner and score total as an approximation. A smoothed discrete distribution must allow positive mass throughout the legal score-total support so model truncation cannot create false mathematical elimination. Switch to the official score when valid final evidence arrives. If that evidence is missing after the championship, label estimates as pending official score.

## Phase 2 handoff

- Provider ratings and scoring-history snapshots are tournament-scoped, timestamped, validated against the mapped provider team identities, and cached independently of Group picks. Use the existing ESPN team identity plus a verified provider crosswalk; basketball exposes a source ID. Avoid fuzzy silent matches.
- The sport-specific probability model consumes team ratings, verified venue, and score-estimate inputs. It returns a complementary matchup probability and a discrete championship-total distribution. Share public matchup forecasts across contests.
- Extend the existing legal-outcome traversal and canonical rank function to collect separate outright-first, shared-first, and expected fractional first-place share per frozen entry. Outright + shared = probability of at least a share of first. Fractional shares total 100%. Official outcomes always condition the paths; live and provider-only results remain distinct. Exact elimination and clinching stay authoritative and independent.
- Cache Group estimates by authorized contest, complete frozen cohort, official results including score corrections, topology, and versioned rating/model snapshot. Keep calculations private until lock and frozen snapshots are ready. No use of mutable master picks.
- For current CFP only, exact enumeration is sufficient. March Madness can reuse the probability inputs later, with seeded simulation in early rounds and exact enumeration once 15 games remain. No simulation or presentation changes are part of Phase 1.
- Display a clear estimate timestamp and unavailable/stale state if source coverage is insufficient. The prospective donut uses expected share with explicit labels; other rows can show literal outright and shared-first probabilities.
- No paid service is needed for the pilot, and no database migration is required to complete Phase 1. Once approved, a durable snapshot/history store can be reviewed separately.
