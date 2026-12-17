# osu! Beatmap Finder backend

GitHub Pages serves the frontend at `/osu/`. Visitors enter a rank to search osu!standard without signing in. The API uses server-side client credentials to access [osu! API v2](https://osu.ppy.sh/docs/index.html#client-credentials-grant). The same handler runs in Wrangler locally and as a Vercel Node.js function in production.

## Local development

1. Create an OAuth application in [osu! account settings](https://osu.ppy.sh/home/account/edit). The client credentials grant has no browser redirect.
2. Create `_osu-api/.dev.vars` locally with `OSU_CLIENT_ID` and `OSU_CLIENT_SECRET` as separate `KEY=value` lines. Git ignores this file.
3. Run `npx wrangler dev --ip 127.0.0.1 --port 8787` from `_osu-api`.
4. From the repository root, run `python -m http.server 8000 --bind 127.0.0.1 --directory osu` and open [the local preview](http://127.0.0.1:8000/).

## Production

1. Link `_osu-api` to the Vercel API project using `npx vercel link`.
2. Set `OSU_CLIENT_ID` and `OSU_CLIENT_SECRET` as Production Secrets in the Vercel project. Keep the local `.dev.vars` file out of deploy uploads and Git.
3. From `_osu-api`, run `npx vercel deploy --prod`. The public API route is `/recommendations`.
4. Set the `osu-api` meta tag's `content` in `osu/index.html` to the production API origin, then publish through GitHub Pages. If the site origin changes, set `ALLOWED_ORIGINS` in Vercel to the new origin.

## Rank coverage

The first 10,000 ranks use the global performance leaderboard when it yields players. Other searches use a random sample of up to 350 distinct players from the latest public passes in the selected game mode. The Worker looks up their current global ranks in batches and reuses that player pool for three minutes. It prefers players within 10% of the target and can fill the sample from within 25%. Any positive rank is searchable, with results depending on recent activity and the ranks available in that mode. Unranked accounts have no global rank to match.

Each search combines the top five plays of up to 20 players. Repeated map difficulties keep their player links and appear first, with the highest play pp breaking ties.

Mod filters take up to five matching plays from each sampled player's top 100. Plays must use every required mod and cannot use any excluded mod. The combined Double Time / Nightcore option matches either DT or NC.
