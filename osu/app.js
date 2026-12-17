"use strict";

const form = document.querySelector("#finder");
const button = form.querySelector("button");
const status = document.querySelector("#status");
const results = document.querySelector("#results");
const resultsTitle = document.querySelector("#results-title");
const maps = document.querySelector("#maps");
const apiOrigin = ["localhost", "127.0.0.1"].includes(location.hostname)
  ? `http://${location.hostname}:8787`
  : document.querySelector('meta[name="osu-api"]').content;
const number = new Intl.NumberFormat();

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function osuLink(text, path) {
  const link = element("a", text);
  link.href = new URL(path, "https://osu.ppy.sh").href;
  return link;
}

function beatmapCard(map) {
  const card = element("li", "", "map");
  if (map.cover) {
    const cover = element("img", "", "cover");
    cover.src = map.cover;
    cover.alt = "";
    cover.loading = "lazy";
    card.append(cover);
  }

  const body = element("div", "", "map-body");
  const title = element("h3", "");
  title.append(osuLink(map.title, `/beatmapsets/${map.setId}#osu/${map.id}`));
  body.append(title, element("p", `${map.artist} · [${map.difficulty}]`));

  const { pp, accuracy, mods } = map.plays[0];
  const metrics = element("div", "", "metrics");
  metrics.append(element("strong", `${number.format(Math.round(pp))} pp`));
  if (map.stars !== null) metrics.append(element("span", `${map.stars.toFixed(2)} ★`));
  if (accuracy !== null) metrics.append(element("span", `${(accuracy * 100).toFixed(2)}%`));
  if (mods.length) metrics.append(element("span", `+${mods.join(" ")}`));

  const players = element("p", map.plays.length > 1 ? "Top play for " : "Played by ", "players");
  for (const [index, play] of map.plays.entries()) {
    if (index > 0) players.append(", ");
    players.append(osuLink(`${play.name} (#${number.format(play.rank)})`, `/users/${play.id}/osu`));
  }
  body.append(metrics, players);
  card.append(body);
  return card;
}

form.addEventListener("change", ({ target }) => {
  button.firstChild.textContent = "Find beatmaps ";
  if (target.type !== "checkbox" || !target.checked) return;

  const opposite = target.name === "mod" ? "exclude" : "mod";
  const paired = form.querySelector(`input[name="${opposite}"][value="${target.value}"]`);
  if (paired) paired.checked = false;
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (button.disabled) return;

  button.disabled = true;
  results.hidden = true;
  status.removeAttribute("data-error");
  status.textContent = "Finding players and their top plays…";

  try {
    if (!apiOrigin) throw new Error("The recommendation service is waiting for setup.");

    const params = new URLSearchParams(new FormData(form));
    const modLabel = (mod) => mod === "DT" ? "DT/NC" : mod;
    const required = params.getAll("mod").map(modLabel);
    const excluded = params.getAll("exclude").map(modLabel);
    const filters = [
      required.length ? `Requires ${required.join(" + ")}` : "",
      excluded.length ? `Excludes ${excluded.join(", ")}` : "",
    ].filter(Boolean).join(" · ");
    const url = new URL("/recommendations", apiOrigin);
    url.search = params.toString();
    const response = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(45000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "The recommendation service is unavailable.");

    if (!data.maps.length) {
      status.textContent = filters
        ? "No plays matched these filters in the sampled players’ top 100. Change the filters or shuffle the players."
        : "No nearby top plays were found. Try another rank or check back in a few minutes.";
      button.firstChild.textContent = "Shuffle maps ";
      return;
    }

    maps.replaceChildren(...data.maps.map(beatmapCard));
    resultsTitle.textContent = filters ? `Recommended beatmaps · ${filters}` : "Recommended beatmaps";
    results.hidden = false;
    const mapLabel = data.maps.length === 1 ? "beatmap" : "beatmaps";
    const playerLabel = data.playerCount === 1 ? "player" : "players";
    const sample = data.source === "recent" ? "recently active " : "";
    status.textContent = `${data.maps.length} ${mapLabel} from ${data.playerCount} ${sample}${playerLabel} near #${number.format(data.rank)}.`;
    button.firstChild.textContent = "Shuffle maps ";
  } catch (error) {
    status.setAttribute("data-error", "");
    status.textContent = error instanceof TypeError || error instanceof SyntaxError || error.name === "TimeoutError"
      ? "The recommendation service could not be reached. Try again in a moment."
      : error.message;
  } finally {
    button.disabled = false;
  }
});
