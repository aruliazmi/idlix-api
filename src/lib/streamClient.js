'use strict';

// Stream extraction. Every z4.idlixku.com call goes through browserFetch (the
// stealth Chromium page) because the site is behind Cloudflare; the final
// majorplay redeem also runs through it. Chain: resolve uuid -> views/track ->
// play-info (gate + countdown) -> wait -> claim -> redeem -> manifest + subs.

const { BASE_URL, STEALTH_API_URL, PUBLIC_BASE_URL } = require('../config/env');
const { browserFetch } = require('./cfBypass/cookieHarvester');
const { getCookies, getValidCookies } = require('./authSession');
const { createSession } = require('./hlsSessions');

const UA = 'Mozilla/5.0 (Linux; Android 6.0; Nexus 5 Build/MRA58N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Mobile Safari/537.36';

function parseJson(result) {
  if (!result.ok || !result.text) return null;
  try {
    return JSON.parse(result.text);
  } catch (_) {
    return null;
  }
}

function emptyResult() {
  return {
    streamUrl:   null,
    subtitles:   [],
    videoId:     null,
    title:       null,
    durationSec: null,
    maxHeight:   null,
    expiresAt:   null,
  };
}

async function resolveMovieUuid(slug, referer, cookies) {
  const url = `${BASE_URL}/api/movies/${slug}`;
  console.log(`[streamClient] Step 1: GET ${url}`);

  const res  = await browserFetch(url, { headers: { referer }, cookies });
  const data = parseJson(res);

  if (!data) {
    console.warn(`[streamClient] Step 1 failed: ${res.status} — ${res.text.substring(0, 120)}`);
    return null;
  }

  const uuid = data?.id || data?.data?.id;
  if (!uuid) {
    console.warn(`[streamClient] Step 1: no UUID in response`);
    return null;
  }

  console.log(`[streamClient] Step 1 movie UUID: ${uuid}`);
  return uuid;
}

async function resolveSeriesAndEpisodeUuids(slug, season, episode, cookies) {
  const referer = `${BASE_URL}/series/${slug}/season/${season}/episode/${episode}`;
  const apiUrl  = `${BASE_URL}/api/series/${slug}/season/${season}`;

  console.log(`[streamClient] Step 1a/1b: GET ${apiUrl}`);

  const res = await browserFetch(apiUrl, {
    cookies,
    headers: {
      'accept': 'application/json',
      referer
    }
  });

  const data = parseJson(res);
  if (!data || !data.series || !data.season) {
    console.warn(`[streamClient] Step 1a/1b failed to get season data`);
    return { seriesUuid: null, episodeUuid: null };
  }

  const seriesUuid  = data.series.id || null;
  const episodeObj  = (data.season.episodes || []).find(e => e.episodeNumber === Number(episode));
  const episodeUuid = episodeObj ? episodeObj.id : null;

  if (seriesUuid) {
    console.log(`[streamClient] Step 1a series UUID: ${seriesUuid}`);
  } else {
    console.warn(`[streamClient] Step 1a: could not resolve series UUID`);
  }

  if (episodeUuid) {
    console.log(`[streamClient] Step 1b episode UUID: ${episodeUuid}`);
  } else {
    console.warn(`[streamClient] Step 1b: could not find episode ${episode} in season ${season}`);
  }

  return { seriesUuid, episodeUuid };
}

async function trackView(contentType, contentId, referer, episodeId = null, cookies = null) {
  const url = `${BASE_URL}/api/views/track`;
  try {
    const body = JSON.stringify({ contentType, contentId, ...(episodeId ? { episodeId } : {}) });
    const res  = await browserFetch(url, {
      method:  'POST',
      body,
      cookies,
      headers: {
        'content-type': 'application/json',
        'origin':       BASE_URL,
        referer,
      },
    });
    console.log(`[streamClient] Step 2 (views/track): ${res.status}`);
  } catch (err) {
    console.warn(`[streamClient] Step 2 error (ignored): ${err.message}`);
  }
}

async function getPlayInfo(playInfoType, uuid, referer, cookies) {
  const url = `${BASE_URL}/api/watch/play-info/${playInfoType}/${uuid}`;
  console.log(`[streamClient] Step 3: GET ${url}`);

  const res  = await browserFetch(url, { headers: { referer }, cookies });
  const data = parseJson(res);

  if (!data) {
    console.warn(`[streamClient] Step 3 failed (${res.status}): ${(res.text || '').slice(0, 120)}`);
    return { status: res.status, data: null };
  }

  console.log(`[streamClient] Step 3 kind=${data.kind}, tier=${data.viewerTier}`);
  return { status: res.status, data };
}

async function claimSession(gateToken, referer, verificationToken = null, cookies = null) {
  const url = `${BASE_URL}/api/watch/session/claim`;
  console.log(`[streamClient] Step 5: POST ${url}`);

  const body = { gateToken };
  if (verificationToken) body.verificationToken = verificationToken;

  const res  = await browserFetch(url, {
    method:  'POST',
    body:    JSON.stringify(body),
    cookies,
    headers: {
      'content-type': 'application/json',
      'origin':       BASE_URL,
      referer,
    },
  });
  const data = parseJson(res);

  if (!data) {
    console.warn(`[streamClient] Step 5 failed: ${res.status} — ${(res.text || '').substring(0, 120)}`);
    return null;
  }
  if (res.status >= 400) {
    console.warn(`[streamClient] Step 5 rejected (${res.status}): ${data.error || res.text.substring(0, 120)}`);
    return null;
  }

  console.log(`[streamClient] Step 5 kind=${data.kind}${data.redeemUrl ? `, redeemUrl=${data.redeemUrl}` : ''}`);
  return data;
}

async function getTurnstileToken(verification) {
  console.log(`[streamClient] Turnstile: solving ${verification.action || 'play'} for ${verification.siteKey}`);
  try {
    const res = await fetch(`${STEALTH_API_URL}/v1/turnstile`, {
      method:  'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url:        `${BASE_URL}/`,
        siteKey:    verification.siteKey,
        action:     verification.action || 'play',
        maxTimeout: 60000,
      }),
    });
    const data = await res.json();
    if (!data.token) {
      console.warn(`[streamClient] Turnstile failed: ${data.message || res.status}`);
      return null;
    }
    console.log(`[streamClient] Turnstile token acquired in ${data.elapsedMs}ms`);
    return data.token;
  } catch (err) {
    console.warn(`[streamClient] Turnstile error: ${err.message}`);
    return null;
  }
}

async function redeemClaim(redeemUrl, claim, cookies, referer) {
  const url = /^https?:\/\//i.test(redeemUrl)
    ? redeemUrl
    : `${BASE_URL}/api${redeemUrl.startsWith('/') ? '' : '/'}${redeemUrl}`;

  console.log(`[streamClient] Step 6: POST ${url}`);

  const res = await browserFetch(url, {
    method: 'POST',
    cookies,
    body: JSON.stringify({ claim, mode: 'browser' }),
    headers: {
      'accept': '*/*',
      'content-type': 'application/json',
      'origin': BASE_URL,
      'referer': referer || `${BASE_URL}/`,
    },
  });

  const data = parseJson(res);
  if (!data || data.code !== 'ok' || !data.url) {
    console.warn(`[streamClient] Step 6 failed: ${res.status} — ${(res.text || '').substring(0, 160)}`);
    return null;
  }

  console.log(`[streamClient] Step 6 manifest url, ${(data.subtitles || []).length} subtitle(s)`);
  return data;
}

function relayUrl(playData, claimData, referer, subtitles) {
  if (!playData?.url || !PUBLIC_BASE_URL) return playData?.url || null;
  try {
    const session = createSession({
      videoId: playData.videoId || claimData.videoId || null,
      manifestUrl: playData.url,
      claim: claimData.claim,
      renewalToken: claimData.renewalToken,
      progressToken: claimData.progressToken,
      redeemUrl: claimData.redeemUrl,
      referer,
      subtitles,
      durationSec: claimData.durationSec,
    });
    return `${PUBLIC_BASE_URL}/media/${session.id}/playlist.m3u8?u=${encodeURIComponent(session.manifestPath)}`;
  } catch (_) {
    return playData.url;
  }
}

async function runStreamTail(playInfoType, playInfoUuid, referer, label, cookies = null) {
  // Step 3
  let pi = await getPlayInfo(playInfoType, playInfoUuid, referer, cookies);
  if (!pi.data && pi.status === 401) {
    console.log('[streamClient] play-info 401 — re-login and retry');
    cookies = await getCookies(true);
    pi = await getPlayInfo(playInfoType, playInfoUuid, referer, cookies);
  }
  if (!pi.data) return emptyResult();
  const playInfo = pi.data;

  if (playInfo.kind !== 'gate') {
    console.warn(`[streamClient] Unexpected play-info kind: "${playInfo.kind}"`);
    return emptyResult();
  }

  // Steps 4–5: wait out the countdown, mint a Turnstile token if the gate asks
  // for one, then claim. A still-gated answer carries a fresh window — retry
  // with it, the site's own player loops the same way.
  let claimData = null;
  let gate = playInfo;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const waitMs = Math.min(Math.max(0, gate.unlockAt - gate.serverNow + 500), 20000);
    if (waitMs > 0) {
      console.log(`[streamClient] Step 4 (attempt ${attempt}): waiting ${waitMs}ms...`);
      await new Promise(r => setTimeout(r, waitMs));
    }

    let token = null;
    if (gate.verification && gate.verification.siteKey) {
      token = await getTurnstileToken(gate.verification);
      if (!token) {
        console.warn('[streamClient] Step 5 aborted: no Turnstile token');
        return emptyResult();
      }
    }

    claimData = await claimSession(gate.gateToken, referer, token, cookies);
    if (!claimData) return emptyResult();
    if (claimData.redeemUrl || claimData.kind === 'pentos') break;

    if (claimData.gateToken && claimData.unlockAt) {
      gate = { ...gate, ...claimData };
      console.log('[streamClient] Claim still gated — retrying with fresh window');
      continue;
    }
    break;
  }
  if (!claimData || !claimData.redeemUrl) return emptyResult();

  // Step 6 (Node.js fetch — majorplay.net has no CF protection)
  const playData = await redeemClaim(claimData.redeemUrl, claimData.claim, cookies, referer);
  if (!playData) return emptyResult();

  const subtitles = (playData.subtitles || []).map(s => ({
    lang:  s.lang,
    label: s.label,
    url:   s.path || s.url,
  }));

  console.log(`[streamClient] Stream ready — ${label}`);

  return {
    streamUrl:    relayUrl(playData, claimData, referer, subtitles),
    rawStreamUrl: playData.url || null,
    subtitles,
    videoId:     playData.videoId     || claimData.videoId     || null,
    title:       claimData.title      || null,
    durationSec: claimData.durationSec || null,
    maxHeight:   playData.maxHeight   || claimData.maxHeight   || null,
    expiresAt:   playData.expiresAt   || null,
  };
}

async function getStreamData(slug) {
  const referer = `${BASE_URL}/movie/${slug}`;
  const cookies = await getValidCookies();

  const uuid = await resolveMovieUuid(slug, referer, cookies);
  if (!uuid) return emptyResult();

  await trackView('movie', uuid, referer, null, cookies);

  return runStreamTail('movie', uuid, referer, `movie/${slug}`, cookies);
}

async function getEpisodeStreamData(slug, season, episode) {
  const referer = `${BASE_URL}/series/${slug}/season/${season}/episode/${episode}`;
  const cookies = await getValidCookies();

  const { seriesUuid, episodeUuid } = await resolveSeriesAndEpisodeUuids(slug, season, episode, cookies);

  if (!episodeUuid) {
    console.error(`[streamClient] Cannot proceed without episode UUID`);
    return emptyResult();
  }

  await trackView('tv_series', seriesUuid || episodeUuid, referer, episodeUuid, cookies);

  return runStreamTail('episode', episodeUuid, referer,
    `series/${slug}/s${season}e${episode}`, cookies);
}

module.exports = { getStreamData, getEpisodeStreamData };
