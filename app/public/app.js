'use strict';
// My SoundTouch phone app. Talks only to the home server, which talks to the speaker.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SOURCE_NAMES = { UPNP: 'Internet radio', LOCAL_INTERNET_RADIO: 'Internet radio', INTERNET_RADIO: 'Internet radio', TUNEIN: 'TuneIn',
  SPOTIFY: 'Spotify', BLUETOOTH: 'Bluetooth', AUX: 'AUX input', STORED_MUSIC: 'Music library', AMAZON: 'Amazon Music',
  DEEZER: 'Deezer', IHEART: 'iHeartRadio', PANDORA: 'Pandora', STANDBY: 'Standby', INVALID_SOURCE: '', AIRPLAY: 'AirPlay' };
const GENRES = ['pop', 'rock', 'news', 'classical', 'jazz', 'dance', 'talk', 'country', '80s', 'chillout', 'sport'];

let state = null;
let volumeDragging = false;
let volumeTimer = null;
let currentGenre = '';

// ------------------------------------------------------------------ api
async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status})`);
  return data;
}

async function act(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg);
    return r;
  } catch (e) {
    toast(e.message, true);
  }
}

let toastTimer;
function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, err ? 5000 : 2200);
}

// ------------------------------------------------------------------ live updates
function connectEvents() {
  const es = new EventSource('api/events');
  es.addEventListener('state', (ev) => { state = JSON.parse(ev.data); render(); });
  es.onerror = () => {
    $('#status-dot').className = 'dot off';
    $('#speaker-sub').textContent = 'Can\'t reach the home server. Retrying…';
  };
}

// ------------------------------------------------------------------ rendering
function render() {
  if (!state) return;
  const sp = state.speaker;
  const info = sp && sp.info;
  const np = sp && sp.nowPlaying;
  const hasSpeaker = !!state.currentSpeakerId;

  $('#speaker-name').textContent = info ? info.name : hasSpeaker ? 'SoundTouch' : 'No speaker yet';
  $('#status-dot').className = 'dot ' + (sp && sp.online ? 'on' : hasSpeaker ? 'off' : '');
  $('#speaker-sub').textContent = !hasSpeaker ? 'Open Settings to find your speaker'
    : !sp ? 'Connecting…'
    : !sp.online ? 'Speaker not responding. Is it on Wi-Fi?'
    : (info.type || 'SoundTouch') + (np && np.source === 'STANDBY' ? ' · standby' : ' · connected');

  const standby = !np || np.source === 'STANDBY';
  $('#power-btn').classList.toggle('on', !standby);

  // Now playing
  const art = $('#np-art');
  const img = np && !standby && (np.art || (np.station && np.station.image));
  const artKey = img || 'speaker';
  if (art.dataset.src !== artKey) {
    art.dataset.src = artKey;
    art.classList.toggle('speaker', !img);
    art.innerHTML = img
      ? `<img src="${esc(img)}" alt="" onerror="this.parentNode.classList.add('speaker');this.src='speaker.jpg'">`
      : '<img src="speaker.jpg" alt="">';
  }
  if (!np || standby) {
    $('#np-source').textContent = np ? 'Standby' : '–';
    $('#np-title').textContent = np ? 'Speaker is off' : 'Nothing playing';
    $('#np-sub').textContent = np ? 'Tap a preset or a station to start' : '';
  } else {
    $('#np-source').textContent = np.isMusic ? 'My music' + (np.queue && np.queue.length > 1 ? ` · ${np.queue.index + 1} of ${np.queue.length}` : '')
      : np.isRadio ? 'Internet radio' : SOURCE_NAMES[np.source] ?? np.source;
    const title = np.stationName || np.itemName || np.track || SOURCE_NAMES[np.source] || 'Playing';
    const subParts = [];
    if (np.track && np.track !== title) subParts.push(np.track);
    if (np.artist) subParts.push(np.artist);
    if (np.isMusic && np.album) subParts.push(np.album);
    if (!subParts.length && np.description) subParts.push(np.description);
    $('#np-title').textContent = title;
    $('#np-sub').textContent = subParts.join(' · ');
  }
  const playing = np && ['PLAY_STATE', 'BUFFERING_STATE'].includes(np.playStatus);
  $('#playpause').classList.toggle('playing', !!playing);
  const radioNow = !np || standby || np.isRadio;
  document.querySelectorAll('[data-key=PREV_TRACK],[data-key=NEXT_TRACK]').forEach((b) => { b.disabled = radioNow; });

  // Volume
  if (sp && sp.volume && !volumeDragging) {
    $('#volume').value = sp.volume.actual;
    $('#volume-num').textContent = sp.volume.actual;
  }
  $('#mute-btn').classList.toggle('muted', !!(sp && sp.volume && sp.volume.muted));

  renderPresets(np);
  renderRecent(np);
  renderSources(np);
  renderSettings();
  renderMusicFolders();
  markPlayingTrack();
}

function renderPresets(np) {
  const el = $('#presets');
  const active = np && np.source !== 'STANDBY' ? np.activePreset : 0;
  el.innerHTML = (state.presets.length ? state.presets : Array(6).fill(null)).map((p, i) => {
    const n = i + 1;
    if (!p) return `<div class="preset empty" data-n="${n}"><span class="num">${n}</span><span class="name">Empty</span></div>`;
    return `<div class="preset${active === n ? ' active' : ''}" data-n="${n}"><span class="num">${n}</span>
      ${p.image ? `<img src="${esc(p.image)}" alt="" onerror="this.style.visibility='hidden'">` : ''}
      <span class="name">${esc(p.name)}</span></div>`;
  }).join('');
}

function stationRow(s, opts = {}) {
  const sub = [s.country, s.codec && `${s.codec}${s.bitrate ? ' ' + s.bitrate + 'k' : ''}`, (s.tags || []).slice(0, 2).join(', ')].filter(Boolean).join(' · ');
  return `<div class="item${opts.current ? ' current' : ''}" data-station='${esc(JSON.stringify(s))}'>
    ${s.image ? `<img src="${esc(s.image)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'ph'}))">` : '<div class="ph"></div>'}
    <div class="meta" data-act="play"><div class="t">${esc(s.name)}${s.hls ? '<span class="badge" title="Needs ffmpeg on the server">HLS</span>' : ''}</div><div class="s">${esc(sub)}</div></div>
    <div class="actions">
      <button class="icon-btn" data-act="play" aria-label="Play"><svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg></button>
      <button class="icon-btn" data-act="save" aria-label="Save to a preset"><svg viewBox="0 0 24 24"><path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.4 6.5 20.3l1-6.2L3 9.7l6.2-.9z"/></svg></button>
    </div></div>`;
}

function renderRecent(np) {
  const cur = np && np.station && np.station.url;
  $('#recent').innerHTML = state.recent.length
    ? state.recent.slice(0, 5).map((s) => stationRow(s, { current: s.url === cur && np.source !== 'STANDBY' })).join('')
    : '<div class="muted small">Stations you play will show up here.</div>';
}

function renderSources(np) {
  const sources = (state.speaker && state.speaker.sources) || [];
  const wanted = sources.filter((s) => ['AUX', 'BLUETOOTH'].includes(s.source) && s.status !== 'UNAVAILABLE');
  const seen = new Set();
  $('#sources').innerHTML = wanted.filter((s) => (seen.has(s.source) ? false : seen.add(s.source))).map((s) =>
    `<button class="chip${np && np.source === s.source ? ' on' : ''}" data-source="${esc(s.source)}" data-account="${esc(s.account)}">${esc(SOURCE_NAMES[s.source] || s.name)}</button>`
  ).join('') || '<div class="muted small">No other inputs found.</div>';
}

function renderSettings() {
  const list = $('#speaker-list');
  list.innerHTML = state.speakers.length ? state.speakers.map((s) => `
    <div class="item${s.id === state.currentSpeakerId ? ' current' : ''}">
      <div class="meta" data-speaker="${esc(s.id)}"><div class="t">${esc(s.name || 'SoundTouch')}</div><div class="s">${esc(s.type || '')} · ${esc(s.ip)}</div></div>
      <button class="icon-btn" data-remove="${esc(s.id)}" aria-label="Forget this speaker"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>`).join('') : '<div class="muted small">No speakers yet. Make sure your SoundTouch is switched on, then search.</div>';

  const info = state.speaker && state.speaker.info;
  const rn = $('#rename-input');
  if (document.activeElement !== rn) rn.value = info ? info.name : '';
  $('#speaker-details').textContent = info ? `${info.type} · ${info.ip} · ID ${info.id}${info.software ? ' · software ' + info.software : ''}` : '';
  $('#set-buttons').checked = state.settings.takeOverPresetButtons;
  $('#set-proxy').checked = state.settings.proxyStreams;
  const sv = $('#set-startvol');
  if (document.activeElement !== sv) { sv.value = state.settings.startVolume ?? 15; showStartVol(); }
  if ($('#set-country').value !== state.settings.country && $('#set-country').options.length > 1) $('#set-country').value = state.settings.country;
  $('#ffmpeg-note').textContent = state.ffmpeg
    ? 'ffmpeg is installed on the server, so HLS-only stations can play too.'
    : 'Tip: a few stations only offer "HLS" streams. They play if ffmpeg is installed on the home server (see the setup guide).';
  $('#about').textContent = `My SoundTouch ${state.version} · runs on your home server, no Bose cloud needed`;
}

// ------------------------------------------------------------------ sheets
function openSheet(html) {
  $('#sheet').innerHTML = html;
  $('#sheet').hidden = false;
  $('#sheet-backdrop').hidden = false;
}
function closeSheet() { $('#sheet').hidden = true; $('#sheet-backdrop').hidden = true; }
$('#sheet-backdrop').addEventListener('click', closeSheet);

function presetPicker(title, onPick) {
  openSheet(`<h3>${esc(title)}</h3><div class="muted small">Pick a preset button. This replaces what's on it.</div>
    <div class="grid">${state.presets.map((p, i) => `<button class="btn ghost" data-pick="${i + 1}">${i + 1}<br><span class="small muted">${esc(p ? p.name : 'Empty')}</span></button>`).join('')}</div>
    <button class="btn ghost" data-close>Cancel</button>`);
  $('#sheet').onclick = (e) => {
    const b = e.target.closest('[data-pick]');
    if (b) { closeSheet(); onPick(Number(b.dataset.pick)); }
    if (e.target.closest('[data-close]')) closeSheet();
  };
}

function presetMenu(n) {
  const p = state.presets[n - 1];
  const np = state.speaker && state.speaker.nowPlaying;
  const canSaveNow = np && np.source !== 'STANDBY' && (np.isRadio || np.isMusic || np.presetable);
  const nowName = np ? (np.isMusic ? (np.album || 'this album') : (np.stationName || np.itemName || np.track)) : '';
  openSheet(`<h3>Preset ${n}${p ? ': ' + esc(p.name) : ''}</h3>
    ${canSaveNow ? `<button class="btn" data-a="savenow">Save what's playing now${nowName ? ` (${esc(nowName)})` : ''}</button>` : ''}
    <button class="btn ghost" data-a="find">Find a radio station for it</button>
    ${p ? `<button class="btn ghost" data-a="rename">Rename</button><button class="btn danger" data-a="clear">Clear this preset</button>` : ''}
    <button class="btn ghost" data-a="close">Cancel</button>`);
  $('#sheet').onclick = async (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const what = a.dataset.a;
    closeSheet();
    if (what === 'savenow') act(() => api('PUT', `api/presets/${n}`, { fromNowPlaying: true }), `Saved to preset ${n}`);
    if (what === 'find') { show('radio'); $('#search-q').focus(); toast(`Tap the star on a station to save it to ${n}`); }
    if (what === 'clear') act(() => api('DELETE', `api/presets/${n}`), `Preset ${n} cleared`);
    if (what === 'rename') {
      const name = prompt('Name for this preset', p.name);
      if (name && name.trim()) act(() => api('PUT', `api/presets/${n}`, { renameOnly: true, name: name.trim() }), 'Renamed');
    }
  };
}

// ------------------------------------------------------------------ events
document.querySelectorAll('[data-key]').forEach((b) => b.addEventListener('click', () => act(() => api('POST', 'api/key', { key: b.dataset.key }))));
$('#power-btn').addEventListener('click', () => act(() => api('POST', 'api/key', { key: 'POWER' })));
$('#mute-btn').addEventListener('click', () => act(() => api('POST', 'api/key', { key: 'MUTE' })));

const vol = $('#volume');
vol.addEventListener('input', () => {
  volumeDragging = true;
  $('#volume-num').textContent = vol.value;
  clearTimeout(volumeTimer);
  volumeTimer = setTimeout(() => api('POST', 'api/volume', { value: Number(vol.value) }).catch((e) => toast(e.message, true)), 120);
});
vol.addEventListener('change', () => {
  clearTimeout(volumeTimer);
  api('POST', 'api/volume', { value: Number(vol.value) }).catch((e) => toast(e.message, true))
    .finally(() => setTimeout(() => { volumeDragging = false; }, 600));
});

// Presets: tap plays, long-press (or right-click) opens the menu.
let pressTimer = null, longPressed = false;
const presetsEl = $('#presets');
presetsEl.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.preset');
  if (!el) return;
  longPressed = false;
  pressTimer = setTimeout(() => { longPressed = true; if (navigator.vibrate) navigator.vibrate(20); presetMenu(Number(el.dataset.n)); }, 550);
});
['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => presetsEl.addEventListener(t, () => clearTimeout(pressTimer)));
presetsEl.addEventListener('contextmenu', (e) => e.preventDefault());
presetsEl.addEventListener('click', (e) => {
  const el = e.target.closest('.preset');
  if (!el || longPressed) return;
  const n = Number(el.dataset.n);
  if (el.classList.contains('empty')) return presetMenu(n);
  act(() => api('POST', `api/presets/${n}/play`));
});

function onStationClick(e) {
  const btn = e.target.closest('[data-act]');
  const row = e.target.closest('[data-station]');
  if (!btn || !row) return;
  const s = JSON.parse(row.dataset.station);
  if (btn.dataset.act === 'play') {
    toast(`Starting ${s.name}…`);
    act(() => api('POST', 'api/play', s));
  } else if (btn.dataset.act === 'save') {
    presetPicker(`Save "${s.name}"`, (n) => act(() => api('PUT', `api/presets/${n}`, { station: s }), `Saved to preset ${n}`));
  }
}
$('#recent').addEventListener('click', onStationClick);
$('#results').addEventListener('click', onStationClick);

$('#sources').addEventListener('click', (e) => {
  const c = e.target.closest('[data-source]');
  if (c) act(() => api('POST', 'api/source', { source: c.dataset.source, account: c.dataset.account }));
});

// Tabs
function show(view) {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'radio' && !$('#results').children.length) loadTop();
  if (view === 'music') openMusic();
  window.scrollTo(0, 0);
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));

// Radio search
let searchSeq = 0;
async function runSearch(path, label) {
  const seq = ++searchSeq;
  $('#search-status').innerHTML = `<span class="spin"></span> ${esc(label)}`;
  try {
    const { stations } = await api('GET', path);
    if (seq !== searchSeq) return;
    $('#search-status').textContent = stations.length ? '' : 'No stations found. Try a shorter name or another country.';
    $('#results').innerHTML = stations.map((s) => stationRow(s)).join('');
  } catch (e) {
    if (seq === searchSeq) $('#search-status').textContent = e.message;
  }
}
function loadTop() {
  const c = $('#search-country').value;
  runSearch(`api/radio/top?country=${encodeURIComponent(c)}`, 'Loading popular stations…');
}
function doSearch() {
  const q = $('#search-q').value.trim();
  const c = $('#search-country').value;
  if (!q && !currentGenre) return loadTop();
  runSearch(`api/radio/search?q=${encodeURIComponent(q)}&country=${encodeURIComponent(c)}&tag=${encodeURIComponent(currentGenre)}`, 'Searching…');
}
$('#search-form').addEventListener('submit', (e) => { e.preventDefault(); $('#search-q').blur(); doSearch(); });
let typeTimer;
$('#search-q').addEventListener('input', () => { clearTimeout(typeTimer); typeTimer = setTimeout(doSearch, 450); });
$('#search-country').addEventListener('change', doSearch);
$('#genres').innerHTML = GENRES.map((g) => `<button class="chip" data-genre="${g}">${g}</button>`).join('');
$('#genres').addEventListener('click', (e) => {
  const c = e.target.closest('[data-genre]');
  if (!c) return;
  currentGenre = currentGenre === c.dataset.genre ? '' : c.dataset.genre;
  document.querySelectorAll('#genres .chip').forEach((x) => x.classList.toggle('on', x.dataset.genre === currentGenre));
  doSearch();
});

async function loadCountries() {
  try {
    const { countries } = await api('GET', 'api/radio/countries');
    const opts = countries.map((c) => `<option value="${esc(c.code)}">${esc(c.name)}</option>`).join('');
    $('#search-country').insertAdjacentHTML('beforeend', opts);
    $('#set-country').insertAdjacentHTML('beforeend', opts);
    if (state && state.settings.country) { $('#search-country').value = state.settings.country; $('#set-country').value = state.settings.country; }
  } catch {}
}

// Settings
$('#discover-btn').addEventListener('click', async () => {
  const b = $('#discover-btn');
  b.disabled = true; b.innerHTML = '<span class="spin"></span> Searching (up to 30 seconds)…';
  const r = await act(() => api('POST', 'api/discover'));
  b.disabled = false; b.textContent = 'Search my network for speakers';
  if (r) toast(r.found.length ? `Found ${r.found.map((f) => f.name).join(', ')}` : 'No speakers found. Try entering its IP address.', !r.found.length);
});
$('#add-ip').addEventListener('submit', async (e) => {
  e.preventDefault();
  const ip = $('#add-ip-input').value.trim();
  if (!ip) return;
  const r = await act(() => api('POST', 'api/speakers', { ip }));
  if (r) { toast(`Added ${r.speaker.name}`); $('#add-ip-input').value = ''; }
});
$('#speaker-list').addEventListener('click', (e) => {
  const sel = e.target.closest('[data-speaker]');
  const rm = e.target.closest('[data-remove]');
  if (rm && confirm('Forget this speaker? Its presets in this app are kept.')) act(() => api('DELETE', `api/speakers/${rm.dataset.remove}`));
  else if (sel) act(() => api('POST', 'api/speakers/select', { id: sel.dataset.speaker }), 'Switched speaker');
});
$('#rename').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#rename-input').value.trim();
  if (name) { $('#rename-input').blur(); act(() => api('POST', 'api/name', { name }), 'Speaker renamed'); }
});
$('#set-buttons').addEventListener('change', (e) => act(() => api('PUT', 'api/settings', { takeOverPresetButtons: e.target.checked })));
function showStartVol() { const v = Number($('#set-startvol').value); $('#startvol-num').textContent = v ? v : 'Off'; }
$('#set-startvol').addEventListener('input', showStartVol);
$('#set-startvol').addEventListener('change', (e) => act(() => api('PUT', 'api/settings', { startVolume: Number(e.target.value) }), 'Saved'));
$('#set-proxy').addEventListener('change', (e) => act(() => api('PUT', 'api/settings', { proxyStreams: e.target.checked })));
$('#set-country').addEventListener('change', (e) => {
  $('#search-country').value = e.target.value;
  $('#results').innerHTML = '';
  act(() => api('PUT', 'api/settings', { country: e.target.value }), 'Saved');
});
$('#import-btn').addEventListener('click', async () => {
  const r = await act(() => api('POST', 'api/presets/import'));
  if (r) toast(r.imported ? `Copied ${r.imported} preset(s) from the speaker` : 'Nothing to copy: slots are full or the speaker has no presets');
});

// Bass (only on speakers that support it)
async function loadBass() {
  try {
    const b = await api('GET', 'api/bass');
    if (!b.available) return;
    const el = $('#bass');
    el.min = b.min; el.max = b.max; el.value = b.value;
    $('#bass-field').hidden = false;
    el.onchange = () => act(() => api('POST', 'api/bass', { value: Number(el.value) }));
  } catch {}
}

// Full screen: Chrome only allows it after a tap, so we ask on the first tap
// (and again after the phone leaves full screen, e.g. when switching apps).
const fsWanted = () => localStorage.getItem('fullscreen') !== 'off';
function enterFullscreen() {
  const el = document.documentElement;
  if (!fsWanted() || document.fullscreenElement || !el.requestFullscreen) return;
  el.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}
document.addEventListener('click', enterFullscreen, true);
$('#set-fullscreen').checked = fsWanted();
$('#set-fullscreen').addEventListener('change', (e) => {
  localStorage.setItem('fullscreen', e.target.checked ? 'on' : 'off');
  if (!e.target.checked && document.fullscreenElement) document.exitFullscreen().catch(() => {});
});

// ------------------------------------------------------------------ my music
let musicLoc = null;      // { root, path } or null for the list of folders
let musicData = null;
let musicLoadedFor = '';

const FOLDER_ICON = '<svg viewBox="0 0 24 24"><path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/></svg>';
const NOTE_ICON = '<svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z"/></svg>';

function musicFolders() { return (state && state.musicFolders) || []; }

function openMusic() {
  const roots = musicFolders();
  $('#music-empty').hidden = roots.length > 0;
  $('#music-browser').hidden = roots.length === 0;
  if (!roots.length) return;
  if (musicLoc && musicLoc.root && !roots.find((r) => r.id === musicLoc.root)) musicLoc = null;
  if (!musicLoc) musicLoc = roots.length === 1 ? { root: roots[0].id, path: '' } : { root: null, path: '' };
  const key = JSON.stringify(musicLoc);
  if (key !== musicLoadedFor || !$('#music-list').children.length) loadMusic();
}

function renderCrumbs() {
  const roots = musicFolders();
  const parts = [];
  if (roots.length > 1) parts.push(`<button data-crumb-root="">All music</button>`);
  if (musicLoc.root) {
    const r = roots.find((x) => x.id === musicLoc.root);
    parts.push(`<button data-crumb-root="${esc(musicLoc.root)}" data-crumb-path="">${esc(r ? r.name : 'Music')}</button>`);
    const segs = musicLoc.path ? musicLoc.path.split('/') : [];
    segs.forEach((seg, i) => parts.push(`<button data-crumb-root="${esc(musicLoc.root)}" data-crumb-path="${esc(segs.slice(0, i + 1).join('/'))}">${esc(seg)}</button>`));
  }
  $('#music-crumbs').innerHTML = parts.join('<span class="sep">›</span>');
}

async function loadMusic() {
  musicLoadedFor = JSON.stringify(musicLoc);
  renderCrumbs();
  $('#music-q').value = '';
  const list = $('#music-list');
  if (!musicLoc.root) {
    $('#music-head').hidden = true;
    $('#music-status').textContent = '';
    list.innerHTML = musicFolders().map((r) => `<div class="item" data-open-root="${esc(r.id)}"><div class="ph folder">${FOLDER_ICON}</div><div class="meta"><div class="t">${esc(r.name)}</div><div class="s">${esc(r.path)}</div></div></div>`).join('');
    return;
  }
  $('#music-status').innerHTML = '<span class="spin"></span> Loading…';
  list.innerHTML = '';
  try {
    const data = await api('GET', `api/music/browse?root=${encodeURIComponent(musicLoc.root)}&path=${encodeURIComponent(musicLoc.path)}`);
    if (musicLoadedFor !== JSON.stringify(musicLoc)) return;
    musicData = data;
    $('#music-status').textContent = data.folders.length || data.tracks.length ? '' : 'This folder is empty.';
    const head = $('#music-head');
    head.hidden = !musicLoc.path && !data.tracks.length;
    const first = data.tracks[0] || {};
    const title = data.tracks.length && first.album ? first.album : (musicLoc.path.split('/').pop() || (musicFolders().find((r) => r.id === musicLoc.root) || {}).name || 'Music');
    $('#music-head-title').textContent = title;
    const artists = [...new Set(data.tracks.map((t) => t.artist).filter(Boolean))];
    $('#music-head-sub').textContent = [artists.length === 1 ? artists[0] : artists.length > 1 ? 'Various artists' : '',
      data.tracks.length ? `${data.tracks.length} track${data.tracks.length > 1 ? 's' : ''}` : '', data.folders.length ? `${data.folders.length} folder${data.folders.length > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ');
    $('#music-head-art').innerHTML = data.art ? `<img src="${esc(data.art)}" alt="" onerror="this.remove()">` : NOTE_ICON;
    list.innerHTML =
      data.folders.map((f) => `<div class="item" data-open-path="${esc(f.path)}"><div class="ph folder">${FOLDER_ICON}</div><div class="meta"><div class="t">${esc(f.name)}</div></div>
        <div class="actions"><button class="icon-btn" data-mplay-folder="${esc(f.path)}" aria-label="Play folder"><svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg></button></div></div>`).join('') +
      data.tracks.map((t, i) => `<div class="item" data-track="${esc(t.path)}"><span class="num">${t.track || i + 1}</span><div class="meta"><div class="t">${esc(t.title)}</div><div class="s">${esc([t.artist, data.folders.length || artists.length > 1 ? t.album : ''].filter(Boolean).join(' · '))}</div></div></div>`).join('');
    markPlayingTrack();
  } catch (e) {
    $('#music-status').textContent = e.message;
  }
}

function markPlayingTrack() {
  const np = state && state.speaker && state.speaker.nowPlaying;
  const cur = np && np.isMusic && np.source !== 'STANDBY' ? np.musicPath : null;
  document.querySelectorAll('#music-list [data-track]').forEach((el) => el.classList.toggle('playing', el.dataset.track === cur));
}

$('#music-crumbs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  musicLoc = { root: b.dataset.crumbRoot || null, path: b.dataset.crumbPath || '' };
  loadMusic();
});
$('#music-list').addEventListener('click', (e) => {
  const playFolder = e.target.closest('[data-mplay-folder]');
  if (playFolder) { toast('Starting…'); return act(() => api('POST', 'api/music/play', { root: musicLoc.root, path: playFolder.dataset.mplayFolder })); }
  const root = e.target.closest('[data-open-root]');
  if (root) { musicLoc = { root: root.dataset.openRoot, path: '' }; return loadMusic(); }
  const folder = e.target.closest('[data-open-path]');
  if (folder) {
    musicLoc = { root: folder.dataset.root || musicLoc.root, path: folder.dataset.openPath };
    window.scrollTo(0, 0);
    return loadMusic();
  }
  const track = e.target.closest('[data-track]');
  if (track) {
    const root = track.dataset.root || musicLoc.root;
    act(() => api('POST', 'api/music/play', { root, path: track.dataset.track }));
  }
});
$('#music-head').addEventListener('click', (e) => {
  const b = e.target.closest('[data-mact]');
  if (!b || !musicLoc.root) return;
  if (b.dataset.mact === 'playall') act(() => api('POST', 'api/music/play', { root: musicLoc.root, path: musicLoc.path }));
  if (b.dataset.mact === 'shuffle') act(() => api('POST', 'api/music/play', { root: musicLoc.root, path: musicLoc.path, shuffle: true }));
  if (b.dataset.mact === 'save') {
    const name = $('#music-head-title').textContent;
    const image = musicData && musicData.art;
    presetPicker(`Save "${name}"`, (n) => act(() => api('PUT', `api/presets/${n}`, { music: { root: musicLoc.root, path: musicLoc.path, name, image } }), `Saved to preset ${n}`));
  }
});
let musicTimer;
$('#music-q').addEventListener('input', () => { clearTimeout(musicTimer); musicTimer = setTimeout(musicSearch, 450); });
$('#music-search').addEventListener('submit', (e) => { e.preventDefault(); $('#music-q').blur(); musicSearch(); });
async function musicSearch() {
  const q = $('#music-q').value.trim();
  if (q.length < 2) { if (!q) loadMusic(); return; }
  $('#music-head').hidden = true;
  $('#music-status').innerHTML = '<span class="spin"></span> Searching…';
  try {
    const { results } = await api('GET', `api/music/search?q=${encodeURIComponent(q)}`);
    if ($('#music-q').value.trim() !== q) return;
    $('#music-status').textContent = results.length ? '' : 'Nothing found.';
    $('#music-list').innerHTML = results.map((r) => r.type === 'folder'
      ? `<div class="item" data-open-path="${esc(r.path)}" data-root="${esc(r.root)}"><div class="ph folder">${FOLDER_ICON}</div><div class="meta"><div class="t">${esc(r.name)}</div><div class="s">${esc(r.path)}</div></div></div>`
      : `<div class="item" data-track="${esc(r.path)}" data-root="${esc(r.root)}"><div class="ph folder">${NOTE_ICON}</div><div class="meta"><div class="t">${esc(r.name.replace(/\.\w+$/, ''))}</div><div class="s">${esc(r.path)}</div></div></div>`).join('');
  } catch (e) { $('#music-status').textContent = e.message; }
}

function renderMusicFolders() {
  const el = $('#music-folder-list');
  const roots = musicFolders();
  el.innerHTML = roots.length ? roots.map((r) => `<div class="item"><div class="meta"><div class="t">${esc(r.name)}</div><div class="s">${esc(r.path)}</div></div>
    <button class="icon-btn" data-remove-music="${esc(r.id)}" aria-label="Remove"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`).join('')
    : '<div class="muted small">No music folders yet.</div>';
  if ($('#view-music').classList.contains('active')) {
    $('#music-empty').hidden = roots.length > 0;
    $('#music-browser').hidden = roots.length === 0;
  }
}
$('#music-folder-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-remove-music]');
  if (b && confirm('Remove this music folder from the app? Your files are not touched.')) act(() => api('DELETE', `api/music/folders/${b.dataset.removeMusic}`), 'Removed');
});
document.querySelectorAll('.add-music-folder').forEach((f) => f.addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = f.querySelector('input');
  const path = input.value.trim();
  if (!path) return;
  const r = await act(() => api('POST', 'api/music/folders', { path }));
  if (r) {
    input.value = '';
    toast('Music folder added');
    state.musicFolders = r.folders;
    musicLoc = null; musicLoadedFor = '';
    if ($('#view-music').classList.contains('active')) openMusic();
  }
}));

// ------------------------------------------------------------------ start
(async function start() {
  try { state = await api('GET', 'api/state'); render(); } catch {}
  connectEvents();
  loadCountries();
  if (state && !state.currentSpeakerId) show('settings');
  setTimeout(loadBass, 1500);
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
