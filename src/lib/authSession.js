'use strict';

// Logged-in IDLIX session: logs in once, caches the cookies and reuses them for
// the watch API (signed-in viewers skip the guest Turnstile gate). Empty
// cookies are dropped because the site sets an empty access_token on "/" that
// shadows the real one on "/api".

const { BASE_URL, IDLIX_USERNAME, IDLIX_PASSWORD } = require('../config/env');
const { browserFetch } = require('./cfBypass/cookieHarvester');

let state = { cookies: null, expiresAt: 0, user: null };

function jwtExp(token) {
  try {
    const part = String(token).split('.')[1];
    if (!part) return 0;
    const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const exp = JSON.parse(json).exp;
    return typeof exp === 'number' ? exp * 1000 : 0;
  } catch (_) {
    return 0;
  }
}

async function login() {
  if (!IDLIX_USERNAME || !IDLIX_PASSWORD) {
    throw new Error('IDLIX_USERNAME / IDLIX_PASSWORD not configured');
  }

  const res = await browserFetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ identifier: IDLIX_USERNAME, password: IDLIX_PASSWORD, replaceExistingSessions: true }),
    headers: {
      'accept': 'application/json',
      'content-type': 'application/json',
      'origin': BASE_URL,
      'referer': `${BASE_URL}/auth/login`,
    },
  });

  let data = null;
  try { data = JSON.parse(res.text); } catch (_) {}

  if (!res.ok || !data?.user) {
    throw new Error(`IDLIX login failed (${res.status}): ${(data?.error || res.text || '').slice(0, 160)}`);
  }

  const cookies = (res.cookies || [])
    .filter(c => c && c.name && c.value)
    .map(c => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path || '/',
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
    }));

  const access = cookies.find(c => c.name === 'access_token');
  const exp = access ? jwtExp(access.value) : 0;
  // Re-login 2 minutes before the JWT expires (fallback: 20 minutes).
  state = {
    cookies,
    expiresAt: exp ? exp - 120000 : Date.now() + 20 * 60 * 1000,
    user: data.user,
  };

  console.log(`[auth] logged in as ${data.user.username} (${data.user.plan?.name || data.user.viewerTier || 'member'})`);
  return state.cookies;
}

async function getCookies(force = false) {
  if (!force && state.cookies && Date.now() < state.expiresAt) return state.cookies;
  return login();
}

function currentUser() {
  return state.user;
}

async function getValidCookies() {
  const cookies = await getCookies();
  const res = await browserFetch(`${BASE_URL}/api/auth/me`, {
    headers: { accept: 'application/json' },
    cookies,
  });
  if (res.status !== 401) return cookies;
  console.log('[auth] /auth/me said 401 — logging in again');
  return login();
}

module.exports = { getCookies, getValidCookies, login, currentUser };
