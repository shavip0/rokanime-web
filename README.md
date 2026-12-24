# Rokanime PWA + Cloudflare Worker (zero home server)

Static Arabic RTL anime PWA hosted on GitHub Pages, talking to a stateless Cloudflare Worker
that provides search, details, trailers, and a CORS video proxy with HTTP Range support
(including Web Crypto AES-128-CTR decryption for Mega).

## Layout

- `worker/worker.js` — Cloudflare Worker (zero dependencies, ES module, `compatibility_date = "2024-12-01"`).
- `worker/wrangler.toml` — worker name `rokanime-worker`.
- `worker/test/*.test.mjs` — Node test suite (`node --test test/*.test.mjs` from `worker/`).
- `docs/` — the static PWA for GitHub Pages at `https://shavip0.github.io/rokanime-web/`.
- `.github/workflows/pages.yml` — deploys `docs/` to GitHub Pages.

## Worker API

| Route | Purpose |
|---|---|
| `GET /healthz` | Health check |
| `GET /api/home` | Latest episodes + new anime |
| `GET /api/search?q=&genre=&year=` | Merged Animeify + Anime Witcher search with genre/year filter |
| `GET /api/anime?id=...&source=...&title=...` | Episode list with host flags |
| `GET /api/trailer?id=...&title=...` | YouTube trailer id (Anime Witcher → Animeify → Jikan) |
| `GET /api/related?id=...&title=...&relation_id=...` | Related seasons |
| `GET /api/resolve?animeId=...&episode=...&quality=...` | Resolve best host without proxying |
| `GET /api/watch?animeId=...&episode=...&quality=...` | Video stream proxy with `Range` support |

Every response carries CORS headers (`Access-Control-Allow-Origin: *`, exposed `Range`, `Content-Range`,
`Content-Length`, `Accept-Ranges`); `OPTIONS` returns 204.

## Deploy

```bash
cd worker
npx wrangler deploy        # prints https://rokanime-worker.<subdomain>.workers.dev
```

Then open the PWA and paste that URL in **الإعدادات → عنوان Worker**, or link with
`https://shavip0.github.io/rokanime-web/?worker=https://rokanime-worker.<subdomain>.workers.dev`.

## Local checks

```bash
node --check worker/worker.js
node --check docs/app.js
node --check docs/sw.js
cd worker && node --test test/*.test.mjs
```
