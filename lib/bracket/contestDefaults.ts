export const cfpRoundPoints: Record<string, number> = {
  first_round: 10,
  quarterfinal: 20,
  semifinal: 40,
  championship: 80,
};

export function bracketRoundLabel(key: string) {
  return key.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}
