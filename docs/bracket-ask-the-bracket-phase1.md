# Ask the Bracket — Phase 1 checkpoint

Local development on `feature/ask-the-bracket-phase1`, based on the independently released Standings commit `9f332ab859b231cedd21d64d12385749bba63330`.

## Server contract

`loadBracketAssistantTools(contestId, context)` in `lib/bracket/assistant/access.server.ts` authenticates using the existing session with read-only access, resolves active Group membership and league scope, and reuses the Game Center cohort reader. It does not invoke the bracket editor, admissions, freeze, results synchronization or probability history capture. The authenticated session reader skips session housekeeping writes in this mode.

An available response provides:

- `tools` with a scoped participant, team and game catalog and a typed `run(question)` dispatcher.
- `verifyCurrent()` to reauthorize and verify the original results, cohort, contest settings and authorized draft inputs before returning an eventual AI response.
- `linkFor(ref, destination, gameId?)` to generate approved internal destinations using existing bracket navigation helpers.

Phase 2 should create one instance per conversation turn, keep it server-side and discard it afterward. Verify freshness before returning an answer, especially after model calls. If freshness verification fails, return a refresh/retry message. Never make a new tool instance during the same answer using different results.

The dispatcher rejects unknown tools, foreign scope arguments and malformed references. It exposes only authorized existing drafts before lock, no participant picks while frozen snapshots are pending, and the active contest's immutable frozen cohort after lock. A participant reference can include an entry ID, an authorized draft reference, a participant name or an explicit bracket number. Multiple matching brackets require clarification. "Me" resolves to an account-owned bracket and "this bracket" resolves to the viewed subject.

## Tools

| Tool | Primary evidence |
|---|---|
| find_picks | Game, original picks, predicted matchup, official matchup, current pick status |
| bracket_outlook | Canonical points, remaining scoring ceiling, exact contention, first/Top 2/Top 3 estimates |
| paths_to_finish | Exact necessary outcomes, first-on-points example, elimination and clinching evidence |
| game_implications | Immediate/future scoring, current and conditional competition estimates, exact branch evidence |
| compare_brackets | Differing picks, shared picks, both unmade picks, final points head-to-head |
| competition_standings | Canonical shared ranks and frozen tiebreaker-aware standings |
| probability_movements | Latest recorded comparable history pair and provenance, first-place changes |
| rooting_interests | Necessary/clinching outcomes, exact preferred result, conditional placement swings, future points |

Probability values are fractions between zero and one. Exact best/worst finishing bounds are points-based. Official score evidence controls championship tiebreaker ranking. Estimates reuse the existing provider cache and calibrated model. History reads use recorded snapshots, including explicitly labeled reconstructions.

## Verified simulator response excerpts

These values were obtained from the actual tool dispatcher using the existing fictional simulator fixtures. Percentages in prose are rounded for readability.

- Pick lookup for River in the 11-participant fixture returned eight matching brackets (Alex, Jordan, Taylor, Riley, Avery, Sam, Jamie and Drew).
- Alex's current estimated chance of 1st was 8.198%. The two conditional values were 8.748% for River Rebels and 7.229% for Lake Lions.
- Alex and Jordan matched nine selections and differed at semifinal `sf-1` and championship `champ`.
- Quinn in the Top 3 placement fixture was mathematically eliminated from 1st. The exact explanation was that even the best remaining outcome leaves the bracket 30 points behind first. The best points-based rank was second.
- Quinn's estimated first, Top 2 and Top 3 values were 0, 0.0127023362 and 0.0919420887. A Coastal Sharks win in quarterfinal `qf-3` would give a Top 3 estimate of 0.2689049585 versus 0.0551076264 for Harbor Bears. Quinn's original pick was Mesa Rams, already absent from that matchup.

## Limitations for Phase 2

- Exact joint shared-first witnesses and specific exact Top 2/Top 3 finishing paths are explicitly unavailable. Current points head-to-head can establish whether scores can tie, independently of whether those scores are first. Add a deterministic bounded witness when needed using the existing scenario traversal and canonical rank function.
- Probability movement queries currently compare the latest recorded pair when ratings/model/cohort inputs match. Arbitrary date windows and multi-game historical attribution remain future extensions.
- CFP exact calculations retain the existing 11-game limit. The format-neutral tools support pick lookups and canonical scoring for other bracket formats. March Madness-specific exact enumeration and simulations remain deferred.
- The assistant has no public API route, model integration, usage ledger or chat UI yet. Phase 2 must enforce the approved persistent budget and rate limits before any paid requests. Bound tool results and tool-call counts, validate model-selected arguments, and use structured factual evidence for answers.
- Results are pinned per tool instance and checked again before use. The existing provider cache may refresh ratings on a normal authorized post-lock read. No probability snapshots are generated by the assistant.

No migration or AI API key is required for Phase 1.
