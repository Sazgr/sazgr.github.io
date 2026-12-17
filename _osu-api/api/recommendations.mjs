import worker from "../worker.mjs";

export default {
  fetch(request) {
    const url = new URL(request.url);
    url.pathname = "/recommendations";
    const upstream = new Request(url, { method: request.method, headers: request.headers });

    return worker.fetch(upstream, {
      OSU_CLIENT_ID: process.env.OSU_CLIENT_ID,
      OSU_CLIENT_SECRET: process.env.OSU_CLIENT_SECRET,
      ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS ?? "https://sazgr.github.io",
    });
  },
};
