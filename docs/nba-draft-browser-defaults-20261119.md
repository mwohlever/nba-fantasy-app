# NBA Draft browser defaults — local release review

Implemented on `feature/nba-draft-browser-defaults`, based on `334b960`. Final release review completed on 2026-11-20; the browser feature is committed separately from the approved catalog-preparation baseline. No production writes, schema/provider-mapping changes, pushes, merges or deployments were performed. Existing protected release branch, Preview protection, WIP stash and prior diagnostics are untouched.

Both NBA Draft interfaces now initialize to **On slate** and **season Fantasy Points/game descending**. They share PlayerPool → DraftPlayerCenter → ResearchBrowser, the same published-season service/scorer and the selected draft's accepted availability IDs. The slot browser additionally excludes owned players and enforces its fixed roster position, as required by the existing interaction.

## Changes and state behavior

- LineupBuilder defaults NBA and NFL Draft to the authoritative selected-slate pool and refuses to show it before the Group/sport/slate response is validated. NBA now uses the same loading/ready protection as NFL. No today's-game or inferred schedule fallback was added.
- Removed PlayerPool's NBA mount-time reset to All Players; Golf retains its legacy behavior.
- `matchesDraftSlate` is the shared membership predicate for the main browser and slot picker. Availability failure is explicitly disclosed. All Players remains an explicit alternative, never an automatic fallback.
- `useDraftBrowserState` scopes choices by Group, sport and draft without mount/loading effects. Search, position and pool choices remain stable during async loads/refreshes; late callbacks only touch their original scope. New mounted draft sessions initialize defaults. ResearchBrowser scopes NBA sort/direction to the same logical context. Existing route boundary remounts isolate selected drafts/sports.
- NBA's research season is controlled by LineupBuilder and passed to both browsers and profiles. Choosing another professional season in either interface keeps the two on the same year. This research-season choice is independent of the frozen slate's membership and history year. NFL's existing season controls and supported-sort policy are unchanged.
- Fixed-slot NBA position context is passed to the shared browser; G/F-C/UTIL compatibility still comes from canonical roster rules. Draft selection/assignment handlers, picks, corrections and stored slate rules are unchanged.
- Numeric sorting uses published values, including zero/negative legitimate values, with nulls last in both directions. All Players, search, alternative positive-stat sorts, comparison, League History and profile return remain available. Player Center's recent windows remain intact.

## Repaired catalog integration (read-only)

The actual `SupabaseCenterRepository` and `PlayerCenterService.seasonCatalog` were exercised through a GET-only Supabase transport and bounded ESPN bulk reads. Result: **673 catalog players, 608 active, 547 resolved active ESPN mappings, 464 verified season values and 144 unknown values**. All seven requested representatives resolved using stored canonical/native/provider IDs, never name matching.

| Player | Canonical ID | ESPN ID | GP | Season FP/game |
|---|---:|---:|---:|---:|
| Jaylen Brown | 78 | 3917376 | 14 | 36.90 |
| LaMelo Ball | 41 | 4432816 | 15 | 31.11 |
| Julius Randle | 438 | 3064514 | 14 | 33.48 |
| Tyler Herro | 224 | 4395725 | 14 | 30.69 |
| Cameron Boozer | 646 | 5041935 | 15 | 36.01 |
| AJ Dybantsa | 644 | 5142718 | 12 | 28.44 |
| Darryn Peterson | 645 | 5041955 | 16 | 28.64 |

Numbers are a bounded 2026-27 regular-season snapshot from 2026-11-19. Published totals and ESPN GP flow through the app's existing NBA canonical scorer. The live read used the existing NBA league settings; the unchanged authorized Draft API uses each selected slate's frozen rules snapshot and intentional legacy fallback. No ESPN default fantasy score is substituted. Tests include a custom frozen points multiplier and real turnover inputs. See `docs/diagnostics/nba-draft-browser-integration-20261119.json` for totals, IDs, GP and exact acquisition time.

Catalog completeness is still **464/608 (76.32%)**, not a complete league-wide ranking. Missing/invalid/absent season data remain null. Eligible players remain visible, sorted after verified values; partial/stale/unavailable coverage is disclosed. This change does not reactivate deferred players or alter existing team/slate eligibility decisions.

## Validation

- **209 unit/integration tests passed** across repair integration, NBA defaults, NFL defaults/slot actions, Draft workspace/actions, published season facts, Player Center, Group/sport authorization and viewing-context isolation.
- **Three browser tests passed:** NBA at 360, 390 and 1280px; existing NFL defaults and slot-picker fixtures at 360/390px. Exercised delayed availability, explicit All Players choice during load, numeric descending/ascending and null-last, search, position compatibility, alternate sorts, custom frozen scoring, shared NBA research-season changes, profile close/return and fixture-only slot assignment. No page errors or horizontal overflow.
- The browser tests route every request to a fake hostname and intercept simulated pick POSTs in memory; no real draft selection or live draft record was written. The actual server Draft page supplies fixture props, including its real outer gutters. No authenticated production page was opened (existing session reads may update last-used timestamps).
- `npx tsc --noEmit`: passed.
- Scoped lint comparison: **zero new diagnostics**. Existing diagnostics in the large legacy components remain: 43 at baseline, 42 now. New helpers and tests are clean. No unrelated lint cleanup was made.
- `npm run build`: passed (Next.js 16.2.4).
- `git diff --check`: passed.

Earlier stale tests expecting recent-window or legacy totals selectors were updated to the already-shipped season-only Draft contract. The profile recent-window tests remain unchanged and pass.

## Files in this change

Application: `components/lineups/LineupBuilder.tsx`, `PlayerPool.tsx`, `SlotDraftModal.tsx`; `components/player-center/DraftPlayerCenter.tsx`, `ResearchBrowser.tsx`; `lib/lineups/draftBrowser.ts`, `useDraftBrowserState.ts`.

Tests: `tests/nba-draft-defaults.test.cjs`, `nba-draft-catalog-integration.test.cjs`, `nba-draft-defaults-browser.test.cjs`, `nfl-slot-draft.test.cjs`, `draft-browser-simplification.test.cjs`, `player-center-chrome-recovery.test.cjs`. Documentation: this file and the bounded integration JSON. Unrelated untracked diagnostics remain outside this change.

## Exact local verification

From the repository root:

```sh
node --test tests/nba-draft-defaults.test.cjs tests/nba-draft-catalog-integration.test.cjs tests/nfl-slot-draft.test.cjs tests/nfl-draft-defaults.test.cjs tests/draft-workspace.test.cjs tests/draft-browser-simplification.test.cjs tests/player-center.test.cjs tests/player-center-season-facts.test.cjs tests/player-center-server.test.cjs tests/draft-context.test.cjs tests/draft-sport-context.test.cjs tests/viewing-context.test.cjs tests/viewing-context-server.test.cjs tests/player-center-chrome-recovery.test.cjs
npx tsc --noEmit
npm run build
git diff --check
```

Run the NBA browser fixture with the existing local browser tooling (no database connection):

```sh
LD_LIBRARY_PATH=/tmp/111-release-browser/libs/usr/lib/x86_64-linux-gnu \
PLAYER_CENTER_BROWSER_MODULE=/tmp/111-release-browser/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright \
PLAYER_CENTER_BROWSER_EXECUTABLE=/home/mark_wohlever/.cache/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell \
node --test tests/nba-draft-defaults-browser.test.cjs
```

These paths describe the available tools in this workspace. Elsewhere, supply an installed Playwright module and compatible Chromium executable. Screenshots are `/tmp/111-nba-default-initial-{360,390,1280}.png` and `/tmp/111-nba-defaults-{360,390,1280}.png`.

Scoped lint can be inspected with ESLint on the files listed above; expect the documented inherited diagnostics in LineupBuilder, PlayerPool and SlotDraftModal. Compare against HEAD rather than claiming the entire legacy files are clean.

**Recommendation:** final review passed; ready for explicit deployment approval. No known implementation blocker. Keep the partial-coverage disclosure. Do not push the protected release branch, merge or deploy without approval and the established Preview-cancellation safety checks.


## Final release review — 2026-11-20

The complete browser delta, new helpers/tests and bounded diagnostic snapshot were reviewed. No runtime changes outside NBA browser defaults and shared browser behavior were found. No changes were needed to scoring, eligibility rules, draft assignment/correction handlers, the server APIs, database schema, catalog identities or provider adapters. Final fixture tests use no Supabase connection. No application-debug code was added; browser diagnostics are confined to tests.

NBA research defaults intentionally use the current professional NBA season (ending year, including the October rollover), matching the existing research behavior rather than guessing from the slate's calendar year. An explicit professional-season choice is shared between both interfaces/profiles, retained through loading/refreshing, and isolated from another draft/Group/sport. Frozen membership always comes from the selected draft, independently of this research-season choice. Mount effects cannot override professional pool choices; the remaining Golf initialization is unchanged. No genuine implementation defects were identified during this review.

The feature branch has the already-approved offline catalog-preparation commit `334b960` as its parent. Therefore the **full branch diff against production** also includes that commit's tooling/tests/review artifacts. The new browser commit contains only the 15 browser/helper/test/documentation files listed above; no untracked SQL application drafts or unrelated diagnostics are included. Inspect both commits explicitly at release time rather than describing the entire branch as only a UI delta. The preparation tooling does not apply data automatically and has no runtime database executor.

### Recommended release sequence — approval required

1. Obtain explicit deployment approval for the final browser commit and the complete reviewed release diff (including the previously approved `334b960` ancestor). Read current origin/main and remote release-branch state without rewriting history. Stop on any unrelated divergence; do not silently include new commits.
2. Record the actual current Vercel Production deployment ID and commit for rollback. The historical production reference is `f4c4785` / `dpl_ELm9f4zgudNA8fSfSNt999VQx2Ae`; verify it is still current before release.
3. Require the user's explicit confirmation that the saved Ignored Build Step still cancels Preview for the exact branch `release/player-center-20261106`. Do not change that protection or publish a runnable Preview against the shared production database.
4. Verify the protected branch can fast-forward to the approved release candidate with no force push/rebase/history rewrite. Only after approval and protection confirmation, advance/push that exact branch.
5. Independently verify the associated Preview deployment is **CANCELED by the Ignored Build Step**. STOP if runnable or cancellation cannot be verified. Do not merge main first.
6. Only after confirmed cancellation, integrate the approved changes into main and deploy Vercel Production using the established workflow. Confirm Ready status, intended commit ancestry and exact reviewed change set. No database/schema/catalog transaction is part of this release.
7. Perform controlled read-only production smoke checks for NBA main/picker defaults, selected frozen slate, All Players, alternate sorts/directions, null-last, fixed positions, research-season agreement, profile/comparison return and NFL behavior. Do not make real picks or edit history. Verify mobile and desktop. If acceptance fails, restore the recorded prior Production deployment; no data rollback is required for this browser release.

This review stops after the local feature commit. No push, merge, deploy, Supabase operation, protected-branch change or Ignored Build Step change was performed. Unrelated working-tree files and the existing stash remain preserved.
