# 2026–27 CFP launch

## Release sequence

1. Review the release diff from `c265cd2` and confirm the exact checkpoint SHA. Verify that remote `main` still matches the production baseline and record the current Production alias, deployment ID, and commit for recovery.
2. Obtain explicit approval before any remote action. Confirm that the saved Vercel Ignored Build Step cancels Preview for the exact branch proposed for the push. The established workflow requires a **CANCELED** Preview while a separate Preview database is unavailable. Verify the Preview record matches the checkpoint SHA and was canceled by the Ignored Build Step. Stop if branch coverage or cancellation cannot be confirmed. Keep the existing protection settings in place. [Prior protected release procedure](../../docs/nba-draft-browser-defaults-20261119.md)
3. Run [the read-only migration preflight](preflight-cfp-release.sql). Confirm the legacy admission, freeze, field, and sync objects exist, the three named constraints are present, both approved leagues are enabled, and the only current contest matches the historical Test Group configuration. Stop on active bracket writes, unexpected contests, or schema drift. The operator must be an authorized migration role that owns the affected objects.
4. With production approval, apply [the exact submission-integrity migration](../../supabase/migrations/20261204000100_cfp_submission_integrity.sql) as one transaction in Supabase SQL Editor. Existing Bracket Challenge migrations through `20260929000100_bracket_background_sync.sql` are prerequisites. Run [the read-only verification queries](verify-cfp-release.sql) immediately afterward. The atomic save and freeze RPCs must exist, `old_admission_enabled` must be false, and all six listed triggers must be enabled. Compare historical contest and entry counts with the preflight and confirm the official competition is still absent.
5. Deploy the matching checked build immediately afterward. Verify the exact approved commit, Vercel Ready status, and production alias. Confirm unrelated home and NBA routes still load. Keep official submissions closed and complete the authenticated smoke test in a disposable contest.
6. After Selection Day, stage the official field using the procedure below. Publication requires separate explicit approval after field and smoke-test verification.

### Compatibility and recovery

The transition window starts when the migration commits and ends when the production alias serves the matching Ready build. Budget one deployment and alias verification, with additional time only if recovery is necessary. Coordinating the migration and deployment is required because the old app sends picks, downstream deletes, prediction edits, and admission as separate database requests. Restoring admission access would not make that sequence atomic.

The official contest does not yet exist and the historical Test Group stays in setup. At migration commit, database triggers reject the old app's direct pick and prediction writes before any selection changes. The old admission RPC also loses API execution rights. Keep bracket test traffic and administration paused during the window. The guards are limited to Bracket Challenge tables, so NBA and unrelated production features continue using their own paths.

If the migration fails before commit, its transaction rolls back. Stop the application rollout, rerun preflight to confirm the legacy schema is intact, resolve the reported cause, and retry the entire reviewed migration. If the SQL Editor disconnects or the commit outcome is unclear, run preflight and postflight before retrying.

If migration commits and deployment fails, keep official submissions closed and forward-deploy the reviewed matching build or a corrected build against the new schema. An application-only rollback to `c265cd2` leaves the old bracket write path blocked. The migration does not delete historical rows. Once the schema has committed, treat rollback as a separate coordinated operation. In particular, the old format/season uniqueness constraint cannot be restored while the official and legacy competitions coexist, and new entry snapshots must be preserved. Use forward recovery by default.

## Participating Groups

| Group | Group ID | Bracket Challenge league ID |
|---|---|---|
| 111 | `2ac845fb-93c8-4781-aa38-e206a76f46cb` | `48c15f73-7f52-416c-8153-21d82b38e3f4` |
| Test Group | `63611049-f66a-46e2-9851-a9851c7f047b` | `0d0688ee-7f06-4140-a47a-46b9280c6b2b` |

The official bracket has its own competition ID and `instance_key = 'official'`. It uses one master bracket per entrant and bracket number across the two Groups. Each Group has its own contest ID, authorization, entries, snapshots, and standings. Test Group sees separate cards and URLs for the official contest and the historical **Test bracket**. Legacy competition `1` and contest `ad106222-1be6-4efa-9c1e-640d166bf758` keep their original field, entries, and snapshots.

## Selection Day inputs

Fill [the provisioning SQL template](provision-official-cfp.sql) with the following data. Team and schedule inputs stay empty in source control.

- `official_teams` contains all 12 teams in committee seed order. Use seed, ESPN football team ID, and official display name. Abbreviation and logo URL are optional.
- `official_schedule` contains each game key below once. Use the official assigned kickoff with an explicit UTC offset, the host or bowl name, and the verified ESPN event ID when available. Compare the schedule output in Eastern time before publishing.
- The SQL already contains both league IDs and the approved initial settings. Verify 10/20/40/80 points, 280 maximum, two brackets, managed entrants enabled, the frozen closest-score policy, and `2026-12-19T01:00:00Z` (December 18 at 8 p.m. ET). Partial brackets are eligible, unmade picks earn zero, and picks autosave privately until effective lock.
- Run with `publish = false`, inspect the returned 12 seeds, 11 games, and both contest rows, and run the read-only verification SQL. Group admins can review staged contests. Once publication is explicitly approved, rerun the same payload with `publish = true`. The script refuses mismatches and preserves existing data on repeat. Keep the approved input for reference.

| Game key | Official path |
|---|---|
| `r1-1` | 9 at 8 |
| `r1-2` | 12 at 5 |
| `r1-3` | 10 at 7 |
| `r1-4` | 11 at 6 |
| `qf-1` | Seed 1 and winner of `r1-1` |
| `qf-2` | Seed 4 and winner of `r1-2` |
| `qf-3` | Seed 2 and winner of `r1-3` |
| `qf-4` | Seed 3 and winner of `r1-4` |
| `sf-1` | Winners of `qf-1` and `qf-2` |
| `sf-2` | Winners of `qf-3` and `qf-4` |
| `champ` | Semifinal winners |

December 18 has one first-round game at 8 p.m. Eastern. December 19 has games at noon, 3:30 p.m., and 7:30 p.m. The Fiesta Bowl is December 30 at 7:30 p.m. The Cotton, Peach, and Rose Bowls are January 1 at noon, 4 p.m., and 8 p.m., assigned on Selection Day. The Orange Bowl is January 14 at 7:30 p.m. and the Sugar Bowl is January 15 at 7:30 p.m. The championship is January 25 at 7:30 p.m. Assign each bowl to its announced path, including the top seed’s chosen semifinal. [Official format and bracket](https://collegefootballplayoff.com/sports/2026/8/9/bracket-place-holder?v=1) · [Official broadcast schedule](https://collegefootballplayoff.com/news/2026/6/1/26-27-broadcast-sked)

Before the first game, verify that the ESPN event bindings match the actual matchups and that the scheduled sync is healthy. For IDs published later, use a reviewed update scoped to the official competition ID and game key. Check that each ESPN ID is unique within that competition and leave existing conflicting IDs for manual review.

## Authenticated smoke test

1. Use two accounts in a disposable Group. Create the Group, send or open its invite, and confirm the second account reaches the same contest. Use a test contest in setup first and confirm it refuses a save. Open it and confirm saves begin.
2. On a phone, make all 11 picks as the first account. Wait for the saved status, reload, and confirm all picks and the completion count. Change an early winner and check that only invalid downstream picks clear. Replace those picks and reload again.
3. Create a managed entrant and use bracket two. Verify its picks reload separately from bracket one. Force one failed save in the test environment and confirm the editor returns to that same managed entrant and bracket.
4. Confirm the second account sees participation and completion before lock, with picks and score predictions private. Use a short deadline and keep an editor tab open. Confirm it stops accepting picks, tiebreaker changes, and new entries at lock. Check the second account can view frozen picks only after lock and snapshot completion.
5. Confirm frozen round points, picks, and tiebreaker match the expected snapshot, including a partial bracket. With a known test result, check the awarded points and confirm an already-frozen Group entry survives an edit from another Group that is still open.

## Championship tiebreaker and official corrections

Before a valid official final total is available, equal bracket points share a rank. Once the championship is final, bracket points still rank first. Among equal points, compare the absolute difference between the frozen prediction and the combined final score, including overtime. Any valid prediction takes precedence over a blank, including zero. Equal distances and pairs of blank predictions remain tied.

In the disposable smoke contest, use an official-style final fixture of 30–25 and equal bracket scores. A frozen 52 ranks ahead of 60 and ties 58. A blank ranks behind all three. Confirm that a pending or missing official score leaves the points tied and that correcting the final to 35–25 changes the ranking. Use the same final evidence to verify the Profile history placement once the disposable contest and competition are marked final.

After the real championship, a verified missing or corrected score can be recorded with [the reviewed championship correction SQL](correct-official-cfp-championship-score.sql). It validates the bound event, finalists, and scores. Leaderboard and Profile calculate from current official evidence on read. If a verified correction reverses the winner, the operator explicitly enables that change and invokes the existing manual result sync to refresh persisted scoring totals. Profile history follows the existing convention of showing completed contests after both competition and contest are marked final.
