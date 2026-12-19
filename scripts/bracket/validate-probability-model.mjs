// Phase 1 research only. Fetches public sports data using the user's API key.
// Run: node --env-file=.env.local scripts/bracket/validate-probability-model.mjs
// Raw provider responses are cached privately, outside the repository.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

const cacheDirectory = join(homedir(), ".cache", "111sports", "probability-research");
const key = process.env.CFBD_API_KEY;
const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const logistic = (value) => 1 / (1 + Math.exp(-value));
const eloSlope = Math.log(10) / 4; // Rating differences are measured in 100-point units.
const validNumber = (value) => typeof value === "number" && Number.isFinite(value);

async function get(sport, endpoint, params, current = false) {
  const host = sport === "football" ? "api.collegefootballdata.com" : "api.collegebasketballdata.com";
  const url = new URL(endpoint, `https://${host}`);
  url.search = new URLSearchParams(params);
  const name = createHash("sha256").update(url.href).digest("hex");
  const file = join(cacheDirectory, name + ".json");
  try {
    const cached = JSON.parse(await readFile(file, "utf8"));
    if (!current || Date.now() - cached.fetchedAt < 12 * 3600_000) return cached.data;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (!key) throw new Error("Configure CFBD_API_KEY in .env.local.");
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`Provider returned HTTP ${response.status} for ${sport} ${endpoint}`);
  const data = await response.json();
  await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ fetchedAt: Date.now(), url: url.href, data }), { mode: 0o600 });
  return data;
}

async function basketballGames(season, start = Date.UTC(season - 1, 6, 1), end = Date.UTC(season, 6, 1) - 1) {
  const rows = await get("basketball", "/games", {
    season, status: "final",
    startDateRange: new Date(start).toISOString(), endDateRange: new Date(end).toISOString(),
  }, season === 2027);
  // The API caps results at 3,000. Requery both nonoverlapping intervals if capped.
  if (rows.length < 3000) return rows;
  if (start >= end) throw new Error("Basketball data exceeds the result cap at one timestamp.");
  const middle = Math.floor((start + end) / 2);
  return [...await basketballGames(season, start, middle), ...await basketballGames(season, middle + 1, end)];
}

function normalize(sport, raw) {
  const football = sport === "football";
  return raw.filter((game) =>
    (football ? game.completed && game.homeClassification === "fbs" && game.awayClassification === "fbs" : game.status === "final") &&
    validNumber(game.homePoints) && validNumber(game.awayPoints) && game.homePoints !== game.awayPoints &&
    typeof game.neutralSite === "boolean" && Number.isFinite(Date.parse(game.startDate))
  ).map((game) => ({
    id: game.id, season: game.season, date: game.startDate.slice(0, 10), start: Date.parse(game.startDate),
    home: football ? game.homeId : game.homeTeamId, away: football ? game.awayId : game.awayTeamId,
    homePoints: game.homePoints, awayPoints: game.awayPoints,
    homeElo: football ? game.homePregameElo : game.homeTeamEloStart,
    awayElo: football ? game.awayPregameElo : game.awayTeamEloStart,
    venue: game.neutralSite ? 0 : 1, win: Number(game.homePoints > game.awayPoints),
    tournament: football ? game.playoff?.competition === "cfp" : /^(NCAA|NCAA Tournament|NCAA Men's Tournament)$/i.test(game.tournament ?? ""),
    championship: football ? game.playoff?.round === "championship" : /^(NCAA|NCAA Tournament|NCAA Men's Tournament)$/i.test(game.tournament ?? "") && /national championship/i.test(game.gameNotes ?? ""),
    postseason: game.seasonType === "postseason",
  })).sort((a, b) => a.start - b.start || a.id - b.id);
}

function addPregameFeatures(games, defaultPoints) {
  let season = null, scores = new Map(), pending = [];
  const ratings = new Map();
  const rating = (id) => ratings.get(id) ?? 1500;
  const stats = (id) => scores.get(id) ?? { count: 0, scored: 0, allowed: 0 };
  function record(game) {
    const delta = 20 * (game.win - logistic(eloSlope * (game.replayDiff + 0.6 * game.venue)));
    ratings.set(game.home, rating(game.home) + delta);
    ratings.set(game.away, rating(game.away) - delta);
    for (const [id, scored, allowed] of [[game.home, game.homePoints, game.awayPoints], [game.away, game.awayPoints, game.homePoints]]) {
      const prior = stats(id);
      scores.set(id, { count: prior.count + 1, scored: prior.scored + scored, allowed: prior.allowed + allowed });
    }
  }
  for (let index = 0; index < games.length;) {
    const first = games[index];
    // Wait a full day after kickoff, using the start of the next forecast day
    // as the cutoff. Historical rows lack a reliable finalization timestamp.
    const cutoff = Date.parse(first.date + "T00:00:00Z") - 86400_000;
    for (const game of pending.filter((g) => g.start <= cutoff)) record(game);
    pending = pending.filter((g) => g.start > cutoff);
    if (first.season !== season) {
      season = first.season;
      scores = new Map();
      for (const [team, rating] of ratings) ratings.set(team, 1500 + 0.75 * (rating - 1500));
    }
    let end = index + 1;
    while (end < games.length && games[end].date === first.date && games[end].season === season) end++;
    const batch = games.slice(index, end);
    const average = (id, field) => (stats(id)[field] + 5 * defaultPoints) / (stats(id).count + 5);
    for (const game of batch) {
      game.providerDiff = validNumber(game.homeElo) && validNumber(game.awayElo) ? (game.homeElo - game.awayElo) / 100 : null;
      game.replayDiff = (rating(game.home) - rating(game.away)) / 100;
      // Strictly previous UTC days. Same-day outcomes cannot enter these features.
      game.totalEstimate = (average(game.home, "scored") + average(game.away, "allowed") +
        average(game.away, "scored") + average(game.home, "allowed")) / 2;
    }
    pending.push(...batch);
    index = end;
  }
}

function fit(games, feature) {
  let slope = eloSlope, home = 0.35;
  for (let iteration = 0; iteration < 40; iteration++) {
    let gradientA = 0, gradientB = 0, aa = 0, ab = 0, bb = 0;
    for (const game of games) {
      const x = game[feature], h = game.venue;
      const p = logistic(slope * x + home * h), w = p * (1 - p);
      gradientA += (game.win - p) * x;
      gradientB += (game.win - p) * h;
      aa += w * x * x;
      ab += w * x * h;
      bb += w * h * h;
    }
    const determinant = aa * bb - ab * ab;
    if (!(determinant > 0)) throw new Error("Insufficient rating or venue variation to calibrate.");
    const deltaA = (bb * gradientA - ab * gradientB) / determinant;
    const deltaB = (aa * gradientB - ab * gradientA) / determinant;
    slope += deltaA;
    home += deltaB;
    if (Math.max(Math.abs(deltaA), Math.abs(deltaB)) < 1e-9) break;
  }
  return { slope, homeLogOdds: home, homeEloPoints: home / slope * 100 };
}

function metrics(games, predict) {
  const rows = games.map((game) => {
    const p = Math.max(1e-12, Math.min(1 - 1e-12, predict(game)));
    return { p, win: game.win };
  });
  return {
    games: rows.length,
    brier: mean(rows.map(({ p, win }) => (p - win) ** 2)),
    logLoss: mean(rows.map(({ p, win }) => -Math.log(win ? p : 1 - p))),
    accuracy: mean(rows.map(({ p, win }) => p === 0.5 ? 0.5 : Number((p > 0.5) === Boolean(win)))),
    calibration: Array.from({ length: 10 }, (_, i) => {
      const bin = rows.filter(({ p }) => Math.floor(p * 10) === i);
      return { count: bin.length, predicted: mean(bin.map(({ p }) => p)), observed: mean(bin.map(({ win }) => win)) };
    }),
  };
}

function empiricalForecast(sample, observations, offset, select) {
  const evaluated = observations.map((game) => {
    const actual = game.homePoints + game.awayPoints;
    const candidates = select(sample, game).map((prior) => Math.max(1, Math.round(offset(prior, game))))
      .sort((a, b) => a - b);
    if (!candidates.length) throw new Error("Empty historical score distribution.");
    const n = candidates.length;
    // Empirical CRPS: mean absolute error across the distribution, minus half
    // the expected absolute difference of two draws from it.
    const spread = candidates.reduce((sum, value, i) => sum + (2 * i - n + 1) * value, 0) / (n * n);
    const lower = candidates[Math.floor(n * 0.1)], upper = candidates[Math.floor(n * 0.9)];
    return { crps: mean(candidates.map((v) => Math.abs(v - actual))) - spread,
      covered: Number(actual >= lower && actual <= upper), width: upper - lower };
  });
  return { games: evaluated.length, crps: mean(evaluated.map((r) => r.crps)),
    intervalCoverage: mean(evaluated.map((r) => r.covered)), intervalWidth: mean(evaluated.map((r) => r.width)) };
}

function smoothedForecast(observations, low, high) {
  // Same discrete positive-total approximation used by probabilityModel.ts.
  const scale = (high - low) / (2 * Math.log(9));
  const evaluated = observations.map((game) => {
    const center = game.totalEstimate + (low + high) / 2;
    const excluded = logistic((0.5 - center) / scale);
    const cdf = (score) => (logistic((score + 0.5 - center) / scale) - excluded) / (1 - excluded);
    const actual = game.homePoints + game.awayPoints;
    let crps = 0, lower = null, upper = null;
    for (let score = 1; score <= Math.max(1000, actual + 100); score++) {
      const probability = cdf(score);
      crps += (probability - Number(actual <= score)) ** 2;
      if (lower === null && probability >= 0.1) lower = score;
      if (upper === null && probability >= 0.9) upper = score;
    }
    return { crps, covered: Number(actual >= lower && actual <= upper), width: upper - lower };
  });
  return { games: evaluated.length, crps: mean(evaluated.map((g) => g.crps)), intervalCoverage: mean(evaluated.map((g) => g.covered)), intervalWidth: mean(evaluated.map((g) => g.width)) };
}

function validate(games, lastTrainingSeason, firstTestSeason, warmupSeason) {
  const covered = games.filter((game) => game.providerDiff !== null && game.season > warmupSeason);
  const train = covered.filter((game) => game.season <= lastTrainingSeason);
  const validation = covered.filter((game) => game.season > lastTrainingSeason && game.season < firstTestSeason);
  const test = covered.filter((game) => game.season >= firstTestSeason);
  if (!train.length || !test.length) throw new Error("Missing training or test games.");
  const provider = fit(train, "providerDiff"), replay = fit(train, "replayDiff");
  const homeRate = mean(train.filter(({ venue }) => venue).map(({ win }) => win));
  const venueLogOdds = Math.log(homeRate / (1 - homeRate));
  const models = {
    coinFlip: () => 0.5,
    venueOnly: (g) => g.venue ? homeRate : 0.5,
    standardElo: (g) => logistic(eloSlope * g.providerDiff),
    standardEloWithVenue: (g) => logistic(eloSlope * g.providerDiff + venueLogOdds * g.venue),
    calibratedProviderElo: (g) => logistic(provider.slope * g.providerDiff + provider.homeLogOdds * g.venue),
    calibratedReplayElo: (g) => logistic(replay.slope * g.replayDiff + replay.homeLogOdds * g.venue),
  };
  const groups = { all: test, neutral: test.filter((g) => !g.venue), postseason: test.filter((g) => g.postseason), tournament: test.filter((g) => g.tournament) };
  const total = (g) => g.homePoints + g.awayPoints;
  const historicalTotals = train.filter((g) => !g.venue && g.postseason);
  const priorMean = mean(historicalTotals.map(total));
  const residuals = historicalTotals.map((g) => total(g) - g.totalEstimate).sort((a, b) => a - b);
  const low = residuals[Math.floor(residuals.length * 0.1)], high = residuals[Math.floor(residuals.length * 0.9)];
  const testTotals = test.filter((g) => !g.venue && g.postseason);
  const favoriteWon = (g) => g.providerDiff === 0 ? null : (g.providerDiff > 0) === Boolean(g.win);
  const conditional = (sample, game) => {
    const sameOutcome = sample.filter((prior) => favoriteWon(prior) === favoriteWon(game));
    return sameOutcome.length >= 30 ? sameOutcome : sample;
  };
  const pooled = (sample) => sample;
  const scoreForecasts = (observations) => ({
    historicalDistribution: empiricalForecast(historicalTotals, observations, (prior) => total(prior), pooled),
    teamAverageResiduals: empiricalForecast(historicalTotals, observations, (prior, game) => game.totalEstimate + total(prior) - prior.totalEstimate, pooled),
    conditionalResiduals: empiricalForecast(historicalTotals, observations, (prior, game) => game.totalEstimate + total(prior) - prior.totalEstimate, conditional),
    smoothedPooledResiduals: smoothedForecast(observations, low, high),
  });
  const rollingTournament = [];
  for (const season of [...new Set(covered.map((g) => g.season))].sort((a, b) => a - b)) {
    if (season < warmupSeason + 3) continue;
    const previous = covered.filter((g) => g.season < season);
    const tournament = covered.filter((g) => g.season === season && g.tournament);
    if (!tournament.length) continue;
    const model = fit(previous, "providerDiff");
    rollingTournament.push({ season, standard: metrics(tournament, models.standardElo),
      calibrated: metrics(tournament, (g) => logistic(model.slope * g.providerDiff + model.homeLogOdds * g.venue)) });
  }
  return {
    trainGames: train.length, testGames: test.length,
    validationGames: validation.length,
    eligibleGames: games.length, pregameProviderCoverage: games.filter((g) => g.providerDiff !== null).length,
    parameters: { provider, replay },
    metrics: Object.fromEntries(Object.entries(groups).map(([group, sample]) => [group,
      Object.fromEntries(Object.entries(models).map(([model, predict]) => [model, metrics(sample, predict)]))])),
    validationMetrics: Object.fromEntries(Object.entries(models).map(([model, predict]) => [model, metrics(validation, predict)])),
    rollingTournament,
    combinedScore: {
      trainingNeutralPostseasonGames: historicalTotals.length, testNeutralPostseasonGames: testTotals.length,
      historicalMean: priorMean, historicalMeanMAE: mean(testTotals.map((g) => Math.abs(total(g) - priorMean))),
      pregameTeamAverageMAE: mean(testTotals.map((g) => Math.abs(total(g) - g.totalEstimate))),
      empirical80PercentInterval: [low, high],
      observedCoverage: mean(testTotals.map((g) => Number(total(g) >= g.totalEstimate + low && total(g) <= g.totalEstimate + high))),
      validationDistributions: scoreForecasts(validation.filter((g) => !g.venue && g.postseason)),
      testDistributions: scoreForecasts(testTotals),
      tournamentScores: test.filter((g) => g.tournament).map(total),
      championshipScores: test.filter((g) => g.championship).map(total),
    },
  };
}

async function main() {
  if (!key) throw new Error("Configure CFBD_API_KEY in .env.local before starting provider acquisition.");
  const football = await get("football", "/ratings/elo", { year: 2026, seasonType: "both" }, true);
  const basketball = await get("basketball", "/ratings/elo", { season: 2027 }, true);
  const fbs = await get("football", "/teams/fbs", { year: 2026 }, true);
  const field = await get("football", "/playoffs/cfp/participants", { year: 2026 }, true);
  const basketballDirectory = await get("basketball", "/teams/directory", { season: 2027 }, true);
  const footballNames = new Set(football.filter((r) => validNumber(r.elo)).map((r) => r.team));
  const basketballIds = new Set(basketball.filter((r) => validNumber(r.elo)).map((r) => r.teamId));
  console.log(JSON.stringify({ coverage: {
    football: { rows: football.length, finiteElo: footballNames.size, fbsTeams: fbs.length,
      missingFbs: fbs.filter((team) => !footballNames.has(team.school)).map((team) => team.school),
      cfpTeams: field.length, missingCfp: field.filter((p) => !footballNames.has(p.team.school)).map((p) => p.team.school) },
    basketball: { rows: basketball.length, finiteElo: basketballIds.size, directoryTeams: basketballDirectory.teams.length,
      missingDirectoryTeams: basketballDirectory.teams.filter((team) => !basketballIds.has(team.id)).map((team) => team.school) },
  } }, null, 2));
  for (const sport of ["football", "basketball"]) {
    const first = sport === "football" ? 2017 : 2018;
    const last = sport === "football" ? 2025 : 2026;
    let games = [];
    for (let season = first; season <= last; season++) {
      const raw = sport === "football"
        ? await get(sport, "/games", { year: season, seasonType: "both", classification: "fbs" })
        : await basketballGames(season);
      games.push(...normalize(sport, raw));
    }
    games = [...new Map(games.map((game) => [game.id, game])).values()].sort((a, b) => a.start - b.start || a.id - b.id);
    addPregameFeatures(games, sport === "football" ? 28 : 72);
    console.log(JSON.stringify({ sport, ...validate(games, last - 3, last - 1, first) }, null, 2));
  }
}

if (process.argv.includes("--self-check")) {
  // Mathematical symmetry and a deliberately tiny synthetic calibration fixture.
  const games = Array.from({ length: 2000 }, (_, i) => {
    const x = (i % 9 - 4) / 2, venue = i % 2;
    const p = logistic(0.7 * x + 0.4 * venue);
    return { providerDiff: x, venue, win: Number(((i * 331) % 1999) / 1999 < p) };
  });
  const fitResult = fit(games, "providerDiff");
  if (Math.abs(fitResult.slope - 0.7) > 0.12 || Math.abs(fitResult.homeLogOdds - 0.4) > 0.2) throw new Error("Calibration self-check failed.");
  if (Math.abs(logistic(1.2) + logistic(-1.2) - 1) > 1e-12) throw new Error("Neutral symmetry check failed.");
  const fixtures = ["2025-09-01T23:00:00Z", "2025-09-02T01:00:00Z", "2025-09-03T12:00:00Z"].map((date) => ({
    season: 2025, date: date.slice(0, 10), start: Date.parse(date), home: 1, away: 2,
    homePoints: 70, awayPoints: 10, homeElo: null, awayElo: null, venue: 0, win: 1,
  }));
  addPregameFeatures(fixtures, 28);
  if (fixtures[0].replayDiff !== 0 || fixtures[1].replayDiff !== 0 || fixtures[2].replayDiff <= 0 ||
    fixtures[0].totalEstimate !== fixtures[1].totalEstimate || fixtures[2].totalEstimate <= fixtures[1].totalEstimate) {
    throw new Error("Pregame cutoff self-check failed.");
  }
  console.log("Synthetic calibration, neutral symmetry, and pregame cutoff checks passed.");
} else {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
