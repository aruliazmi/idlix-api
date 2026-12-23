'use strict';

const { BASE_URL } = require('../config/env');

const IMAGE_BASE = 'https://image.tmdb.org/t/p';

// Normalises a bare TMDB path or an absolute URL to one image URL.
function imageUrl(path, size = 'w500') {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  const clean = path.startsWith('/') ? path : `/${path}`;
  return `${IMAGE_BASE}/${size}${clean}`;
}

// Homepage "featured" entries are wrapped as { contentType, content }; the rest are flat.
function unwrapItem(item) {
  if (item && item.content && typeof item.content === 'object') {
    return { ...item.content, contentType: item.contentType || item.content.contentType };
  }
  return item;
}

function isSeriesType(contentType) {
  return contentType === 'tv_series' || contentType === 'series';
}

function yearFrom(...dates) {
  for (const d of dates) {
    if (d) {
      const y = parseInt(String(d).slice(0, 4), 10);
      if (!Number.isNaN(y)) return y;
    }
  }
  return null;
}

// Maps a raw list item to the public schema.
function mapApiItem(raw) {
  if (!raw) return null;
  const item = unwrapItem(raw);

  // Homepage "Recently Added Episodes" — surface the parent series instead.
  if (item.contentType === 'episode') {
    const series = item.series;
    if (!series || !series.slug) return null;
    const poster = imageUrl(series.posterPath, 'w300');
    return {
      title: series.title || '',
      originalTitle: series.title || '',
      year: yearFrom(series.firstAirDate),
      type: 'series',
      quality: item.quality || null,
      rating: item.voteAverage ? parseFloat(item.voteAverage) : null,
      season: item.season?.seasonNumber ?? null,
      episode: item.episodeNumber ?? null,
      episodeTitle: item.name || null,
      still: imageUrl(item.stillPath, 'w500'),
      poster,
      slug: series.slug,
      link: {
        endpoint: `series/${series.slug}`,
        url: `${BASE_URL}/series/${series.slug}`,
        thumbnail: poster
      }
    };
  }

  const slug = item.slug;
  if (!slug) return null;
  // /api/movies and /api/series list payloads omit contentType — infer it from
  // the series-only fields when the tag is absent.
  const isSeries = isSeriesType(item.contentType)
    || (item.contentType == null && (item.numberOfSeasons !== undefined || item.firstAirDate !== undefined));
  const endpoint = `${isSeries ? 'series' : 'movie'}/${slug}`;
  const poster = imageUrl(item.posterPath, 'w300');

  return {
    title: item.title || '',
    originalTitle: item.originalTitle || item.title || '',
    year: yearFrom(item.releaseDate, item.firstAirDate),
    type: isSeries ? 'series' : 'movie',
    quality: item.quality || null,
    rating: item.voteAverage ? parseFloat(item.voteAverage) : null,
    season: null, // Only visible inside series detail usually
    commentCount: item.commentCount ?? item.comment_count ?? item.commentsCount ?? null,
    viewCount: item.viewCount ?? item.view_count ?? null,
    poster,
    slug,
    link: {
      endpoint,
      url: `${BASE_URL}/${endpoint}`,
      thumbnail: poster
    }
  };
}

// Maps a raw detail object to the public schema.
function mapApiDetail(item) {
  if (!item) return {};
  const isSeries = item.numberOfSeasons !== undefined || item.firstAirDate !== undefined || isSeriesType(item.contentType);
  const endpoint = `${isSeries ? 'series' : 'movie'}/${item.slug}`;

  const posterUrl = imageUrl(item.posterPath, 'w500');
  const backdropUrl = imageUrl(item.backdropPath, 'w1280');

  let runtime = null;
  let runtimeMinutes = null;
  if (item.runtime) {
    runtimeMinutes = parseInt(item.runtime, 10) || null;
    if (runtimeMinutes) runtime = `PT${runtimeMinutes}M`;
  }

  return {
    id: item.id || null,
    tmdbId: item.tmdbId || null,
    imdbId: item.imdbId || null,
    title: item.title || '',
    originalTitle: item.originalTitle || item.title || '',
    tagline: item.tagline || null,
    year: yearFrom(item.releaseDate, item.firstAirDate),
    type: isSeries ? 'series' : 'movie',
    runtime,
    runtimeMinutes,
    quality: item.quality || null,
    rating: item.voteAverage ? parseFloat(item.voteAverage) : null,
    status: item.status || null,
    overview: item.overview || null,
    poster: posterUrl,
    backdrop: backdropUrl,
    genres: (item.genres || []).map(g => (typeof g === 'string' ? g : g.name)).filter(Boolean),
    country: item.country || null,
    countryCode: item.country || null,
    language: item.originalLanguage || null,
    director: item.director ? { name: item.director, url: null } : null,
    cast: (item.cast || []).map(c => ({
      name: c.name,
      character: c.character,
      image: imageUrl(c.profilePath, 'w185')
    })),
    trailer: item.trailerUrl || null,
    watchUrl: `${BASE_URL}/${endpoint}?play=1`,
    streamUrl: null, // Fetched separately
    keywords: (item.keywords || []).map(k => (typeof k === 'string' ? k : k.name)).filter(Boolean),
    productionCompanies: (item.productionCompanies || []).map(c => (typeof c === 'string' ? c : c.name)).filter(Boolean),
    commentCount: item.commentCount ?? item.comment_count ?? item.commentsCount ?? null,
    viewCount: item.viewCount ?? item.view_count ?? null,
    recommendations: [],
    networks: (item.networks || []).map(n => (typeof n === 'string' ? n : n.name)).filter(Boolean),
    seasons: isSeries ? (item.seasons || []).map(s => ({
      name: s.name,
      seasonNumber: s.seasonNumber,
      episodeCount: s.episodeCount,
      poster: imageUrl(s.posterPath, 'w300'),
      episodes: (s.episodes || []).map(e => ({
        id: e.id,
        episodeNumber: e.episodeNumber,
        title: e.name || e.title,
        overview: e.overview,
        still: imageUrl(e.stillPath, 'w300'),
        runtime: e.runtime || null
      }))
    })) : null
  };
}

module.exports = {
  imageUrl,
  mapApiItem,
  mapApiDetail,
};
