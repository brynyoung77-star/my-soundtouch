'use strict';
// Talks to one SoundTouch speaker over its local Web API (HTTP 8090, WebSocket 8080).
const EventEmitter = require('events');
const xml = require('./xml');

const HTTP_PORT = Number(process.env.SOUNDTOUCH_HTTP_PORT || 8090);
const WS_PORT = Number(process.env.SOUNDTOUCH_WS_PORT || 8080);

class Speaker extends EventEmitter {
  constructor(ip) {
    super();
    this.ip = ip;
    this.ws = null;
    this.wsConnected = false;
    this.closed = false;
    this.retryMs = 2000;
  }

  base() { return `http://${this.ip}:${HTTP_PORT}`; }

  async request(method, path, body) {
    const res = await fetch(this.base() + path, {
      method,
      body,
      headers: body ? { 'Content-Type': 'application/xml' } : undefined,
      signal: AbortSignal.timeout(5000),
    });
    const txt = await res.text();
    if (!res.ok || /<errors[\s>]/.test(txt)) {
      const msg = xml.text(txt, 'error') || `HTTP ${res.status}`;
      throw new Error(`Speaker said: ${msg}`);
    }
    return txt;
  }

  async info() {
    const x = await this.request('GET', '/info');
    const root = xml.element(x, 'info');
    const comps = xml.elements(x, 'component').map((c) => ({
      category: xml.text(c.inner, 'componentCategory'),
      version: xml.text(c.inner, 'softwareVersion'),
    }));
    const net = xml.elements(x, 'networkInfo').map((n) => ({
      type: n.attrs.type, mac: xml.text(n.inner, 'macAddress'), ip: xml.text(n.inner, 'ipAddress'),
    }));
    return {
      id: root ? root.attrs.deviceID : '',
      name: xml.text(x, 'name'),
      type: xml.text(x, 'type'),
      software: (comps.find((c) => c.category === 'SCM') || comps[0] || {}).version || '',
      network: net,
      ip: this.ip,
    };
  }

  async nowPlaying() {
    return parseNowPlaying(await this.request('GET', '/now_playing'));
  }

  async volume() {
    const x = await this.request('GET', '/volume');
    return {
      target: Number(xml.text(x, 'targetvolume')) || 0,
      actual: Number(xml.text(x, 'actualvolume')) || 0,
      muted: xml.text(x, 'muteenabled') === 'true',
    };
  }

  async presets() {
    const x = await this.request('GET', '/presets');
    return xml.elements(x, 'preset').map((p) => {
      const ci = xml.element(p.inner, 'ContentItem');
      return {
        id: Number(p.attrs.id),
        name: ci ? xml.text(ci.inner, 'itemName') : '',
        image: ci ? xml.text(ci.inner, 'containerArt') : '',
        contentItem: ci ? ci.raw : null,
        source: ci ? ci.attrs.source : '',
      };
    });
  }

  async sources() {
    const x = await this.request('GET', '/sources');
    return xml.elements(x, 'sourceItem').map((s) => ({
      source: s.attrs.source,
      account: s.attrs.sourceAccount || '',
      status: s.attrs.status,
      local: s.attrs.isLocal === 'true',
      name: xml.unescape(s.inner.trim()) || s.attrs.source,
    }));
  }

  async bass() {
    try {
      const x = await this.request('GET', '/bass');
      const caps = await this.request('GET', '/bassCapabilities');
      return {
        available: xml.text(caps, 'bassAvailable') !== 'false',
        min: Number(xml.text(caps, 'bassMin')), max: Number(xml.text(caps, 'bassMax')),
        value: Number(xml.text(x, 'actualbass')),
      };
    } catch { return { available: false }; }
  }

  setBass(v) { return this.request('POST', '/bass', `<bass>${Math.round(v)}</bass>`); }

  setVolume(v) {
    const n = Math.max(0, Math.min(100, Math.round(Number(v))));
    return this.request('POST', '/volume', `<volume>${n}</volume>`);
  }

  async key(name) {
    if (!/^[A-Z0-9_]+$/.test(name)) throw new Error('Bad key');
    await this.request('POST', '/key', `<key state="press" sender="Gabbo">${name}</key>`);
    await this.request('POST', '/key', `<key state="release" sender="Gabbo">${name}</key>`);
  }

  setName(name) { return this.request('POST', '/name', `<name>${xml.escape(name)}</name>`); }

  select(contentItemXml) { return this.request('POST', '/select', contentItemXml); }

  selectSource(source, account) {
    const acc = account ? ` sourceAccount="${xml.escape(account)}"` : '';
    return this.select(`<ContentItem source="${xml.escape(source)}"${acc}></ContentItem>`);
  }

  // Live updates. Emits 'update' with the raw XML and 'presetButton' with a number 1-6.
  connect() {
    if (this.closed || typeof WebSocket === 'undefined') return;
    let ws;
    try {
      ws = new WebSocket(`ws://${this.ip}:${WS_PORT}/`, 'gabbo');
    } catch (e) {
      return this.scheduleReconnect();
    }
    this.ws = ws;
    ws.addEventListener('open', () => {
      this.wsConnected = true;
      this.retryMs = 2000;
      this.emit('ws', true);
    });
    ws.addEventListener('message', (ev) => {
      const data = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
      if (!data.includes('<updates')) return;
      const sel = xml.element(data, 'nowSelectionUpdated');
      if (sel) {
        const p = xml.element(sel.inner, 'preset');
        if (p && p.attrs.id) this.emit('presetButton', Number(p.attrs.id));
      }
      this.emit('update', data);
    });
    const onEnd = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.wsConnected) this.emit('ws', false);
      this.wsConnected = false;
      this.scheduleReconnect();
    };
    ws.addEventListener('close', onEnd);
    ws.addEventListener('error', () => { try { ws.close(); } catch {} });
  }

  scheduleReconnect() {
    if (this.closed) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, 30000);
  }

  close() {
    this.closed = true;
    clearTimeout(this.retryTimer);
    if (this.ws) { const w = this.ws; this.ws = null; try { w.close(); } catch {} }
  }
}

function parseNowPlaying(x) {
  const np = xml.element(x, 'nowPlaying');
  const ci = xml.element(x, 'ContentItem');
  const art = xml.element(x, 'art');
  return {
    source: np ? np.attrs.source : '',
    sourceAccount: np ? np.attrs.sourceAccount || '' : '',
    itemName: ci ? xml.text(ci.inner, 'itemName') : '',
    contentItem: ci ? ci.raw : null,
    presetable: ci ? ci.attrs.isPresetable === 'true' : false,
    track: xml.text(x, 'track'),
    artist: xml.text(x, 'artist'),
    album: xml.text(x, 'album'),
    stationName: xml.text(x, 'stationName'),
    description: xml.text(x, 'description'),
    art: art && art.attrs.artImageStatus === 'IMAGE_PRESENT' ? xml.unescape(art.inner.trim()) : '',
    playStatus: xml.text(x, 'playStatus'),
    shuffle: (xml.element(x, 'shuffleSetting') || {}).inner || '',
    repeat: (xml.element(x, 'repeatSetting') || {}).inner || '',
    canSkip: !!xml.element(x, 'skipEnabled'),
    canSkipBack: !!xml.element(x, 'skipPreviousEnabled'),
  };
}

module.exports = { Speaker, parseNowPlaying, HTTP_PORT };
