'use strict';
// Internet radio directory: the free, community-run Radio Browser (https://www.radio-browser.info).
const dns = require('dns').promises;

const UA = 'MySoundTouch/1.0';
const FALLBACK = ['all.api.radio-browser.info', 'de1.api.radio-browser.info', 'de2.api.radio-browser.info', 'fi1.api.radio-browser.info'];
let servers = null;
let serversAt = 0;

async function getServers() {
  if (servers && Date.now() - serversAt < 6 * 3600e3) return servers;
  try {
    const srv = await dns.resolveSrv('_api._tcp.radio-browser.info');
    servers = srv.map((s) => s.name).sort(() => Math.random() - 0.5);
  } catch {
    servers = [];
  }
  for (const f of FALLBACK) if (!servers.includes(f)) servers.push(f);
  serversAt = Date.now();
  return servers;
}

async function api(path, params) {
  const qs = new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v !== '' && v != null)).toString();
  let lastErr;
  for (const host of await getServers()) {
    try {
      const res = await fetch(`https://${host}${path}${qs ? '?' + qs : ''}`, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) { lastErr = e; }
  }
  const err = new Error('The radio directory is not answering right now. Please try again in a minute.');
  err.status = 503;
  err.cause = lastErr;
  throw err;
}

function shape(s) {
  return {
    id: s.stationuuid,
    name: (s.name || '').trim(),
    url: s.url_resolved || s.url,
    homepage: s.homepage || '',
    image: s.favicon || '',
    country: s.countrycode || '',
    tags: (s.tags || '').split(',').filter(Boolean).slice(0, 4),
    codec: s.codec || '',
    bitrate: s.bitrate || 0,
    hls: !!s.hls || /\.m3u8(\?|$)/i.test(s.url_resolved || s.url || ''),
    votes: s.votes || 0,
  };
}

function rank(list) {
  // Streams the speaker plays most reliably first: not HLS, known codec.
  return list.map(shape).filter((s) => s.url).sort((a, b) => (a.hls - b.hls));
}

async function search({ q, country, tag, limit = 40 }) {
  const params = {
    limit, hidebroken: 'true', order: 'clickcount', reverse: 'true',
    name: q || undefined, countrycode: country || undefined, tag: tag || undefined,
  };
  return rank(await api('/json/stations/search', params));
}

async function top({ country, limit = 40 }) {
  if (country) return search({ country, limit });
  return rank(await api('/json/stations/topclick/' + limit, { hidebroken: 'true' }));
}

async function countries() {
  const list = await api('/json/countries', { hidebroken: 'true', order: 'name' });
  return list.filter((c) => c.stationcount > 20).map((c) => ({ code: c.iso_3166_1, name: c.name }));
}

// Tells Radio Browser a station was played (helps keep its popularity ranking useful).
function click(id) {
  if (!id) return;
  api('/json/url/' + encodeURIComponent(id)).catch(() => {});
}

module.exports = { search, top, countries, click };
