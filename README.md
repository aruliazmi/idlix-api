# IDLIX API

REST API for [IDLIX](https://z4.idlixku.com): movie and series catalog, detail, search, leaderboard, and playable stream URLs (HLS + subtitles).

Built with Express. Cloudflare protection is handled by a stealth browser service, and every play session is wrapped in an HLS relay so normal players (hls.js, VLC, ExoPlayer) can play it — the upstream CDN requires a token on every segment request, which players do not forward.

Based on [annurdien/IDLIX-API](https://github.com/annurdien/IDLIX-API), updated for the current site API (`z4.idlixku.com`).

## Requirements

- Node.js 18+
- A stealth browser service reachable at `STEALTH_API_URL`, exposing:
  - `POST /v1/request` — fetch a URL through a real Chromium session (Cloudflare cookies)
  - `POST /v1/turnstile` — solve a Turnstile widget for a site key
- An IDLIX account (username/password) — signed-in viewers skip the guest Turnstile gate on `/stream`

## Install

```bash
git clone https://github.com/aruliazmi/idlix-api.git
cd idlix-api
npm install
cp .env.example .env
# fill in .env (see Configuration)
npm start
```

Server listens on `127.0.0.1:$PORT` (default `3210`). Put a reverse proxy in front if it needs to be reachable from another host.

## Configuration

| Variable | Description |
|---|---|
| `PORT` | Listen port (default `3210`) |
| `IDLIX_BASE_URL` | Upstream site origin, no trailing slash (e.g. `https://z4.idlixku.com`) |
| `STEALTH_API_URL` | Stealth browser service URL (e.g. `http://127.0.0.1:8191`) |
| `IDLIX_USERNAME` / `IDLIX_PASSWORD` | IDLIX account for the authenticated playback flow |
| `PUBLIC_BASE_URL` | Public origin of this API, used to build relay URLs (`<PUBLIC_BASE_URL>/media/...`) |
| `CACHE_TTL_*` | Cache lifetime in hours per category (see `.env.example`) |

## Endpoints

| Method | Path | Description |
|---|---|---|
| GET | `/api/` | Status |
| GET | `/api/featured` | Featured titles |
| GET | `/api/cinemaxxi` | Recently added movies |
| GET | `/api/home` | Homepage content (flat) |
| GET | `/api/home/sections` | Homepage content grouped by section |
| GET | `/api/movie` | Movie list |
| GET | `/api/movie/page/:page` | Movie list (36 per page) |
| GET | `/api/movie/trending` | Trending movies |
| GET | `/api/movie/trending/:page` | Trending movies (paged) |
| GET | `/api/movie/:slug` | Movie detail (cast, genres, rating, …) |
| GET | `/api/movie/:slug/stream` | Movie stream (HLS relay URL + subtitles) |
| GET | `/api/series` | Series list |
| GET | `/api/series/page/:page` | Series list (36 per page) |
| GET | `/api/series/trending` | Trending series |
| GET | `/api/series/:slug` | Series detail (seasons summary, cast, …) |
| GET | `/api/series/:slug/season/:season` | Season with episode list |
| GET | `/api/series/:slug/season/:season/episode/:episode/stream` | Episode stream |
| GET | `/api/series/:slug/stream` | Stream for the first episode |
| GET | `/api/search?q=` | Search |
| GET | `/api/leaderboard` | Monthly leaderboard |
| GET | `/api/genre` | Genre list |
| GET | `/api/genre/:slug/:page` | Titles in a genre (36 per page), optional `?sort=releaseDate` |
| GET | `/api/country`, `/api/year`, `/api/network` | Same pattern as genre |
| GET | `/media/:sid/:name` | HLS relay (playlists, init, segments) |

### Examples

```bash
curl "http://127.0.0.1:3210/api/movie/klaus-2019"
curl "http://127.0.0.1:3210/api/series/black-clover-2017/season/2"
curl "http://127.0.0.1:3210/api/search?q=avengers"
curl "http://127.0.0.1:3210/api/movie/klaus-2019/stream"
```

Stream response:

```json
{
  "success": true,
  "data": {
    "streamUrl": "https://api.example.com/media/<sid>/playlist.m3u8?u=...",
    "rawStreamUrl": "https://e2e.majorplay.net/...",
    "subtitles": [{ "lang": "id", "label": "Indonesian", "url": "https://.../id.vtt" }],
    "videoId": "...",
    "title": "...",
    "durationSec": 4464,
    "maxHeight": 1080,
    "expiresAt": "..."
  }
}
```

## How streaming works

1. Resolve the content UUID (movie) or series/episode UUIDs (episode).
2. `POST /api/views/track` — analytics ping, failures ignored.
3. `GET /api/watch/play-info/...` — returns a gate token and an unlock countdown (~15 s).
4. Wait for the countdown, solving Turnstile only if the gate asks for it (not needed when signed in).
5. `POST /api/watch/session/claim` — returns a claim and a redeem URL.
6. Redeem on majorplay — returns the master manifest plus subtitle files.
7. The manifest is wrapped in a relay session (`/media/<sid>/...`): every child URI is rewritten through the relay with the token attached, and when upstream answers 401 the relay re-claims and redeems once, then retries.

Set `PUBLIC_BASE_URL` to the origin clients reach this API on, otherwise the relay URLs in `streamUrl` will be built with the wrong host.

## Notes

- Responses are cached in memory with the TTLs from `.env`; restarting the process clears the cache.
- Subtitle files are returned as upstream URLs (WebVTT) — no processing.
- `.env` is git-ignored; never commit credentials.
