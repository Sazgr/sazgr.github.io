const OSU = "https://osu.ppy.sh";
const MODES = new Set(["osu", "taiko", "fruits", "mania"]);
const FILTER_MODS = new Set(["HR", "DT", "HD", "FL", "EZ"]);
const LEADERBOARD_LIMIT = 10000;
const PAGE_SIZE = 50;
const SAMPLE_SIZE = 20;
const SCORES_PER_PLAYER = 5;
const FILTER_SCORE_LIMIT = 100;
const SCORE_REQUEST_BATCH_SIZE = 5;
const LEADERBOARD_PAGE_LIMIT = 5;
const RECENT_PLAYER_LIMIT = 350;
const cache = new Map();
let token;

class UpstreamError extends Error {
  constructor(status) {
    super(`osu! returned HTTP ${status}`);
    this.status = status;
  }
}

async function cached(key, ttl, load) {
  const previous = cache.get(key);
  if (previous?.expires > Date.now()) return previous.value;

  const value = await load();
  cache.delete(key);
  if (cache.size >= 256) cache.delete(cache.keys().next().value);
  cache.set(key, { expires: Date.now() + ttl, value });
  return value;
}

async function fetchJson(path, options) {
  const response = await fetch(new URL(path, OSU), {
    ...options,
    headers: {
      ...options.headers,
      "User-Agent": "osu-beatmap-finder/1.0 (+https://sazgr.github.io/osu/)",
    },
    signal: AbortSignal.timeout(8000),
    redirect: "manual",
  });
  if (!response.ok) {
    const error = new UpstreamError(response.status);
    if (response.status === 429) {
      error.retryAfter = response.headers.get("retry-after");
    }
    throw error;
  }
  return response.json();
}

async function accessToken(env) {
  if (token?.expires > Date.now()) return token.value;

  const data = await fetchJson("/oauth/token", {
    method: "POST",
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: env.OSU_CLIENT_ID,
      client_secret: env.OSU_CLIENT_SECRET,
      grant_type: "client_credentials",
      scope: "public",
    }),
  });
  if (!data.access_token || !Number.isFinite(data.expires_in)) throw new UpstreamError(502);
  token = { value: data.access_token, expires: Date.now() + (data.expires_in - 60) * 1000 };
  return token.value;
}

async function api(path, env) {
  const currentToken = await accessToken(env);
  const request = (value) => fetchJson(`/api/v2${path}`, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${value}`,
      "x-api-version": "20220705",
    },
  });

  try {
    return await request(currentToken);
  } catch (error) {
    if (error.status !== 401) throw error;
    if (token?.value === currentToken) token = undefined;
    return request(await accessToken(env));
  }
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function sample(values, count) {
  const pool = [...values];
  for (let index = 0; index < Math.min(count, pool.length); index++) {
    const pick = index + Math.floor(Math.random() * (pool.length - index));
    [pool[index], pool[pick]] = [pool[pick], pool[index]];
  }
  return pool.slice(0, count);
}

function rankedPlayer(user, rank) {
  if (!positiveInteger(user?.id) || typeof user.username !== "string" || !positiveInteger(rank)) return null;
  return { id: user.id, name: user.username, rank };
}

async function leaderboardPlayers(rank, mode, env) {
  const radius = Math.max(100, Math.round(rank * .1));
  const firstPage = Math.ceil(Math.max(1, rank - radius) / PAGE_SIZE);
  const lastPage = Math.ceil(Math.min(LEADERBOARD_LIMIT, rank + radius) / PAGE_SIZE);
  const pageNumbers = Array.from({ length: lastPage - firstPage + 1 }, (_, index) => firstPage + index);

  const pages = await Promise.all(sample(pageNumbers, LEADERBOARD_PAGE_LIMIT).map(async (page) => {
    const path = `/rankings/${mode}/global?cursor%5Bpage%5D=${page}`;
    const { ranking } = await cached(path, 60000, () => api(path, env));
    return ranking.map((row) => rankedPlayer(row.user, row.global_rank));
  }));
  const players = pages.flat().filter((player) => player && Math.abs(player.rank - rank) <= radius);
  const unique = new Map(players.map((player) => [player.id, player]));
  return sample(unique.values(), SAMPLE_SIZE);
}

function recentPlayers(mode, env) {
  return cached(`recent:${mode}`, 180000, async () => {
    const { scores } = await api(`/scores?ruleset=${mode}`, env);
    const uniqueIds = new Set(scores.map((score) => score.user_id).filter(positiveInteger));
    const ids = sample(uniqueIds, RECENT_PLAYER_LIMIT);
    const groups = [];
    for (let start = 0; start < ids.length; start += PAGE_SIZE) {
      groups.push(ids.slice(start, start + PAGE_SIZE));
    }

    const batches = await Promise.all(groups.map(async (group) => {
      const params = new URLSearchParams(group.map((id) => ["ids[]", String(id)]));
      const { users } = await api(`/users?${params}`, env);
      return users.map((user) => rankedPlayer(user, user.statistics_rulesets?.[mode]?.global_rank)).filter(Boolean);
    }));
    return batches.flat();
  });
}

function nearbyPlayers(players, rank) {
  const within = (fraction) => players.filter((player) => Math.abs(player.rank - rank) <= rank * fraction);
  const closest = sample(within(.1), SAMPLE_SIZE);
  if (closest.length === SAMPLE_SIZE) return closest;

  const wider = within(.25).filter((player) => Math.abs(player.rank - rank) > rank * .1);
  return [...closest, ...sample(wider, SAMPLE_SIZE - closest.length)];
}

function scoreMap(score) {
  const { beatmap, beatmapset } = score;
  if (!positiveInteger(beatmap?.id) || !positiveInteger(beatmapset?.id) || !Number.isFinite(score.pp)) return null;

  const cover = beatmapset.covers?.["cover@2x"] || beatmapset.covers?.cover;
  return {
    id: beatmap.id,
    setId: beatmapset.id,
    title: beatmapset.title_unicode || beatmapset.title,
    artist: beatmapset.artist_unicode || beatmapset.artist,
    difficulty: beatmap.version,
    stars: Number.isFinite(beatmap.difficulty_rating) ? beatmap.difficulty_rating : null,
    cover: typeof cover === "string" && cover.startsWith("https://assets.ppy.sh/") ? cover : null,
    play: {
      pp: score.pp,
      accuracy: Number.isFinite(score.accuracy) ? score.accuracy : null,
      mods: (score.mods ?? []).map((mod) => mod.acronym).filter(Boolean),
    },
  };
}

function matchesMod(mods, selectedMod) {
  return mods.includes(selectedMod) || (selectedMod === "DT" && mods.includes("NC"));
}

function normalizeModFilters(values) {
  return [...new Set(values.filter(Boolean).map((mod) => mod === "NC" ? "DT" : mod))];
}

async function recommendations(rank, mode, { required, excluded }, env) {
  let source = "leaderboard";
  let players = rank <= LEADERBOARD_LIMIT ? await leaderboardPlayers(rank, mode, env) : [];
  if (!players.length) {
    source = "recent";
    players = nearbyPlayers(await recentPlayers(mode, env), rank);
  }

  const batches = [];
  const limit = required.length || excluded.length ? FILTER_SCORE_LIMIT : SCORES_PER_PLAYER;
  for (let start = 0; start < players.length; start += SCORE_REQUEST_BATCH_SIZE) {
    const group = players.slice(start, start + SCORE_REQUEST_BATCH_SIZE);
    const scoresByPlayer = await Promise.all(group.map(async (player) => {
      const path = `/users/${player.id}/scores/best?mode=${mode}&limit=${limit}`;
      const scores = await cached(path, 300000, async () => {
        const raw = await api(path, env);
        return raw.map(scoreMap).filter(Boolean).sort((a, b) => b.play.pp - a.play.pp);
      });
      return scores.filter(({ play }) =>
        required.every((mod) => matchesMod(play.mods, mod)) && !excluded.some((mod) => matchesMod(play.mods, mod)))
        .slice(0, SCORES_PER_PLAYER)
        .map(({ play, ...map }) => ({ ...map, plays: [{ ...player, ...play }] }));
    }));
    batches.push(...scoresByPlayer);
  }

  const uniqueMaps = new Map();
  for (const map of batches.flat()) {
    const existing = uniqueMaps.get(map.id);
    if (existing) existing.plays.push(...map.plays);
    else uniqueMaps.set(map.id, map);
  }
  const maps = [...uniqueMaps.values()];
  for (const map of maps) {
    map.plays.sort((a, b) => b.pp - a.pp);
    const seen = new Set();
    map.plays = map.plays.filter((play) => {
      if (seen.has(play.id)) return false;
      seen.add(play.id);
      return true;
    });
  }
  maps.sort((a, b) => b.plays.length - a.plays.length || b.plays[0].pp - a.plays[0].pp);
  return { rank, source, playerCount: batches.filter((batch) => batch.length).length, maps };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const allowedOrigins = (env.ALLOWED_ORIGINS ?? "").split(",").map((item) => item.trim());
    const headers = { Vary: "Origin", "Cache-Control": "no-store" };
    if (origin && allowedOrigins.includes(origin)) headers["Access-Control-Allow-Origin"] = origin;

    const reply = (body, status = 200) => Response.json(body, { status, headers });
    if (origin && !allowedOrigins.includes(origin)) return reply({ error: "Origin is not allowed." }, 403);
    if (url.pathname !== "/recommendations") return reply({ error: "Unknown endpoint." }, 404);
    if (request.method !== "GET") {
      headers.Allow = "GET";
      return reply({ error: "Use GET to fetch recommendations." }, 405);
    }

    const rankInput = url.searchParams.get("rank");
    const rank = Number(rankInput);
    const mode = url.searchParams.get("mode") ?? "osu";
    const required = normalizeModFilters(url.searchParams.getAll("mod"));
    const excluded = normalizeModFilters(url.searchParams.getAll("exclude"));
    if (!/^\d+$/.test(rankInput ?? "") || !positiveInteger(rank)) {
      return reply({ error: "Enter a positive whole rank." }, 400);
    }
    if (!MODES.has(mode)) return reply({ error: "Invalid osu! mode." }, 400);
    if ([...required, ...excluded].some((mod) => !FILTER_MODS.has(mod))) {
      return reply({ error: "Invalid osu! mod." }, 400);
    }
    if (required.some((mod) => excluded.includes(mod))) {
      return reply({ error: "A required mod is also excluded." }, 400);
    }
    if (!positiveInteger(Number(env.OSU_CLIENT_ID)) || !env.OSU_CLIENT_SECRET) {
      return reply({ error: "The recommendation service is waiting for setup." }, 503);
    }

    try {
      await accessToken(env);
      return reply(await recommendations(rank, mode, { required, excluded }, env));
    } catch (error) {
      if (error.status === 429) {
        if (error.retryAfter) headers["Retry-After"] = error.retryAfter;
        return reply({ error: "osu! is busy. Try again in a minute." }, 429);
      }
      return reply({ error: "Could not load data from osu!. Try again in a moment." }, 502);
    }
  },
};
