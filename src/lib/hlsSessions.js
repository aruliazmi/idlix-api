'use strict';

// One HLS relay session per /stream call. Holds claim/renewal tokens and the
// current Pentos manifest token so an expired token can be refreshed by
// re-claiming and redeeming again.

const crypto = require('crypto');
const { BASE_URL } = require('../config/env');
const { browserFetch } = require('./cfBypass/cookieHarvester');
const { getCookies } = require('./authSession');

const TTL_MS = 8 * 60 * 60 * 1000;
const sessions = new Map();

function stripQuery(rawUrl) {
  const u = new URL(rawUrl);
  return { path: `${u.origin}${u.pathname}`, query: u.search.replace(/^\?/, '') };
}

function pickIndonesian(subs) {
  if (!Array.isArray(subs) || !subs.length) return null;
  const norm = (v) => String(v || '').toLowerCase();
  const hit = subs.find(s => norm(s.lang) === 'id' || norm(s.lang).startsWith('id-'))
    || subs.find(s => /indones/i.test(s.label || '') || /indones/i.test(s.lang || ''));
  if (!hit) return null;
  const url = hit.url || hit.path;
  if (!url) return null;
  return { lang: 'id', label: 'Indonesian', url };
}

function createSession({ videoId, manifestUrl, claim, renewalToken, progressToken, redeemUrl, referer, subtitles, durationSec }) {
  const { path, query } = stripQuery(manifestUrl);
  const id = crypto.randomBytes(9).toString('base64url');
  const s = {
    id,
    videoId,
    manifestPath: path,
    tokenQuery: query,
    claim,
    renewalToken,
    progressToken,
    redeemUrl,
    referer,
    subtitle: pickIndonesian(subtitles),
    durationSec: Number(durationSec) || 0,
    expiresAt: Date.now() + TTL_MS,
    refreshing: null,
  };
  sessions.set(id, s);
  return s;
}

function getSession(id) {
  const s = sessions.get(id);
  if (!s) return null;
  if (Date.now() > s.expiresAt) {
    sessions.delete(id);
    return null;
  }
  return s;
}

function isManifestPath(session, url) {
  try {
    return new URL(url).pathname === new URL(session.manifestPath).pathname;
  } catch (_) {
    return false;
  }
}

function redeemPath(redeemUrl) {
  if (/^https?:\/\//i.test(redeemUrl)) return redeemUrl;
  return `${BASE_URL}/api${redeemUrl.startsWith('/') ? '' : '/'}${redeemUrl}`;
}

async function refreshSession(s) {
  if (s.refreshing) return s.refreshing;

  s.refreshing = (async () => {
    const cookies = await getCookies();
    const headers = {
      'accept': '*/*',
      'content-type': 'application/json',
      'origin': BASE_URL,
      'referer': s.referer || `${BASE_URL}/`,
    };

    const rr = await browserFetch(`${BASE_URL}/api/watch/session/refresh-claim`, {
      method: 'POST',
      cookies,
      headers,
      body: JSON.stringify({
        renewalToken: s.renewalToken,
        ...(s.progressToken ? { progressToken: s.progressToken } : {}),
      }),
    });
    let rc = null;
    try { rc = JSON.parse(rr.text || '{}'); } catch (_) {}
    if (!rr.ok || !rc?.claim) {
      throw new Error(`refresh-claim failed (${rr.status}): ${(rr.text || '').slice(0, 120)}`);
    }

    const rv = await browserFetch(redeemPath(rc.redeemUrl || s.redeemUrl), {
      method: 'POST',
      cookies,
      headers,
      body: JSON.stringify({ claim: rc.claim, mode: 'browser' }),
    });
    let pd = null;
    try { pd = JSON.parse(rv.text || '{}'); } catch (_) {}
    if (!rv.ok || pd?.code !== 'ok' || !pd?.url) {
      throw new Error(`redeem failed (${rv.status}): ${(rv.text || '').slice(0, 120)}`);
    }

    const { path, query } = stripQuery(pd.url);
    s.manifestPath = path;
    s.tokenQuery = query;
    s.claim = rc.claim;
    s.renewalToken = rc.renewalToken || s.renewalToken;
    s.progressToken = rc.progressToken || s.progressToken;
    s.redeemUrl = rc.redeemUrl || s.redeemUrl;
    s.refreshedAt = Date.now();
    console.log(`[hls] token refreshed for ${s.videoId} (session ${s.id})`);
  })().finally(() => { s.refreshing = null; });

  return s.refreshing;
}

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (now > s.expiresAt) sessions.delete(id);
}, 10 * 60 * 1000).unref?.();

module.exports = { createSession, getSession, refreshSession, isManifestPath, stripQuery, pickIndonesian };
