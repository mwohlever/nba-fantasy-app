/** Availability comes from the selected draft's validated, authoritative response. */
export function matchesDraftSlate(onSlateOnly: boolean, availabilityReady: boolean, availableIds: ReadonlySet<number>, playerId: number) {
  return !onSlateOnly || availabilityReady && availableIds.has(playerId);
}
