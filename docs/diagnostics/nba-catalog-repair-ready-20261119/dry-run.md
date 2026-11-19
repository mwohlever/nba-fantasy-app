# NBA catalog repair dry run

Season: 2026-27; collected 2026-11-19T16:02:22.991Z.

Snapshot SHA-256: b185570baf308f286aed3691876352083c03ea46677c13928db7317b555e5e31

**Review only. Nothing applied. Separate explicit data-application approval required.**

| Measure | Count |
|---|---:|
| catalogInserts | 78 |
| catalogUpdates | 0 |
| catalogUnchanged | 595 |
| mappingInserts | 180 |
| mappingUpdates | 0 |
| mappingUnchanged | 367 |
| existingPlayerMappingInserts | 102 |
| rookieInserts | 74 |
| returningPlayerInserts | 4 |
| inactiveRowsPreserved | 6 |
| deferred | 69 |
| conflicts | 0 |
| verifiedBefore | 310 |
| activeCatalogBefore | 530 |
| verifiedAfterApproval | 464 |
| activeCatalogAfterApproval | 608 |
| publishedStatRows | 472 |

## Birth-date discrepancies

Official NBA roster DOB takes precedence when unique IDs, names and current teams corroborate identity. Both values remain in review evidence; existing mappings are unchanged.

| Player | NBA ID | ESPN ID | Canonical NBA DOB | ESPN DOB | Existing mapping preserved |
|---|---:|---:|---|---|---|
| Michael Ajayi | 1642369 | 5176517 | 2003-06-23 | 2003-05-23 | false |
| Cameron Carr | 1643418 | 5113969 | 2004-11-24 | 2004-11-21 | false |
| Zach Edey | 1641744 | 4600663 | 2002-05-14 | 2002-03-14 | true |
| Johnny Furphy | 1642277 | 5157066 | 2004-12-08 | 2004-12-07 | true |

## Deferred records

- Ochai Agbaji (NBA 1630534, local 22): not_on_native_current_roster
- Trey Alexander (NBA 1641725, local 24): not_on_native_current_roster
- Alex Antetokounmpo (NBA 1630828, local 30): not_on_native_current_roster
- Thanasis Antetokounmpo (NBA 203648, local 32): not_on_native_current_roster
- Patrick Baldwin Jr. (NBA 1631116, local 40): not_on_native_current_roster
- Dalano Banton (NBA 1630625, local 45): not_on_native_current_roster
- Nicolas Batum (NBA 201587, local 53): not_on_native_current_roster
- MarJon Beauchamp (NBA 1630699, local 55): not_on_native_current_roster
- Bismack Biyombo (NBA 202687, local 59): not_on_native_current_roster
- Bruce Brown (NBA 1628971, local 76): not_on_native_current_roster
- Brandon Clarke (NBA 1629634, local 107): not_on_native_current_roster
- Amir Coffey (NBA 1629599, local 114): not_on_native_current_roster
- Seth Curry (NBA 203552, local 127): not_on_native_current_roster
- JD Davison (NBA 1631120, local 132): not_on_native_current_roster
- Hunter Dickinson (NBA 1630621, local 139): not_on_native_current_roster
- Drew Eubanks (NBA 1629234, local 160): not_on_native_current_roster
- Tosan Evbuomwan (NBA 1641787, local 161): not_on_native_current_roster
- Taj Gibson (NBA 201959, local 181): not_on_native_current_roster
- Hayden Gray (NBA 1643060, local 194): not_on_native_current_roster
- Jeff Green (NBA 201145, local 199): not_on_native_current_roster
- Mouhamadou Gueye (NBA 1631338, local 202): not_on_native_current_roster
- Gary Harris (NBA 203914, local 212): not_on_native_current_roster
- Killian Hayes (NBA 1630165, local 219): not_on_native_current_roster
- Aaron Holiday (NBA 1628988, local 228): not_on_native_current_roster
- Joe Ingles (NBA 204060, local 243): not_on_native_current_roster
- Andre Jackson Jr. (NBA 1641748, local 252): not_on_native_current_roster
- Trey Jemison III (NBA 1641998, local 261): not_on_native_current_roster
- Curtis Jones (NBA 1642938, local 273): not_on_native_current_roster
- Dillon Jones (NBA 1641794, local 274): not_on_native_current_roster
- Yuki Kawamura (NBA 1642530, local 287): not_on_native_current_roster
- Maxi Kleber (NBA 1628467, local 294): not_on_native_current_roster
- Christian Koloko (NBA 1631132, local 299): not_on_native_current_roster
- John Konchar (NBA 1629723, local 300): not_on_native_current_roster
- Kevin Love (NBA 201567, local 323): not_on_native_current_roster
- Kyle Lowry (NBA 200768, local 325): not_on_native_current_roster
- Tyrese Martin (NBA 1631213, local 335): not_on_native_current_roster
- Doug McDermott (NBA 203926, local 350): not_on_native_current_roster
- Tristen Newton (NBA 1641803, local 389): not_on_native_current_roster
- Lachlan Olbrich (NBA 1642950, local 399): not_on_native_current_roster
- Kelly Olynyk (NBA 203482, local 400): not_on_native_current_roster
- Taelon Peter (NBA 1643007, local 409): not_on_native_current_roster
- Bobby Portis (NBA 1626171, local 422): native_name_requires_review
- Dwight Powell (NBA 203939, local 428): not_on_native_current_roster
- Antonio Reeves (NBA 1641810, local 444): not_on_native_current_roster
- D'Angelo Russell (NBA 1626156, local 459): not_on_native_current_roster
- Payton Sandfort (NBA 1642362, local 465): not_on_native_current_roster
- Max Shulga (NBA 1642917, local 486): not_on_native_current_roster
- Tyler Smith (NBA 1641890, local 498): not_on_native_current_roster
- Nick Smith Jr. (NBA 1641733, local 500): not_on_native_current_roster
- Jeremy Sochan (NBA 1631110, local 501): not_on_native_current_roster
- Isaiah Stevens (NBA 1641815, local 505): not_on_native_current_roster
- Garrett Temple (NBA 202066, local 512): not_on_native_current_roster
- Dalen Terry (NBA 1631207, local 513): not_on_native_current_roster
- Ethan Thompson (NBA 1630679, local 518): not_on_native_current_roster
- Xavier Tillman (NBA 1630214, local 521): not_on_native_current_roster
- Jonas Valančiūnas (NBA 202685, local 537): not_on_native_current_roster
- Gabe Vincent (NBA 1629216, local 541): not_on_native_current_roster
- Keaton Wallace (NBA 1630811, local 550): not_on_native_current_roster
- Lindy Waters III (NBA 1630322, local 556): not_on_native_current_roster
- Blake Wesley (NBA 1631104, local 562): not_on_native_current_roster
- Russell Westbrook (NBA 201566, local 563): not_on_native_current_roster
- Mario Hezonja (NBA 1626209, local new): position_requires_review:F-G
- Ben Simmons (NBA 1627732, local new): position_requires_review:G-F
- Mo Bamba (NBA 1628964, local 43): existing_inactive_catalog_row_preserved
- Kobe Bufkin (NBA 1641723, local 82): existing_inactive_catalog_row_preserved
- Grant Nelson (NBA 1641761, local 384): existing_inactive_catalog_row_preserved
- Duop Reath (NBA 1641871, local 440): existing_inactive_catalog_row_preserved
- Orlando Robinson (NBA 1631115, local 454): existing_inactive_catalog_row_preserved
- James Wiseman (NBA 1630164, local 587): existing_inactive_catalog_row_preserved

## Application gates

- Separate explicit approval of this manifest and its snapshot hash
- Fresh read-only baseline and provider revalidation; abort on drift or conflicts
- Guarded single transaction with existing-row locks and exact before/after assertions
- Insert catalog rows without assigning canonical IDs; resolve generated IDs by unique native NBA ID
- Never overwrite, reactivate, delete or upsert existing catalog/identity/history records
- Validate position and team payloads against actual slate eligibility consumers before application
- Recheck coverage and read-only Draft browsing after application; no Draft default changes in this repair

No SQL or database executor is included. Original mapping seed and fixed-count rollout must not be used.
