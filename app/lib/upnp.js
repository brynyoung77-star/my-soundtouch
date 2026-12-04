'use strict';
// SSDP discovery and UPnP/DLNA AVTransport control. SoundTouch speakers include a
// DLNA renderer (port 8091) that plays any plain-HTTP audio URL without Bose's cloud.
const dgram = require('dgram');
const xml = require('./xml');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;

// Sends an M-SEARCH and collects responses for `timeoutMs`. Resolves [{ ip, location, st, server }].
function ssdpSearch(st = 'ssdp:all', timeoutMs = 3000) {
  return new Promise((resolve) => {
    const found = new Map();
    let sock;
    try { sock = dgram.createSocket({ type: 'udp4', reuseAddr: true }); } catch { return resolve([]); }
    const msg = Buffer.from(
      'M-SEARCH * HTTP/1.1\r\n' +
      `HOST: ${SSDP_ADDR}:${SSDP_PORT}\r\n` +
      'MAN: "ssdp:discover"\r\n' +
      'MX: 2\r\n' +
      `ST: ${st}\r\n\r\n`
    );
    sock.on('message', (buf, rinfo) => {
      const s = buf.toString();
      const h = {};
      for (const line of s.split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i > 0) h[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
      }
      if (!h.location) return;
      const key = h.location + '|' + (h.st || '');
      if (!found.has(key)) found.set(key, { ip: rinfo.address, location: h.location, st: h.st || '', server: h.server || '' });
    });
    sock.on('error', () => { try { sock.close(); } catch {} resolve([...found.values()]); });
    sock.bind(0, () => {
      try {
        sock.send(msg, SSDP_PORT, SSDP_ADDR);
        setTimeout(() => { try { sock.send(msg, SSDP_PORT, SSDP_ADDR); } catch {} }, 400);
      } catch {}
    });
    setTimeout(() => { try { sock.close(); } catch {} resolve([...found.values()]); }, timeoutMs);
  });
}

async function fetchText(url, ms = 4000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// Reads a UPnP device description and returns the AVTransport control URL, or null.
async function avTransportFromDescription(location) {
  const desc = await fetchText(location);
  const base = xml.text(desc, 'URLBase') || location;
  for (const svc of xml.elements(desc, 'service')) {
    const type = xml.text(svc.inner, 'serviceType');
    if (/:service:AVTransport:/i.test(type)) {
      const ctrl = xml.text(svc.inner, 'controlURL');
      return { controlURL: new URL(ctrl, base).toString(), serviceType: type };
    }
  }
  return null;
}

const cache = new Map(); // ip -> { controlURL, serviceType }

// Finds the AVTransport endpoint for the speaker at `ip`. `deviceId` is the MAC from /info.
async function findRenderer(ip, deviceId) {
  if (cache.has(ip)) return cache.get(ip);
  const candidates = [];
  if (deviceId) {
    // The SoundTouch renderer's usual description path.
    candidates.push(`http://${ip}:8091/XD/BO5EBO5E-F00D-F00D-FEED-${deviceId.toUpperCase()}.xml`);
  }
  for (const url of candidates) {
    try {
      const r = await avTransportFromDescription(url);
      if (r) { cache.set(ip, r); return r; }
    } catch {}
  }
  const hits = await ssdpSearch('urn:schemas-upnp-org:service:AVTransport:1', 3000);
  for (const h of hits) {
    let host;
    try { host = new URL(h.location).hostname; } catch { continue; }
    if (host !== ip && h.ip !== ip) continue;
    try {
      const r = await avTransportFromDescription(h.location);
      if (r) { cache.set(ip, r); return r; }
    } catch {}
  }
  throw new Error('Could not find the speaker\'s built-in DLNA player (port 8091).');
}

async function soap(r, action, args) {
  const body =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${r.serviceType}">` +
    Object.entries(args).map(([k, v]) => `<${k}>${xml.escape(v)}</${k}>`).join('') +
    `</u:${action}></s:Body></s:Envelope>`;
  const res = await fetch(r.controlURL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"${r.serviceType}#${action}"` },
    body,
    signal: AbortSignal.timeout(8000),
  });
  const txt = await res.text();
  if (!res.ok) {
    const desc = xml.text(txt, 'errorDescription') || xml.text(txt, 'faultstring') || `HTTP ${res.status}`;
    throw new Error(`Speaker could not ${action}: ${desc}`);
  }
  return txt;
}

function didl({ title, image, url, mime, kind, artist, album }) {
  return (
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">' +
    '<item id="0" parentID="-1" restricted="1">' +
    `<dc:title>${xml.escape(title || 'Radio')}</dc:title>` +
    (artist ? `<upnp:artist>${xml.escape(artist)}</upnp:artist><dc:creator>${xml.escape(artist)}</dc:creator>` : '') +
    (album ? `<upnp:album>${xml.escape(album)}</upnp:album>` : '') +
    `<upnp:class>${kind === 'music' ? 'object.item.audioItem.musicTrack' : 'object.item.audioItem.audioBroadcast'}</upnp:class>` +
    (image ? `<upnp:albumArtURI>${xml.escape(image)}</upnp:albumArtURI>` : '') +
    `<res protocolInfo="http-get:*:${mime || 'audio/mpeg'}:*">${xml.escape(url)}</res>` +
    '</item></DIDL-Lite>'
  );
}

async function playUrl(ip, deviceId, { url, title, image, mime, kind, artist, album }) {
  const r = await findRenderer(ip, deviceId);
  await soap(r, 'SetAVTransportURI', {
    InstanceID: 0,
    CurrentURI: url,
    CurrentURIMetaData: didl({ title, image, url, mime, kind, artist, album }),
  });
  await soap(r, 'Play', { InstanceID: 0, Speed: 1 });
}

const hms = (t) => {
  const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(t || '');
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
};

// What the speaker's DLNA player is doing: { state, position, duration } (seconds, null if unknown).
async function status(ip, deviceId) {
  const r = await findRenderer(ip, deviceId);
  const out = { state: null, position: null, duration: null };
  try { out.state = xml.text(await soap(r, 'GetTransportInfo', { InstanceID: 0 }), 'CurrentTransportState') || null; } catch {}
  try {
    const p = await soap(r, 'GetPositionInfo', { InstanceID: 0 });
    out.position = hms(xml.text(p, 'RelTime'));
    out.duration = hms(xml.text(p, 'TrackDuration'));
  } catch {}
  return out;
}

module.exports = { ssdpSearch, findRenderer, playUrl, didl, status };
