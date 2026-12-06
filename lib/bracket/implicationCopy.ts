// ESPN FBS standings supply these nicknames. Strip only a known suffix
// from ESPN identities so unknown labels and fictional simulator teams stay readable.
const fbsNicknames = [
  "Golden Hurricane", "Rainbow Warriors", "Fighting Illini", "Scarlet Knights", "Thundering Herd",
  "Fighting Irish", "Golden Flashes", "Golden Gophers", "Yellow Jackets", "Black Knights",
  "Demon Deacons", "Golden Eagles", "Nittany Lions", "Ragin' Cajuns", "Blue Raiders", "Boilermakers",
  "Chanticleers", "Crimson Tide", "Golden Bears", "Horned Frogs", "Mountaineers", "Blue Devils",
  "Cornhuskers", "Hilltoppers", "Red Raiders", "Roadrunners", "Commodores", "Green Wave",
  "Hurricanes", "Mean Green", "Midshipmen", "Razorbacks", "Red Wolves", "Sun Devils", "Volunteers",
  "Wolverines", "Blue Hens", "Buffaloes", "Cardinals", "Cavaliers", "Chippewas", "Gamecocks",
  "Longhorns", "Minutemen", "Seminoles", "Tar Heels", "Terrapins", "Wolf Pack", "Bearcats",
  "Bearkats", "Buckeyes", "Bulldogs", "Cardinal", "Cyclones", "Hawkeyes", "Hoosiers", "Jayhawks",
  "Monarchs", "Mustangs", "Panthers", "RedHawks", "Spartans", "Warhawks", "Wildcats", "Wolfpack",
  "Badgers", "Beavers", "Blazers", "Bobcats", "Broncos", "Cougars", "Cowboys", "Falcons", "Hornets",
  "Huskies", "Jaguars", "Knights", "Pirates", "Rockets", "Sooners", "Trojans", "Aggies", "Aztecs",
  "Bruins", "Eagles", "Flames", "Gators", "Hokies", "Miners", "Orange", "Rebels", "Tigers", "49ers",
  "Bears", "Bison", "Bulls", "Ducks", "Dukes", "Lobos", "Owls", "Rams", "Utes", "Zips",
];

export function implicationTeamName(names: Record<string, string>, id: string) {
  const displayName = names[id] ?? id;
  if (!/^\d+$/.test(id)) return displayName;
  const suffix = fbsNicknames.find((nickname) => displayName.endsWith(` ${nickname}`));
  return suffix ? displayName.slice(0, -(suffix.length + 1)) : displayName;
}

export const pointLabel = (points: number) => `${points} ${points === 1 ? "point" : "points"}`;

export function possiblePoints(immediate: number, future: number) {
  const total = `${immediate + future} possible ${immediate + future === 1 ? "point" : "points"}`;
  if (immediate && future) return `${total} (${immediate} in this game and ${future} in later rounds)`;
  return `${total} ${future ? "in later rounds" : "in this game"}`;
}
