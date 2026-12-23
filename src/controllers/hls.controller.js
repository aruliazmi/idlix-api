'use strict';

// HLS relay. The upstream manifest and every segment require the ?t=...&pm=browser
// token on each request, which normal players do not forward to child URIs.
// This rewrites all URIs (variants, maps, keys, segments) through this relay and
// refreshes an expired session token once when upstream answers 401.

const { Readable } = require('stream');
const { getSession, refreshSession, isManifestPath } = require('../lib/hlsSessions');

const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

function publicBase(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

function isPrivateHost(hostname) {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(127|10)\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  return false;
}

function relayUrl(req, abs, ctx, name) {
  const base = ctx.sid ? `${publicBase(req)}/media/${ctx.sid}` : `${publicBase(req)}/media`;
  const tail = ctx.sid ? '' : `&k=${encodeURIComponent(ctx.token)}`;
  return `${base}/${name}?u=${encodeURIComponent(abs)}${tail}`;
}

function rewritePlaylist(text, manifestUrl, req, ctx) {
  const isMaster = text.includes('#EXT-X-STREAM-INF');

  const rewriteUri = (raw, name) => {
    try {
      const abs = new URL(raw, manifestUrl).toString();
      return relayUrl(req, abs, ctx, name);
    } catch (_) {
      return raw;
    }
  };

  const lines = text
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) {
        // The trailing name is cosmetic — players such as ffmpeg sniff the
        // segment extension before fetching, and reject extensionless URLs.
        return line.replace(/URI="([^"]+)"/g, (m, u) => {
          const name = t.startsWith('#EXT-X-MEDIA') ? 'playlist.m3u8'
            : t.startsWith('#EXT-X-MAP') ? 'init.mp4'
            : 'key.bin';
          return `URI="${rewriteUri(u, name)}"`;
        });
      }
      return rewriteUri(t, isMaster ? 'playlist.m3u8' : 'seg.m4s');
    });

  // Subtitles are NOT injected as an HLS rendition — the web player attaches
  // the API's subtitle file as a native <track> (its own cue timeline).
  return lines.join('\n');
}

async function fetchUpstream(url, range) {
  const headers = { 'user-agent': CHROME_UA, 'accept': '*/*' };
  if (range) headers.range = range;
  return fetch(url, { headers, redirect: 'follow' });
}

async function proxy(req, res) {
  const sid = String(req.params.sid || '');
  const name = String(req.params.name || '');
  const rawUrl = String(req.query.u || '');
  const legacyToken = String(req.query.k || '');

  const session = sid ? getSession(sid) : null;
  if (sid && !session) {
    return res.status(404).json({ success: false, message: 'Stream session expired — request /stream again' });
  }

  // Subtitle rendition endpoints (no ?u needed).
  if (session && name === 'subs.m3u8') {
    if (!session.subtitle) return res.status(404).json({ success: false, message: 'no subtitle' });
    const dur = Math.max(1, Math.ceil(session.durationSec || 3600));
    res.set('Content-Type', 'application/vnd.apple.mpegurl');
    res.set('Cache-Control', 'no-store');
    res.set('Access-Control-Allow-Origin', '*');
    return res.send([
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-TARGETDURATION:${dur}`,
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      `#EXTINF:${dur},`,
      'subs.vtt',
      '#EXT-X-ENDLIST',
      '',
    ].join('\n'));
  }

  if (session && name === 'subs.vtt') {
    if (!session.subtitle) return res.status(404).json({ success: false, message: 'no subtitle' });
    try {
      const r = await fetch(session.subtitle.url, { headers: { 'user-agent': CHROME_UA, accept: '*/*' }, redirect: 'follow' });
      const body = adjustVtt(await r.text(), Number(process.env.SUB_DELAY_MS || 0));
      res.set('Content-Type', 'text/vtt; charset=utf-8');
      res.set('Cache-Control', 'no-store');
      res.set('Access-Control-Allow-Origin', '*');
      return res.send(body);
    } catch (err) {
      return res.status(502).json({ success: false, message: `Subtitle fetch failed: ${err.message}` });
    }
  }

  let target;
  try {
    target = new URL(rawUrl);
  } catch (_) {
    return res.status(400).json({ success: false, message: 'Invalid u parameter' });
  }
  if (target.protocol !== 'https:' || isPrivateHost(target.hostname)) {
    return res.status(400).json({ success: false, message: 'Only public https URLs are allowed' });
  }

  const buildUrl = () => {
    let base = rawUrl;
    if (session && isManifestPath(session, rawUrl)) base = session.manifestPath;
    const u = new URL(base);
    const token = session ? session.tokenQuery : legacyToken;
    if (token) u.search = token;
    return u.toString();
  };

  let upstream;
  try {
    upstream = await fetchUpstream(buildUrl(), req.headers.range);
    // An expired Pentos token comes back as 401 or 403 depending on the host.
    if ((upstream.status === 401 || upstream.status === 403) && session && session.renewalToken) {
      console.log(`[hls] upstream ${upstream.status} on ${target.pathname} — refreshing token for session ${sid}`);
      await refreshSession(session);
      upstream = await fetchUpstream(buildUrl(), req.headers.range);
    }
  } catch (err) {
    return res.status(502).json({ success: false, message: `Upstream fetch failed: ${err.message}` });
  }

  if (!upstream.ok && upstream.status !== 206) {
    return res.status(upstream.status).json({ success: false, message: `Upstream answered ${upstream.status}` });
  }

  const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
  const ctx = { sid: sid || session?.id || '', token: legacyToken };

  if (contentType.includes('mpegurl')) {
    const text = await upstream.text();
    res.set('Content-Type', 'application/vnd.apple.mpegurl');
    res.set('Cache-Control', 'no-store');
    res.set('Access-Control-Allow-Origin', '*');
    return res.send(rewritePlaylist(text, buildUrl(), req, ctx));
  }

  res.status(upstream.status);
  const fallbackType = /\.(m4s|mp4)$/i.test(name) ? 'video/mp4' : 'application/octet-stream';
  res.set('Content-Type', upstream.headers.get('content-type') || fallbackType);
  res.set('Cache-Control', 'no-store');
  res.set('Access-Control-Allow-Origin', '*');
  for (const h of ['content-range', 'accept-ranges', 'content-length']) {
    const v = upstream.headers.get(h);
    if (v) res.set(h, v);
  }

  if (!upstream.body) return res.end();
  Readable.fromWeb(upstream.body).pipe(res);
}

function parseVttTime(str) {
  const parts = str.split(':');
  let h = 0, m = 0, rest = '0';
  if (parts.length === 3) [h, m, rest] = parts;
  else [m, rest] = parts;
  return Math.round((Number(h) * 3600 + Number(m) * 60 + Number(rest)) * 1000);
}

function formatVttTime(ms) {
  ms = Math.max(0, ms);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const milli = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(milli).padStart(3, '0')}`;
}

function adjustVtt(vtt, delayMs) {
  let out = vtt;
  if (!/X-TIMESTAMP-MAP/.test(out)) {
    out = out.replace(/^(WEBVTT[^\n]*\n)/, `$1X-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:0\n`);
  }
  if (delayMs) {
    out = out.split('\n').map((line) => {
      if (!line.includes('-->')) return line;
      return line.replace(/(\d{1,2}:)?\d{2}:\d{2}\.\d{3}/g, (t) => formatVttTime(parseVttTime(t) + delayMs));
    }).join('\n');
  }
  return out;
}

async function debugExpire(req, res) {
  if (process.env.HLS_DEBUG !== '1') return res.status(404).json({ success: false });
  const s = getSession(String(req.params.sid));
  if (!s) return res.status(404).json({ success: false });
  s.tokenQuery = 't=expired-by-debug&pm=browser';
  return res.json({ success: true, id: s.id });
}

module.exports = { proxy, debugExpire };
