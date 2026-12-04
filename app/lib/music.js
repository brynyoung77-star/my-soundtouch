'use strict';
// Your own music: browses folders on this computer and serves the files to the speaker.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const AUDIO = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.wma': 'audio/x-ms-wma' };
const IMAGES = /^(folder|cover|front|album|albumart.*)\.(jpe?g|png)$/i;

function isAudio(name) { return Object.prototype.hasOwnProperty.call(AUDIO, path.extname(name).toLowerCase()); }
function mimeOf(name) { return AUDIO[path.extname(name).toLowerCase()] || 'application/octet-stream'; }

// Turns (rootPath, relative) into an absolute path, refusing anything outside the root.
function resolveIn(root, rel) {
  const base = path.resolve(root);
  const full = path.resolve(base, rel || '.');
  if (full !== base && !full.startsWith(base.endsWith(path.sep) ? base : base + path.sep)) throw Object.assign(new Error('Not allowed'), { status: 403 });
  return full;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// ---------------------------------------------------------------- ID3v2 tags (MP3)
const tagCache = new Map(); // file -> { mtime, tags }

function syncsafe(b, o) { return (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3]; }

function decodeText(buf) {
  if (!buf.length) return '';
  const enc = buf[0];
  let b = buf.subarray(1);
  let s;
  if (enc === 1 || enc === 2) {
    let le = enc === 1;
    if (b[0] === 0xff && b[1] === 0xfe) { le = true; b = b.subarray(2); } else if (b[0] === 0xfe && b[1] === 0xff) { le = false; b = b.subarray(2); }
    if (!le) { const c = Buffer.from(b); c.swap16 && c.length % 2 === 0 && c.swap16(); b = c; }
    s = b.subarray(0, b.length - (b.length % 2)).toString('utf16le');
  } else if (enc === 3) s = b.toString('utf8');
  else s = b.toString('latin1');
  return s.replace(/\0[\s\S]*$/, '').trim();
}

async function readTags(file, wantPicture = false) {
  let st;
  try { st = await fsp.stat(file); } catch { return {}; }
  const cached = tagCache.get(file);
  if (cached && cached.mtime === st.mtimeMs && (!wantPicture || cached.pictureChecked)) return cached.tags;
  const tags = {};
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const head = Buffer.alloc(10);
    await fh.read(head, 0, 10, 0);
    if (head.toString('latin1', 0, 3) === 'ID3') {
      const ver = head[3];
      const size = syncsafe(head, 6);
      const limit = wantPicture ? Math.min(size, 8 * 1024 * 1024) : Math.min(size, 256 * 1024);
      const body = Buffer.alloc(limit);
      await fh.read(body, 0, limit, 10);
      let o = 0;
      if (head[5] & 0x40) o += ver === 4 ? syncsafe(body, 0) : body.readUInt32BE(0) + 4; // extended header
      while (o + 10 <= body.length) {
        const id = body.toString('latin1', o, o + 4);
        if (!/^[A-Z0-9]{4}$/.test(id)) break;
        const fsz = ver === 4 ? syncsafe(body, o + 4) : body.readUInt32BE(o + 4);
        const data = body.subarray(o + 10, o + 10 + fsz);
        if (fsz <= 0) break;
        if (id === 'TIT2') tags.title = decodeText(data);
        else if (id === 'TPE1') tags.artist = decodeText(data);
        else if (id === 'TALB') tags.album = decodeText(data);
        else if (id === 'TRCK') tags.track = parseInt(decodeText(data), 10) || 0;
        else if (id === 'TPOS') tags.disc = parseInt(decodeText(data), 10) || 0;
        else if (id === 'APIC') {
          tags.hasPicture = true;
          if (wantPicture && data.length === fsz) {
            const enc = data[0];
            let i = 1;
            const mimeEnd = data.indexOf(0, i);
            const mime = data.toString('latin1', i, mimeEnd) || 'image/jpeg';
            i = mimeEnd + 2; // skip picture type
            if (enc === 1 || enc === 2) { while (i + 1 < data.length && !(data[i] === 0 && data[i + 1] === 0)) i += 2; i += 2; }
            else { while (i < data.length && data[i] !== 0) i++; i += 1; }
            tags.picture = { mime: /^image\//.test(mime) ? mime : 'image/jpeg', data: data.subarray(i) };
          }
        }
        o += 10 + fsz;
      }
    }
  } catch {} finally { if (fh) await fh.close().catch(() => {}); }
  const stored = { ...tags };
  delete stored.picture;
  tagCache.set(file, { mtime: st.mtimeMs, tags: stored, pictureChecked: wantPicture });
  if (tagCache.size > 20000) tagCache.delete(tagCache.keys().next().value);
  return tags;
}

// ---------------------------------------------------------------- browsing
async function listDir(dir) {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const folders = [];
  const files = [];
  let cover = null;
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name.startsWith('$')) continue;
    let isDir = e.isDirectory();
    let isFile = e.isFile();
    if (e.isSymbolicLink()) {
      try { const s = await fsp.stat(path.join(dir, e.name)); isDir = s.isDirectory(); isFile = s.isFile(); } catch { continue; }
    }
    if (isDir) folders.push(e.name);
    else if (isFile && isAudio(e.name)) files.push(e.name);
    else if (isFile && !cover && IMAGES.test(e.name)) cover = e.name;
  }
  folders.sort(collator.compare);
  return { folders, files, cover };
}

function sortTracks(tracks) {
  return tracks.sort((a, b) => (a.disc || 0) - (b.disc || 0) || (a.track || 0) - (b.track || 0) || collator.compare(a.file, b.file));
}

async function tracksIn(root, rel) {
  const dir = resolveIn(root, rel);
  const { files, cover } = await listDir(dir);
  const out = [];
  for (const f of files) {
    const t = await readTags(path.join(dir, f));
    out.push({
      file: f,
      path: rel ? `${rel}/${f}` : f,
      title: t.title || path.basename(f, path.extname(f)).replace(/^\d+[\s.\-_]+/, ''),
      artist: t.artist || '',
      album: t.album || '',
      track: t.track || 0,
      disc: t.disc || 0,
      cover: cover ? (rel ? `${rel}/${cover}` : cover) : null,
      embedded: !!t.hasPicture,
    });
  }
  return sortTracks(out);
}

async function browse(root, rel) {
  rel = normRel(rel);
  const dir = resolveIn(root, rel);
  const { folders, cover } = await listDir(dir);
  const tracks = await tracksIn(root, rel);
  return {
    path: rel,
    folders: folders.map((name) => ({ name, path: rel ? `${rel}/${name}` : name })),
    tracks,
    cover: cover ? (rel ? `${rel}/${cover}` : cover) : null,
  };
}

// All tracks in a folder and its subfolders (for "play all" / shuffle), up to `max`.
async function collect(root, rel, max = 3000) {
  rel = normRel(rel);
  const out = [];
  async function walk(r, depth) {
    if (out.length >= max || depth > 8) return;
    let list;
    try { list = await listDir(resolveIn(root, r)); } catch { return; }
    if (list.files.length) out.push(...(await tracksIn(root, r)));
    for (const f of list.folders) await walk(r ? `${r}/${f}` : f, depth + 1);
  }
  await walk(rel, 0);
  return out.slice(0, max);
}

async function search(root, q, max = 200) {
  const needle = q.toLowerCase();
  const out = [];
  async function walk(r, depth) {
    if (out.length >= max || depth > 8) return;
    let list;
    try { list = await listDir(resolveIn(root, r)); } catch { return; }
    for (const f of list.folders) {
      const p = r ? `${r}/${f}` : f;
      if (f.toLowerCase().includes(needle)) out.push({ type: 'folder', name: f, path: p });
      await walk(p, depth + 1);
      if (out.length >= max) return;
    }
    for (const f of list.files) if (f.toLowerCase().includes(needle)) out.push({ type: 'file', name: f, path: r ? `${r}/${f}` : f });
  }
  await walk('', 0);
  return out;
}

function normRel(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

// ---------------------------------------------------------------- serving files (with Range support)
async function serveFile(req, res, root, rel) {
  let full;
  try { full = resolveIn(root, normRel(rel)); } catch { res.writeHead(403); return res.end(); }
  let st;
  try { st = await fsp.stat(full); } catch { res.writeHead(404); return res.end('Not found'); }
  if (!st.isFile()) { res.writeHead(404); return res.end(); }
  const type = isAudio(full) ? mimeOf(full) : /\.png$/i.test(full) ? 'image/png' : /\.jpe?g$/i.test(full) ? 'image/jpeg' : null;
  if (!type) { res.writeHead(403); return res.end(); }
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache',
    'transferMode.dlna.org': 'Streaming', 'contentFeatures.dlna.org': 'DLNA.ORG_OP=01;DLNA.ORG_FLAGS=01700000000000000000000000000000' };
  let start = 0, end = st.size - 1, status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    if (m[1] === '' && m[2] !== '') { start = Math.max(0, st.size - Number(m[2])); }
    else { start = Number(m[1] || 0); if (m[2] !== '') end = Math.min(end, Number(m[2])); }
    if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') return res.end();
  const s = fs.createReadStream(full, { start, end });
  s.pipe(res);
  res.on('close', () => s.destroy());
}

async function serveArt(req, res, root, rel) {
  rel = normRel(rel);
  let full;
  try { full = resolveIn(root, rel); } catch { res.writeHead(403); return res.end(); }
  if (/\.(jpe?g|png)$/i.test(full)) return serveFile(req, res, root, rel);
  const t = await readTags(full, true);
  if (t.picture && t.picture.data.length) {
    res.writeHead(200, { 'Content-Type': t.picture.mime, 'Cache-Control': 'max-age=86400' });
    return res.end(t.picture.data);
  }
  res.writeHead(404); res.end();
}

async function checkFolder(p) {
  const full = path.resolve(String(p || '').trim());
  const st = await fsp.stat(full).catch(() => null);
  if (!st || !st.isDirectory()) return null;
  await fsp.readdir(full); // throws if not readable
  return full;
}

// ---------------------------------------------------------------- track length (seconds), no dependencies
const durCache = new Map();

async function readAt(fh, pos, len) {
  const b = Buffer.alloc(len);
  const { bytesRead } = await fh.read(b, 0, len, pos);
  return b.subarray(0, bytesRead);
}

const MP3_BITRATES = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

async function mp3Duration(fh, size) {
  let start = 0;
  const id3 = await readAt(fh, 0, 10);
  if (id3.toString('latin1', 0, 3) === 'ID3') start = 10 + syncsafe(id3, 6) + (id3[5] & 0x10 ? 10 : 0);
  const buf = await readAt(fh, start, 64 * 1024);
  for (let i = 0; i + 4 < buf.length; i++) {
    if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) continue;
    const verBits = (buf[i + 1] >> 3) & 3; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
    const layerBits = (buf[i + 1] >> 1) & 3; // 1=L3, 2=L2, 3=L1
    const brIdx = buf[i + 2] >> 4;
    const srIdx = (buf[i + 2] >> 2) & 3;
    if (verBits === 1 || layerBits === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) continue;
    const layer = 4 - layerBits;
    const mpeg1 = verBits === 3;
    const table = mpeg1 ? `1-${layer}` : layer === 1 ? '2-1' : '2-2';
    const bitrate = MP3_BITRATES[table][brIdx] * 1000;
    const sr = MP3_RATES[verBits][srIdx];
    const spf = layer === 1 ? 384 : layer === 2 ? 1152 : mpeg1 ? 1152 : 576;
    const mono = (buf[i + 3] >> 6) === 3;
    // Xing/Info (VBR) header
    const xo = i + 4 + (mpeg1 ? (mono ? 17 : 32) : (mono ? 9 : 17));
    const tag = buf.toString('latin1', xo, xo + 4);
    if ((tag === 'Xing' || tag === 'Info') && buf[xo + 7] & 1) return (buf.readUInt32BE(xo + 8) * spf) / sr;
    const vb = i + 36;
    if (buf.toString('latin1', vb, vb + 4) === 'VBRI') return (buf.readUInt32BE(vb + 14) * spf) / sr;
    return ((size - start - i) * 8) / bitrate; // constant bitrate estimate
  }
  return 0;
}

async function flacDuration(fh) {
  const b = await readAt(fh, 0, 4 + 4 + 34);
  if (b.toString('latin1', 0, 4) !== 'fLaC') return 0;
  const si = b.subarray(8);
  const sr = (si[10] << 12) | (si[11] << 4) | (si[12] >> 4);
  const total = (si[13] & 0x0f) * 2 ** 32 + si.readUInt32BE(14);
  return sr ? total / sr : 0;
}

async function wavDuration(fh) {
  const b = await readAt(fh, 0, 4096);
  if (b.toString('latin1', 0, 4) !== 'RIFF') return 0;
  let o = 12, byteRate = 0;
  while (o + 8 <= b.length) {
    const id = b.toString('latin1', o, o + 4);
    const len = b.readUInt32LE(o + 4);
    if (id === 'fmt ') byteRate = b.readUInt32LE(o + 16);
    if (id === 'data') return byteRate ? len / byteRate : 0;
    o += 8 + len + (len & 1);
  }
  return 0;
}

async function mp4Duration(fh, size) {
  // Walk top-level boxes to 'moov', then find 'mvhd'.
  let o = 0;
  while (o + 8 <= size) {
    const h = await readAt(fh, o, 16);
    let len = h.readUInt32BE(0);
    const type = h.toString('latin1', 4, 8);
    if (len === 1) len = Number(h.readBigUInt64BE(8));
    if (len < 8) break;
    if (type === 'moov') {
      const moov = await readAt(fh, o, Math.min(len, 4 * 1024 * 1024));
      const i = moov.indexOf('mvhd', 8, 'latin1');
      if (i < 0) return 0;
      const v = moov[i + 4];
      if (v === 1) return Number(moov.readBigUInt64BE(i + 4 + 4 + 16 + 4)) / moov.readUInt32BE(i + 4 + 4 + 16);
      return moov.readUInt32BE(i + 4 + 4 + 8 + 4) / moov.readUInt32BE(i + 4 + 4 + 8);
    }
    o += len;
  }
  return 0;
}

// Length of an audio file in seconds (0 if unknown).
async function durationOf(file) {
  let st;
  try { st = await fsp.stat(file); } catch { return 0; }
  const c = durCache.get(file);
  if (c && c.mtime === st.mtimeMs) return c.d;
  let d = 0;
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const ext = path.extname(file).toLowerCase();
    if (ext === '.mp3') d = await mp3Duration(fh, st.size);
    else if (ext === '.flac') d = await flacDuration(fh);
    else if (ext === '.wav') d = await wavDuration(fh);
    else if (ext === '.m4a' || ext === '.aac' || ext === '.mp4') d = await mp4Duration(fh, st.size);
  } catch { d = 0; } finally { if (fh) await fh.close().catch(() => {}); }
  if (!Number.isFinite(d) || d < 0 || d > 6 * 3600) d = 0;
  durCache.set(file, { mtime: st.mtimeMs, d });
  return d;
}

async function trackDuration(root, rel) {
  try { return await durationOf(resolveIn(root, normRel(rel))); } catch { return 0; }
}

async function isFile(root, rel) {
  try { return (await fsp.stat(resolveIn(root, normRel(rel)))).isFile(); } catch { return false; }
}

module.exports = { trackDuration, durationOf, isFile, browse, collect, search, serveFile, serveArt, checkFolder, mimeOf, normRel, readTags };
