'use strict';
// My SoundTouch: a small home server that controls a Bose SoundTouch speaker over the
// local network and serves a phone-friendly web app. No Bose cloud needed. No dependencies.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Speaker, parseNowPlaying } = require('./lib/soundtouch');
const discovery = require('./lib/discovery');
const upnp = require('./lib/upnp');
const radio = require('./lib/radio');
const stream = require('./lib/stream');
const music = require('./lib/music');
const crypto = require('crypto');
const store = require('./lib/store');
const pkg = require('./package.json');

const PORT = Number(process.env.PORT || 8095);
const PUBLIC = path.join(__dirname, 'public');

// ---------------------------------------------------------------- speaker state
let speaker = null;        // Speaker instance for the selected speaker
let speakerInfo = null;    // { id, ip, name, type, ... }
let lastState = null;
let lastPlayed = null;     // { name, image, url, streamUrl, id, at }
let icyTitle = '';
let ownActionAt = 0;
const clients = new Set(); // SSE responses

function currentRecord() {
  const s = store.get();
  return s.speakers.find((x) => x.id === s.currentSpeakerId) || s.speakers[0] || null;
}

function useSpeaker(rec) {
  if (speaker) { speaker.close(); speaker = null; }
  speakerInfo = null;
  lastState = null;
  if (!rec) return broadcast();
  speaker = new Speaker(rec.ip);
  speaker.on('update', (x) => {
    if (x.includes('<nowPlaying')) checkWake(parseNowPlaying(x).source);
    scheduleRefresh();
  });
  speaker.on('ws', () => scheduleRefresh());
  speaker.on('presetButton', onPresetButton);
  speaker.connect();
  scheduleRefresh(0);
}

let refreshTimer = null;
function scheduleRefresh(ms = 150) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh().catch(() => {}), ms);
}

async function refresh() {
  if (!speaker) { lastState = null; return broadcast(); }
  const sp = speaker;
  try {
    const [info, np, vol] = await Promise.all([sp.info(), sp.nowPlaying(), sp.volume()]);
    if (sp !== speaker) return;
    if (!speakerInfo || speakerInfo.name !== info.name) {
      speakerInfo = info;
      store.update((s) => {
        const r = s.speakers.find((x) => x.id === info.id);
        if (r) r.name = info.name;
      });
    }
    speakerInfo = info;
    failures = 0;
    checkWake(np.source, vol);
    if (!cachedSources) cachedSources = await sp.sources().catch(() => null);
    lastState = { online: true, info, nowPlaying: decorate(np), volume: vol, live: sp.wsConnected, sources: cachedSources || [] };
  } catch (e) {
    if (sp !== speaker) return;
    lastState = { online: false, error: e.message, info: speakerInfo, live: false };
    failures++;
    if (failures >= 3) findMovedSpeaker();
  }
  broadcast();
}

// ---- Quiet start: when the speaker wakes from standby, turn the volume down first.
let lastSource = null;     // last known source, to spot STANDBY -> on
let quietAt = 0;
function startVolume() {
  const v = Number(store.get().settings.startVolume);
  return Number.isFinite(v) && v > 0 ? Math.min(100, v) : 0;
}
async function applyQuietStart(sp, knownVolume) {
  const target = startVolume();
  if (!target || Date.now() - quietAt < 5000) return;
  quietAt = Date.now();
  try {
    const cur = knownVolume ? knownVolume.actual : (await sp.volume()).actual;
    if (cur > target) {
      await sp.setVolume(target);
      console.log(`Speaker woke up: volume lowered from ${cur} to ${target}`);
    }
  } catch {}
}
function checkWake(source, vol) {
  if (!source || !speaker) return;
  const woke = lastSource === 'STANDBY' && source !== 'STANDBY';
  lastSource = source;
  if (woke) applyQuietStart(speaker, vol);
}

// ---- If the speaker stops answering, it may have a new IP address: look for it again.
let failures = 0;
let lastRediscover = 0;
async function findMovedSpeaker() {
  const rec = currentRecord();
  if (!rec || Date.now() - lastRediscover < 120000) return;
  lastRediscover = Date.now();
  const found = await discovery.discover().catch(() => []);
  const same = found.find((f) => f.id === rec.id);
  if (same && same.ip !== rec.ip) {
    console.log(`Speaker moved from ${rec.ip} to ${same.ip}`);
    rememberSpeakers([same], true);
  }
}
let cachedSources = null;

function decorate(np) {
  const out = { ...np, activePreset: 0 };
  const viaApp = lastPlayed && ['UPNP', 'STORED_MUSIC', 'LOCAL_INTERNET_RADIO'].includes(np.source);
  if (viaApp && lastPlayed.kind === 'music') {
    out.isMusic = true;
    out.stationName = '';
    out.itemName = '';
    out.track = lastPlayed.name;
    out.artist = lastPlayed.artist || '';
    out.album = lastPlayed.album || '';
    out.art = lastPlayed.image || '';
    out.musicPath = lastPlayed.path;
    out.queue = queue ? { index: queue.index, length: queue.items.length, shuffle: queue.shuffle, root: queue.root, folder: queue.folder } : null;
  } else if (viaApp) {
    out.stationName = lastPlayed.name;
    out.art = out.art || lastPlayed.image || '';
    if (icyTitle) {
      const m = /^(.*?)\s+-\s+(.*)$/.exec(icyTitle);
      out.artist = m ? m[1] : '';
      out.track = m ? m[2] : icyTitle;
    } else if (out.track === lastPlayed.name || /^https?:/.test(out.track)) {
      out.track = '';
    }
    out.isRadio = true;
    out.station = { name: lastPlayed.name, image: lastPlayed.image, url: lastPlayed.url, id: lastPlayed.id, codec: lastPlayed.codec };
  }
  if (speakerInfo) {
    const presets = store.presetsFor(speakerInfo.id);
    presets.forEach((p, i) => {
      if (!p) return;
      if (viaApp && p.kind === 'stream' && p.url === lastPlayed.url) out.activePreset = i + 1;
      if (viaApp && p.kind === 'music' && queue && lastPlayed.kind === 'music' && p.root === queue.root && p.path === queue.folder) out.activePreset = i + 1;
      if (!viaApp && p.kind === 'contentItem' && np.contentItem && sameItem(p.contentItem, np.contentItem)) out.activePreset = i + 1;
    });
  }
  return out;
}

function sameItem(a, b) {
  const loc = (x) => (/location="([^"]*)"/.exec(x) || [])[1];
  const src = (x) => (/source="([^"]*)"/.exec(x) || [])[1];
  return loc(a) === loc(b) && src(a) === src(b);
}

function publicState() {
  const s = store.get();
  const id = speakerInfo ? speakerInfo.id : (currentRecord() || {}).id;
  return {
    version: pkg.version,
    speakers: s.speakers,
    currentSpeakerId: id || null,
    speaker: lastState,
    presets: id ? store.presetsFor(id) : [],
    settings: s.settings,
    recent: s.recent,
    musicFolders: (s.musicFolders || []).map((f) => ({ id: f.id, name: f.name, path: f.path })),
    ffmpeg: stream.hasFfmpeg(),
  };
}

function broadcast() {
  const data = `event: state\ndata: ${JSON.stringify(publicState())}\n\n`;
  for (const res of clients) res.write(data);
}

stream.events.on('title', (url, title) => {
  if (!lastPlayed || lastPlayed.resolved !== url || title === icyTitle) return;
  icyTitle = title;
  scheduleRefresh(0);
});

// ---------------------------------------------------------------- actions
function needSpeaker() {
  if (!speaker) throw httpError(409, 'No speaker selected yet. Open Settings and search for your speaker.');
  return speaker;
}

async function ensureInfo() {
  if (speakerInfo) return speakerInfo;
  speakerInfo = await needSpeaker().info();
  return speakerInfo;
}

async function playStation(st) {
  const sp = needSpeaker();
  const info = await ensureInfo();
  if (!st || !/^https?:\/\//i.test(st.url || '')) throw httpError(400, 'That station has no playable link.');
  ownActionAt = Date.now();
  const resolved = await stream.resolveStreamUrl(st.url);
  const settings = store.get().settings;
  const mustProxy = /^https:/i.test(resolved) || /#hls$/.test(resolved) || stream.isHls(resolved) || /\.(pls|m3u)(\?|$)/i.test(resolved);
  if ((/#hls$/.test(resolved) || stream.isHls(resolved)) && !stream.hasFfmpeg()) {
    throw httpError(422, 'This station only offers an HLS stream, which needs ffmpeg on the server. Try a different listing of the same station, or install ffmpeg (see the README).');
  }
  let playUrl = resolved;
  if (settings.proxyStreams || mustProxy) {
    const host = await discovery.localAddressFor(sp.ip);
    playUrl = `http://${host}:${PORT}/stream/${stream.encode(resolved)}`;
  }
  const codec = String(st.codec || '').toUpperCase();
  const mime = codec.includes('AAC') ? 'audio/aac' : codec.includes('OGG') ? 'application/ogg' : 'audio/mpeg';
  const before = await sp.nowPlaying().catch(() => null);
  if (before && before.source === 'STANDBY') { lastSource = 'STANDBY'; await applyQuietStart(sp); }
  queue = null;
  lastPlayed = { name: st.name || 'Radio', image: st.image || '', url: st.url, resolved, id: st.id || '', codec, at: Date.now() };
  icyTitle = '';
  const go = () => upnp.playUrl(sp.ip, info.id, { url: playUrl, title: st.name, image: st.image, mime });
  try {
    await go();
  } catch (e) {
    // If the speaker is asleep, wake it and try once more.
    const np = await sp.nowPlaying().catch(() => null);
    if (np && np.source === 'STANDBY') {
      await sp.key('POWER');
      await new Promise((r) => setTimeout(r, 2500));
      await go();
    } else throw e;
  }
  if (st.id) radio.click(st.id);
  store.update((s) => {
    const item = { name: st.name, url: st.url, image: st.image || '', id: st.id || '', codec: st.codec || '', country: st.country || '' };
    s.recent = [item, ...s.recent.filter((r) => r.url !== st.url)].slice(0, 12);
  });
  scheduleRefresh(800);
}

async function playPreset(n) {
  const info = await ensureInfo();
  const p = store.presetsFor(info.id)[n - 1];
  if (!p) throw httpError(404, `Preset ${n} is empty. Find a station and save it to ${n}.`);
  ownActionAt = Date.now();
  if (p.kind === 'stream') return playStation(p);
  if (p.kind === 'music') return playMusic({ root: p.root, path: p.path, shuffle: p.shuffle });
  if (p.kind === 'contentItem' && p.contentItem) {
    lastPlayed = null; icyTitle = ''; queue = null;
    const sp = needSpeaker();
    const before = await sp.nowPlaying().catch(() => null);
    if (before && before.source === 'STANDBY') { lastSource = 'STANDBY'; await applyQuietStart(sp); }
    await sp.select(p.contentItem);
    return scheduleRefresh(500);
  }
  throw httpError(400, 'That preset cannot be played.');
}

function onPresetButton(n) {
  const s = store.get();
  if (!s.settings.takeOverPresetButtons || !speakerInfo) return;
  if (Date.now() - ownActionAt < 4000) return;
  const p = store.presetsFor(speakerInfo.id)[n - 1];
  if (!p || (p.kind !== 'stream' && p.kind !== 'music')) return;
  console.log(`Preset button ${n} pressed on the speaker: playing ${p.name}`);
  playPreset(n).catch((e) => console.error('Preset button failed:', e.message));
}

async function savePreset(n, body) {
  const info = await ensureInfo();
  let preset;
  if (body.renameOnly) {
    const cur = store.presetsFor(info.id)[n - 1];
    if (!cur) throw httpError(404, 'That preset is empty.');
    preset = { ...cur };
  } else if (body.fromNowPlaying) {
    const np = lastState && lastState.nowPlaying;
    if (np && np.isMusic && queue) {
      const folderName = queue.folder ? queue.folder.split('/').pop() : musicRootName(queue.root);
      preset = { kind: 'music', name: (lastPlayed.album && !queue.shuffle ? lastPlayed.album : folderName) || 'My music', root: queue.root, path: queue.folder, shuffle: queue.shuffle, image: lastPlayed.image || '' };
    } else if (np && np.isRadio && lastPlayed) {
      preset = { kind: 'stream', name: lastPlayed.name, url: lastPlayed.url, image: lastPlayed.image, id: lastPlayed.id, codec: lastPlayed.codec };
    } else if (np && np.contentItem && np.presetable) {
      preset = { kind: 'contentItem', name: np.itemName || np.stationName || np.track || 'Preset', image: np.art || '', contentItem: np.contentItem };
    } else {
      throw httpError(400, 'What is playing now cannot be saved as a preset.');
    }
  } else if (body.music) {
    const root = musicRoot(body.music.root);
    const folder = music.normRel(body.music.path);
    preset = { kind: 'music', name: String(body.music.name || folder.split('/').pop() || root.name).slice(0, 80), root: root.id, path: folder, shuffle: !!body.music.shuffle, image: body.music.image || '' };
  } else if (body.station && /^https?:\/\//i.test(body.station.url || '')) {
    const st = body.station;
    preset = { kind: 'stream', name: String(st.name || 'Radio').slice(0, 80), url: st.url, image: st.image || '', id: st.id || '', codec: st.codec || '' };
  } else {
    throw httpError(400, 'Nothing to save.');
  }
  if (body.name) preset.name = String(body.name).slice(0, 80);
  store.update((s) => {
    const list = store.presetsFor(info.id).slice();
    list[n - 1] = preset;
    s.presets[info.id] = list;
  });
}

async function importSpeakerPresets() {
  const sp = needSpeaker();
  const info = await ensureInfo();
  const fromSpeaker = await sp.presets();
  let count = 0;
  store.update((s) => {
    const list = store.presetsFor(info.id).slice();
    for (const p of fromSpeaker) {
      if (p.id >= 1 && p.id <= 6 && p.contentItem && !list[p.id - 1]) {
        list[p.id - 1] = { kind: 'contentItem', name: p.name || `Preset ${p.id}`, image: p.image, contentItem: p.contentItem, source: p.source };
        count++;
      }
    }
    s.presets[info.id] = list;
  });
  return count;
}

async function addSpeakerByIp(ip) {
  ip = String(ip || '').trim();
  if (!/^[\w.-]+$/.test(ip)) throw httpError(400, 'Please enter an address like 192.168.1.50');
  const found = await discovery.probe(ip);
  if (!found) throw httpError(404, `No SoundTouch speaker answered at ${ip}.`);
  rememberSpeakers([found], true);
  return found;
}

function rememberSpeakers(list, select) {
  store.update((s) => {
    for (const f of list) {
      const existing = s.speakers.find((x) => x.id === f.id);
      if (existing) Object.assign(existing, f); else s.speakers.push(f);
    }
    if ((select || !s.currentSpeakerId) && list[0]) s.currentSpeakerId = list[0].id;
  });
  const rec = currentRecord();
  if (rec && (!speaker || speaker.ip !== rec.ip)) { cachedSources = null; useSpeaker(rec); }
}

// ---------------------------------------------------------------- my music
let queue = null; // { root, folder, items: [track], index, shuffle, startedAt, seenPlaying }

function musicRoots() { return store.get().musicFolders || []; }
function musicRoot(id) {
  const r = musicRoots().find((x) => x.id === id);
  if (!r) throw httpError(404, 'That music folder is no longer set up. Check Settings.');
  return r;
}
function musicRootName(id) { const r = musicRoots().find((x) => x.id === id); return r ? r.name : ''; }
const enc = (rel) => Buffer.from(rel, 'utf8').toString('base64url');
const dec = (tok) => Buffer.from(String(tok).replace(/\.\w+$/, ''), 'base64url').toString('utf8');

function artPath(rootId, t) {
  if (t.cover) return `/music/art/${rootId}/${enc(t.cover)}`;
  if (t.embedded) return `/music/art/${rootId}/${enc(t.path)}`;
  return '';
}

async function playMusic({ root, path: rel, shuffle, startPath }) {
  const r = musicRoot(root);
  rel = music.normRel(rel);
  let folder = rel;
  let items;
  let index = 0;
  const isFile = await music.isFile(r.path, rel);
  if (isFile) {
    folder = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    items = (await music.browse(r.path, folder)).tracks;
    index = Math.max(0, items.findIndex((t) => t.path === rel));
  } else {
    items = await music.collect(r.path, folder);
    if (startPath) index = Math.max(0, items.findIndex((t) => t.path === startPath));
  }
  if (!items.length) throw httpError(404, 'No music files found there.');
  if (shuffle) {
    for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; }
    index = 0;
  }
  queue = { root: r.id, folder, items, index, shuffle: !!shuffle };
  const sp = needSpeaker();
  const before = await sp.nowPlaying().catch(() => null);
  if (before && before.source === 'STANDBY') { lastSource = 'STANDBY'; await applyQuietStart(sp); }
  await playQueueIndex(index);
}

async function playQueueIndex(i) {
  if (!queue) return;
  if (i < 0) i = 0;
  if (i >= queue.items.length) { // end of the album/folder
    musicLog('finished the album/folder');
    queue = null;
    return;
  }
  const sp = needSpeaker();
  const info = await ensureInfo();
  const t = queue.items[i];
  queue.index = i;
  queue.startedAt = Date.now();
  queue.seenPlaying = false;
  queue.pausedMs = 0;
  queue.playStartAt = 0;
  queue.lastTick = 0;
  queue.wasPaused = false;
  const rootRec = musicRoots().find((x) => x.id === queue.root);
  queue.duration = rootRec ? await music.trackDuration(rootRec.path, t.path) : 0;
  musicLog(`playing ${i + 1}/${queue.items.length}: ${t.title}${queue.duration ? ` (${Math.round(queue.duration)}s)` : ''}`);
  ownActionAt = Date.now();
  const host = await discovery.localAddressFor(sp.ip);
  const ext = (t.file.match(/\.\w+$/) || [''])[0].toLowerCase();
  const url = `http://${host}:${PORT}/music/file/${queue.root}/${enc(t.path)}${ext}`;
  const art = artPath(queue.root, t);
  lastPlayed = { kind: 'music', name: t.title, artist: t.artist, album: t.album, image: art, path: t.path, at: Date.now() };
  icyTitle = '';
  const go = () => upnp.playUrl(sp.ip, info.id, { url, title: t.title, image: art ? `http://${host}:${PORT}${art}` : '', mime: music.mimeOf(t.file), kind: 'music', artist: t.artist, album: t.album });
  try { await go(); } catch (e) {
    const np = await sp.nowPlaying().catch(() => null);
    if (np && np.source === 'STANDBY') { await sp.key('POWER'); await new Promise((r) => setTimeout(r, 2500)); await go(); } else throw e;
  }
  scheduleRefresh(500);
}

// Moves on to the next track when one finishes. Speakers differ in how they report the end
// of a track, so several signals are checked, and the song's own length is the backstop.
let queueBusy = false;
let lastDiag = '';
function musicLog(msg) { console.log(`[music] ${new Date().toLocaleTimeString()} ${msg}`); }
setInterval(async () => {
  if (!queue || !speaker || queueBusy) return;
  queueBusy = true;
  try {
    const q = queue;
    const sp = speaker;
    const now = Date.now();
    const np = await sp.nowPlaying().catch(() => null);
    const info = speakerInfo;
    const dl = info ? await upnp.status(sp.ip, info.id).catch(() => null) : null;
    if (queue !== q) return;
    const age = (now - q.startedAt) / 1000;
    const src = np ? np.source : '?';
    const ps = np ? np.playStatus : '?';
    const ts = dl && dl.state ? dl.state : '?';
    const playingNow = ps === 'PLAY_STATE' || ts === 'PLAYING';
    const paused = ps === 'PAUSE_STATE' || ts === 'PAUSED_PLAYBACK';

    // Played time, not counting pauses.
    if (q.lastTick && (paused || q.wasPaused)) q.pausedMs += now - q.lastTick;
    q.lastTick = now;
    q.wasPaused = paused;
    if (playingNow && !q.seenPlaying) { q.seenPlaying = true; q.playStartAt = now; q.pausedMs = 0; }
    // Count from when the speaker was first seen playing, so slow starts don't cut songs short.
    const played = (now - (q.playStartAt || q.startedAt) - q.pausedMs) / 1000;
    const length = q.duration || (dl && dl.duration) || 0;

    const diag = `${src}/${ps} dlna=${ts} pos=${dl && dl.position != null ? Math.round(dl.position) : '?'}/${Math.round(length) || '?'}s`;
    if (diag.replace(/pos=\d+/, '') !== lastDiag) {
      lastDiag = diag.replace(/pos=\d+/, '');
      musicLog(`track ${q.index + 1}/${q.items.length} at ${Math.round(played)}s: ${diag}`);
    }

    // Speaker switched off or to something else: stop following the queue.
    if (src === 'STANDBY' && age > 8) { musicLog('speaker went to standby, queue stopped'); queue = null; return; }
    const otherSource = np && !['UPNP', 'STORED_MUSIC', 'INVALID_SOURCE', 'STANDBY', ''].includes(src);
    if (otherSource && age > 8) { musicLog(`speaker switched to ${src}, queue stopped`); queue = null; return; }
    if (age < 4) return;

    let reason = '';
    if (q.seenPlaying && (ps === 'STOP_STATE' || ps === 'INVALID_PLAY_STATUS')) reason = `speaker says ${ps}`;
    else if (q.seenPlaying && (ts === 'STOPPED' || ts === 'NO_MEDIA_PRESENT')) reason = `DLNA player says ${ts}`;
    else if (q.seenPlaying && src === 'INVALID_SOURCE') reason = 'speaker dropped the source';
    else if (dl && dl.position != null && dl.duration > 0 && dl.position >= dl.duration - 0.5 && !playingNow) reason = 'position reached the end';
    else if (length > 0 && !paused && played >= length + 3) reason = `song length (${Math.round(length)}s) has passed`;
    else if (!q.seenPlaying && age > 30 && !paused) reason = 'track never started';
    if (reason) {
      musicLog(`moving on: ${reason}`);
      await playQueueIndex(q.index + 1);
    }
  } catch (e) {
    musicLog('check failed: ' + e.message);
  } finally { queueBusy = false; }
}, 2000);

const KEYS = new Set(['PLAY_PAUSE', 'PLAY', 'PAUSE', 'STOP', 'NEXT_TRACK', 'PREV_TRACK', 'MUTE', 'POWER',
  'THUMBS_UP', 'THUMBS_DOWN', 'SHUFFLE_ON', 'SHUFFLE_OFF', 'REPEAT_OFF', 'REPEAT_ONE', 'REPEAT_ALL', 'VOLUME_UP', 'VOLUME_DOWN']);

// ---------------------------------------------------------------- http
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(httpError(400, 'Bad JSON')); } });
    req.on('error', reject);
  });
}

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern + '$'), fn });

route('GET', '/api/state', async () => publicState());
route('GET', '/api/addresses', async () => ({ port: PORT, version: pkg.version, addresses: lanAddresses() }));
route('POST', '/api/refresh', async () => { await refresh(); return publicState(); });
route('POST', '/api/discover', async () => {
  const found = await discovery.discover();
  if (found.length) rememberSpeakers(found, false);
  return { found, state: publicState() };
});
route('POST', '/api/speakers', async (b) => ({ speaker: await addSpeakerByIp(b.ip) }));
route('POST', '/api/speakers/select', async (b) => {
  const rec = store.get().speakers.find((x) => x.id === b.id);
  if (!rec) throw httpError(404, 'Unknown speaker');
  store.update((s) => { s.currentSpeakerId = rec.id; });
  cachedSources = null; lastPlayed = null; icyTitle = '';
  useSpeaker(rec);
  return {};
});
route('DELETE', '/api/speakers/([\\w:-]+)', async (_b, m) => {
  store.update((s) => {
    s.speakers = s.speakers.filter((x) => x.id !== m[1]);
    if (s.currentSpeakerId === m[1]) s.currentSpeakerId = s.speakers[0] ? s.speakers[0].id : null;
  });
  useSpeaker(currentRecord());
  return {};
});
route('POST', '/api/volume', async (b) => { await needSpeaker().setVolume(b.value); scheduleRefresh(); return {}; });
route('POST', '/api/bass', async (b) => { await needSpeaker().setBass(b.value); return {}; });
route('GET', '/api/bass', async () => needSpeaker().bass());
route('POST', '/api/key', async (b) => {
  if (!KEYS.has(b.key)) throw httpError(400, 'Unknown button');
  ownActionAt = Date.now();
  if (queue && lastPlayed && lastPlayed.kind === 'music' && (b.key === 'NEXT_TRACK' || b.key === 'PREV_TRACK')) {
    await playQueueIndex(queue.index + (b.key === 'NEXT_TRACK' ? 1 : -1));
    return {};
  }
  await needSpeaker().key(b.key);
  scheduleRefresh(300);
  return {};
});
route('POST', '/api/name', async (b) => {
  const name = String(b.name || '').trim();
  if (!name || name.length > 60) throw httpError(400, 'Please enter a name up to 60 characters.');
  await needSpeaker().setName(name);
  speakerInfo = null;
  scheduleRefresh(300);
  return {};
});
route('POST', '/api/source', async (b) => {
  ownActionAt = Date.now();
  lastPlayed = null; icyTitle = ''; queue = null;
  await needSpeaker().selectSource(String(b.source), b.account ? String(b.account) : '');
  scheduleRefresh(500);
  return {};
});
route('POST', '/api/play', async (b) => { await playStation(b); return {}; });
route('POST', '/api/presets/([1-6])/play', async (_b, m) => { await playPreset(Number(m[1])); return {}; });
route('PUT', '/api/presets/([1-6])', async (b, m) => { await savePreset(Number(m[1]), b); scheduleRefresh(0); return {}; });
route('DELETE', '/api/presets/([1-6])', async (_b, m) => {
  const info = await ensureInfo();
  store.update((s) => { const l = store.presetsFor(info.id).slice(); l[Number(m[1]) - 1] = null; s.presets[info.id] = l; });
  scheduleRefresh(0);
  return {};
});
route('POST', '/api/presets/import', async () => { const n = await importSpeakerPresets(); broadcast(); return { imported: n }; });
route('PUT', '/api/settings', async (b) => {
  store.update((s) => {
    if (typeof b.proxyStreams === 'boolean') s.settings.proxyStreams = b.proxyStreams;
    if (typeof b.takeOverPresetButtons === 'boolean') s.settings.takeOverPresetButtons = b.takeOverPresetButtons;
    if (b.startVolume !== undefined) s.settings.startVolume = Math.max(0, Math.min(100, Math.round(Number(b.startVolume) || 0)));
    if (typeof b.country === 'string') s.settings.country = b.country.slice(0, 2).toUpperCase();
  });
  broadcast();
  return {};
});
route('GET', '/api/music/folders', async () => ({ folders: musicRoots() }));
route('POST', '/api/music/folders', async (b) => {
  const full = await music.checkFolder(b.path);
  if (!full) throw httpError(404, `Can't open that folder on the server. Check the path, for example D:\\Music`);
  const id = crypto.createHash('sha1').update(full).digest('hex').slice(0, 8);
  const name = String(b.name || '').trim() || require('path').basename(full) || full;
  store.update((s) => {
    s.musicFolders = (s.musicFolders || []).filter((f) => f.id !== id);
    s.musicFolders.push({ id, name, path: full });
  });
  broadcast();
  return { folders: musicRoots() };
});
route('DELETE', '/api/music/folders/(\\w+)', async (_b, m) => {
  store.update((s) => { s.musicFolders = (s.musicFolders || []).filter((f) => f.id !== m[1]); });
  broadcast();
  return { folders: musicRoots() };
});
route('GET', '/api/music/browse', async (_b, _m, q) => {
  const r = musicRoot(q.get('root'));
  const data = await music.browse(r.path, q.get('path') || '').catch((e) => { throw httpError(e.status || 404, 'Could not open that folder.'); });
  data.tracks = data.tracks.map((t) => ({ ...t, art: artPath(r.id, t) }));
  data.art = data.cover ? `/music/art/${r.id}/${enc(data.cover)}` : (data.tracks[0] ? data.tracks[0].art : '');
  return data;
});
route('GET', '/api/music/search', async (_b, _m, q) => {
  const term = String(q.get('q') || '').trim();
  if (term.length < 2) return { results: [] };
  const out = [];
  for (const r of musicRoots()) {
    for (const hit of await music.search(r.path, term, 150)) out.push({ ...hit, root: r.id, rootName: r.name });
    if (out.length >= 150) break;
  }
  return { results: out };
});
route('POST', '/api/music/play', async (b) => { await playMusic(b); return {}; });
route('GET', '/api/radio/search', async (_b, _m, q) => ({ stations: await radio.search({ q: q.get('q') || '', country: q.get('country') || '', tag: q.get('tag') || '' }) }));
route('GET', '/api/radio/top', async (_b, _m, q) => ({ stations: await radio.top({ country: q.get('country') || '' }) }));
route('GET', '/api/radio/countries', async () => ({ countries: await radio.countries() }));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p.startsWith('/stream/')) return await stream.handle(req, res, p.slice(8));
    const mm = /^\/music\/(file|art)\/(\w+)\/([\w-]+)(\.\w+)?$/.exec(p);
    if (mm) {
      const root = musicRoots().find((x) => x.id === mm[2]);
      if (!root) { res.writeHead(404); return res.end(); }
      return mm[1] === 'file' ? await music.serveFile(req, res, root.path, dec(mm[3])) : await music.serveArt(req, res, root.path, dec(mm[3]));
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`retry: 3000\nevent: state\ndata: ${JSON.stringify(publicState())}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => { clients.delete(res); clearInterval(ping); });
      return;
    }
    if (p.startsWith('/api/')) {
      for (const r of routes) {
        const m = r.method === req.method && r.re.exec(p);
        if (!m) continue;
        const body = ['POST', 'PUT'].includes(req.method) ? await readJson(req) : {};
        return json(res, 200, await r.fn(body, m, url.searchParams));
      }
      return json(res, 404, { error: 'Not found' });
    }
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);
    res.writeHead(405); res.end();
  } catch (e) {
    if (res.headersSent) return res.destroy();
    const status = e.status || 502;
    if (status >= 500) console.error(`${req.method} ${p}:`, e.message);
    json(res, status, { error: e.status ? e.message : `Could not reach the speaker (${e.message}). Is it switched on and on Wi-Fi?` });
  }
});

// Fallback polling in case the speaker's live connection drops.
setInterval(() => {
  if (!speaker) return;
  if (!speaker.wsConnected || clients.size) scheduleRefresh(0);
}, 15000);

// This computer's home-network addresses, most likely first (192.168.x, then 10.x, then 172.x, then the rest).
function lanAddresses() {
  const rank = (a) => (a.startsWith('192.168.') ? 0 : a.startsWith('10.') ? 1 : a.startsWith('172.') ? 2 : a.startsWith('169.254.') ? 9 : 3);
  return Object.values(require('os').networkInterfaces()).flat()
    .filter((a) => a && (a.family === 'IPv4' || a.family === 4) && !a.internal).map((a) => a.address)
    .sort((x, y) => rank(x) - rank(y));
}

server.listen(PORT, '0.0.0.0', async () => {
  const addrs = lanAddresses();
  console.log(`My SoundTouch ${pkg.version} is running.`);
  console.log('Open it on your phone at:');
  for (const a of addrs) console.log(`   http://${a}:${PORT}`);
  if (!stream.hasFfmpeg()) console.log('(Optional) ffmpeg not found: a few stations that only offer HLS streams will not play.');
  const rec = currentRecord();
  if (rec) {
    useSpeaker(rec);
  } else if (process.env.SPEAKER_IP) {
    addSpeakerByIp(process.env.SPEAKER_IP).catch((e) => console.log(e.message));
  } else {
    console.log('Looking for SoundTouch speakers...');
    const found = await discovery.discover().catch(() => []);
    if (found.length) {
      console.log('Found: ' + found.map((f) => `${f.name} (${f.ip})`).join(', '));
      rememberSpeakers(found, true);
    } else {
      console.log('No speaker found automatically yet. You can enter its address in the app under Settings.');
    }
  }
});

process.on('unhandledRejection', (e) => console.error('Unexpected:', e && e.message));
