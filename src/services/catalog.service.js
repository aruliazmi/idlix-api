'use strict';

const httpClient = require('../lib/httpClient');
const cache = require('../lib/cacheService');
const { CACHE_TTL } = require('../config/env');
const { mapApiItem } = require('../lib/scraper');

function buildKey(parts) {
  return parts.filter(Boolean).join('.');
}

async function fetchWithCache(key, ttl, path, parser) {
  if (cache.isHit(key, ttl)) return cache.get(key);

  const { data } = await httpClient.get(path);
  const items = parser(data);
  cache.set(key, items);
  return items;
}

async function getCategoryIndex(category) {
  const key = buildKey([category, 'index']);
  if (cache.isHit(key, CACHE_TTL.page)) return cache.get(key);

  let items = [];

  if (category === 'genre') {
    const data = await httpClient.getJson('/api/genres');
    items = (data?.data || []).map(g => ({
      title: g.name,
      originalTitle: g.name,
      category: 'genre',
      slug: g.slug,
      value: g.slug,
      genre: g.slug,
      link: { endpoint: `genre/${g.slug}`, url: `${require('../config/env').BASE_URL}/genre/${g.slug}` }
    }));
  } else if (category === 'country') {
    const data = await httpClient.getJson('/api/browse/countries');
    items = (data?.data || []).map(c => ({
      title: c.name,
      originalTitle: c.name,
      category: 'country',
      slug: c.code,
      value: c.code,
      code: c.code,
      link: { endpoint: `country/${c.code}`, url: `${require('../config/env').BASE_URL}/country/${c.code}` }
    }));
  } else if (category === 'year') {
    const data = await httpClient.getJson('/api/browse/years');
    items = (data?.data || []).map(y => ({
      title: y,
      originalTitle: y,
      category: 'year',
      slug: y,
      value: parseInt(y, 10),
      year: parseInt(y, 10),
      link: { endpoint: `year/${y}`, url: `${require('../config/env').BASE_URL}/year/${y}` }
    }));
  } else if (category === 'network') {
    // /api/browse/networks ships the full network list (slug + label); the old
    // hardcoded five are only a fallback for when that endpoint is down.
    const data = await httpClient.getJson('/api/browse/networks');
    let networks = (data?.data || []).filter(n => n.slug);
    if (!networks.length) {
      networks = [
        { slug: 'netflix', label: 'Netflix' },
        { slug: 'hbo', label: 'HBO' },
        { slug: 'prime-video', label: 'Prime Video' },
        { slug: 'disney-plus', label: 'Disney+' },
        { slug: 'apple-tv-plus', label: 'Apple TV+' }
      ];
    }
    items = networks.map(n => {
      const title = n.label || n.name || n.slug;
      return {
        title,
        originalTitle: title,
        category: 'network',
        slug: n.slug,
        value: n.slug,
        network: n.slug,
        link: { endpoint: `network/${n.slug}`, url: `${require('../config/env').BASE_URL}/network/${n.slug}` }
      };
    });
  }

  cache.set(key, items);
  return items;
}

async function getCategoryBrowse(category, value, type, page = 1, sort = 'createdAt') {
  const key = buildKey([category, value, type || 'all', `page-${page}`, sort]);
  if (cache.isHit(key, CACHE_TTL.page)) return cache.get(key);

  const isSeries = type === 'series';
  const apiPath = isSeries ? '/api/series' : '/api/movies';

  let items;

  if (category === 'network') {
    // Network filtering only works on /api/browse (mixed content types), so
    // fetch it and filter by contentType when the caller asked for one type.
    const data = await httpClient.getJson(`/api/browse?network=${encodeURIComponent(value)}&page=${page}&limit=36`);
    items = (data?.data || [])
      .map(mapApiItem)
      .filter(Boolean)
      .filter(i => !type || i.type === type);
  } else {
    // The API uses query params matching the category name (e.g., ?country=us)
    const qs = `${category}=${encodeURIComponent(value)}&page=${page}&limit=36&sort=${encodeURIComponent(sort)}`;
    const data = await httpClient.getJson(`${apiPath}?${qs}`);
    items = (data?.data || []).map(mapApiItem).filter(Boolean);
  }

  cache.set(key, items);
  return items;
}

module.exports = {
  getCategoryIndex,
  getCategoryBrowse,
};
