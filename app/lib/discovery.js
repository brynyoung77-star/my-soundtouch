'use strict';
// Finds SoundTouch speakers on the home network: SSDP first, then a quick scan of the local subnet.
const os = require('os');
const net = require('net');
const dgram = require('dgram');
const { Speaker, HTTP_PORT } = require('./soundtouch');
const { ssdpSearch } = require('./upnp');

async function probe(ip) {
  try {
    const info = await new Speaker(ip).info();
    if (info && info.id) return { id: info.id, ip, name: info.name, type: info.type };
  } catch {}
  return null;
}

function portOpen(ip, port, ms = 600) {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(ms, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

function localSubnets() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      if (/^169\.254\./.test(a.address)) continue;
      const parts = a.address.split('.');
      out.push({ prefix: parts.slice(0, 3).join('.'), self: a.address });
    }
  }
  const seen = new Set();
  return out.filter((s) => (seen.has(s.prefix) ? false : seen.add(s.prefix)));
}

async function scanSubnets() {
  const ips = [];
  for (const { prefix, self } of localSubnets()) {
    for (let i = 1; i < 255; i++) {
      const ip = `${prefix}.${i}`;
      if (ip !== self) ips.push(ip);
    }
  }
  const open = [];
  const BATCH = 96;
  for (let i = 0; i < ips.length; i += BATCH) {
    const batch = ips.slice(i, i + BATCH);
    const res = await Promise.all(batch.map((ip) => portOpen(ip, HTTP_PORT)));
    res.forEach((ok, j) => ok && open.push(batch[j]));
  }
  return open;
}

async function discover({ deep = true } = {}) {
  const found = new Map();
  const ssdp = await ssdpSearch('ssdp:all', 2500);
  const ips = [...new Set(ssdp.map((h) => { try { return new URL(h.location).hostname; } catch { return h.ip; } }))];
  for (const r of await Promise.all(ips.map(probe))) if (r) found.set(r.id, r);
  if (deep && found.size === 0) {
    const open = await scanSubnets();
    for (const r of await Promise.all(open.map(probe))) if (r) found.set(r.id, r);
  }
  return [...found.values()];
}

// The address of this computer that the speaker can reach (used for stream links).
function localAddressFor(remoteIp) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.on('error', () => { try { s.close(); } catch {} resolve(fallbackAddress()); });
    try {
      s.connect(9, remoteIp, () => {
        let addr;
        try { addr = s.address().address; } catch {}
        s.close();
        resolve(addr && addr !== '0.0.0.0' ? addr : fallbackAddress());
      });
    } catch { resolve(fallbackAddress()); }
  });
}

function fallbackAddress() {
  const s = localSubnets()[0];
  return s ? s.self : '127.0.0.1';
}

module.exports = { discover, probe, localAddressFor };
