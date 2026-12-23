'use strict';

const httpClient = require('../lib/httpClient');
const cache      = require('../lib/cacheService');
const { CACHE_TTL } = require('../config/env');
const { mapApiItem, mapApiDetail, imageUrl } = require('../lib/scraper');

/**
 * Fetch and parse the main TV series browse page.
 * @returns {Promise<Array>}
 */
async function getBrowse() {
  const key = 'series.browse';
  if (cache.isHit(key, CACHE_TTL.page)) return cache.get(key);

  const data = await httpClient.getJson('/api/series?page=1&limit=36&sort=createdAt');
  const items = (data?.data || []).map(mapApiItem).filter(Boolean);
  
  cache.set(key, items);
  return items;
}

/**
 * Fetch and parse trending TV series from the homepage.
 * @returns {Promise<Array>}
 */
async function getTrending() {
  const key = 'trending.tv';
  if (cache.isHit(key, CACHE_TTL.trending)) return cache.get(key);

  const data = await httpClient.getJson('/api/homepage');
  if (!data || !data.above) return [];

  const section = data.above.find(s => s.title && s.title.toLowerCase().includes('trending')) || data.above[0];
  const items = (section?.data || []).map(mapApiItem).filter(i => i.type === 'series');
  
  cache.set(key, items);
  return items;
}


/**
 * Fetch a series detail page by slug.
 * Returns rich metadata from the native JSON API.
 *
 * @param {string} slug - e.g. "the-last-of-us-2023"
 * @returns {Promise<Object>}
 */
async function getDetail(slug) {
  const key = `series.detail.${slug}`;
  if (cache.isHit(key, CACHE_TTL.detail)) return cache.get(key);

  const data = await httpClient.getJson(`/api/series/${slug}`);
  const detail = mapApiDetail(data);

  if (!detail.title) {
    const err = new Error('Series not found');
    err.status = 404;
    throw err;
  }

  cache.set(key, detail);
  return detail;
}


/**
 * One season with its episode list (the detail payload only carries season
 * summaries — episodes live on /api/series/:slug/season/:n upstream).
 * @param {string} slug
 * @param {number} season
 */
async function getSeason(slug, season) {
  const key = `series.season.${slug}.${season}`;
  if (cache.isHit(key, CACHE_TTL.detail)) return cache.get(key);

  const data = await httpClient.getJson(`/api/series/${slug}/season/${season}`);
  if (!data || !data.season) {
    const err = new Error('Season not found');
    err.status = 404;
    throw err;
  }

  const s = data.season;
  const episodes = (s.episodes || []).map(e => ({
    episodeNumber: e.episodeNumber,
    name: e.name || `Episode ${e.episodeNumber}`,
    overview: e.overview || null,
    still: imageUrl(e.stillPath, 'w500'),
    runtime: e.runtime || null,
    airDate: e.airDate || null,
    rating: e.voteAverage ? parseFloat(e.voteAverage) : null,
  }));

  const result = {
    slug,
    seasonNumber: s.seasonNumber,
    name: s.name || `Season ${s.seasonNumber}`,
    overview: s.overview || null,
    poster: imageUrl(s.posterPath, 'w500'),
    episodeCount: s.episodeCount || episodes.length,
    episodes,
  };

  cache.set(key, result);
  return result;
}

/**
 * Fetch the stream data for a series episode: URL, subtitles, and metadata.
 *
 * Delegates to httpClient.getStreamData which runs the full API chain.
 * Results are cached with a short TTL since stream URLs expire.
 *
 * @param {string} slug - e.g. "the-last-of-us-2023"
 * @returns {Promise<{
 *   streamUrl:   string | null,
 *   subtitles:   Array<{ lang: string, label: string, url: string }>,
 *   videoId:     string | null,
 *   title:       string | null,
 *   durationSec: number | null,
 *   maxHeight:   number | null,
 *   expiresAt:   number | null,
 * }>}
 */
async function getStreamData(slug) {
  const key = `series.stream.${slug}`;
  if (cache.isHit(key, CACHE_TTL.stream)) return cache.get(key);

  const result = await httpClient.getStreamData(slug, 'series');
  if (result.streamUrl) cache.set(key, result);
  return result;
}

/**
 * Fetch stream data for a specific series episode.
 *
 * @param {string} slug    - e.g. "oasis-2026"
 * @param {number} season  - Season number (1-based)
 * @param {number} episode - Episode number (1-based)
 * @returns {Promise<{
 *   streamUrl:   string | null,
 *   subtitles:   Array<{ lang: string, label: string, url: string }>,
 *   videoId:     string | null,
 *   title:       string | null,
 *   durationSec: number | null,
 *   maxHeight:   number | null,
 *   expiresAt:   number | null,
 * }>}
 */
async function getEpisodeStreamData(slug, season, episode) {
  const key = `series.stream.${slug}.s${season}e${episode}`;
  if (cache.isHit(key, CACHE_TTL.stream)) return cache.get(key);

  const result = await httpClient.getEpisodeStreamData(slug, Number(season), Number(episode));
  if (result.streamUrl) cache.set(key, result);
  return result;
}


async function getBrowsePage(page) {
  const p = Math.max(1, parseInt(page, 10) || 1);
  const key = `series.browse.${p}`;
  if (cache.isHit(key, CACHE_TTL.page)) return cache.get(key);

  const data = await httpClient.getJson(`/api/series?page=${p}&limit=36&sort=createdAt`);
  const items = (data?.data || []).map(mapApiItem).filter(Boolean);

  cache.set(key, items);
  return items;
}

module.exports = {
  getBrowse,
  getBrowsePage,
  getTrending,

  getDetail,
  getSeason,
  getStreamData,
  getEpisodeStreamData,
};