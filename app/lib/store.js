'use strict';
// Saves settings, speakers and presets to data/config.json next to the app.
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'config.json');

const DEFAULTS = {
  speakers: [],            // [{ id, ip, name, type }]
  currentSpeakerId: null,
  presets: {},             // { [speakerId]: [p1..p6] } each null or { name, image, kind, url, contentItem }
  settings: {
    proxyStreams: true,    // send radio through this server (handles https, song titles, playlists)
    takeOverPresetButtons: true, // physical 1-6 buttons on the speaker play this app's presets
    country: '',           // default country code for radio search, e.g. GB
    startVolume: 15,       // volume to drop to when the speaker wakes up (0 = off)
  },
  recent: [],
  musicFolders: [],        // [{ id, name, path }] folders on this computer with your music              // last stations played from the app
};

let state = load();

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { ...DEFAULTS, ...raw, settings: { ...DEFAULTS.settings, ...(raw.settings || {}) } };
  } catch {
    return JSON.parse(JSON.stringify(DEFAULTS));
  }
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, FILE);
  }, 100);
}

function get() { return state; }

function update(fn) {
  fn(state);
  save();
  return state;
}

function presetsFor(id) {
  const p = state.presets[id];
  if (Array.isArray(p) && p.length === 6) return p;
  return [null, null, null, null, null, null];
}

module.exports = { get, update, presetsFor, DATA_DIR };
