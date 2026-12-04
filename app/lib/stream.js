'use strict';
// Relays radio streams to the speaker as plain HTTP. This lets the speaker play HTTPS
// stations, playlist links (.pls/.m3u), and HLS (.m3u8, needs ffmpeg), and lets the app
// read the "now playing" song title that many stations send (ICY metadata).
const http = require('http');
const https = require('https');
const { spawn, spawnSync } = require('child_process');
const { Transform } = require('stream');
const EventEmitter = require('events');

const events = new EventEmitter(); // 'title' (url, title)
const UA = 'MySoundTouch/1.0';

let ffmpegPath = null;
(function findFfmpeg() {
  const path = require('path');
  const local = path.join(__dirname, '..', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  const candidates = [process.env.FFMPEG_PATH, local, 'ffmpeg'].filter(Boolean);
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ['-version'], { stdio: 'ignore', timeout: 5000 });
      if (r.status === 0) { ffmpegPath = c; return; }
    } catch {}
  }
})();

function encode(url) { return Buffer.from(url, 'utf8').toString('base64url'); }
function decode(token) {
  const url = Buffer.from(String(token).replace(/\.\w+$/, ''), 'base64url').toString('utf8');
  if (!/^https?:\/\//i.test(url)) throw new Error('bad url');
  return url;
}

const isHls = (u) => /\.m3u8(\?|$)/i.test(u);
const isPlaylist = (u) => /\.(pls|m3u|asx)(\?|$)/i.test(u);

// GET with redirects; resolves the response (not yet read).
function get(url, headers = {}, redirects = 5, signal) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http;
    const req = mod.get(url, { headers: { 'User-Agent': UA, ...headers }, signal, insecureHTTPParser: true }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).toString(), headers, redirects - 1, signal));
      }
      res.finalUrl = url;
      resolve(res);
    });
    req.setTimeout(10000, () => req.destroy(new Error('Station did not respond')));
    req.on('error', reject);
  });
}

function readSmall(res, max = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (d) => { buf += d; if (buf.length > max) { res.destroy(); resolve(buf); } });
    res.on('end', () => resolve(buf));
    res.on('error', reject);
  });
}

function firstUrlInPlaylist(text) {
  const m = /^\s*File\d*\s*=\s*(https?:\/\/\S+)/im.exec(text) || /(https?:\/\/[^\s"'<>]+)/i.exec(text);
  return m ? m[1].trim() : null;
}

// Follows playlist files to the real audio URL. Returns the URL to actually stream.
async function resolveStreamUrl(url, depth = 0) {
  if (depth > 3 || isHls(url)) return url;
  if (!isPlaylist(url)) {
    // Peek at the content type in case it's a playlist without a telling file name.
    try {
      const ac = new AbortController();
      const res = await get(url, {}, 5, ac.signal);
      const ct = String(res.headers['content-type'] || '').toLowerCase();
      if (/mpegurl|scpls|x-ms-asf|text\/|video\/x-ms/.test(ct) && !/apple\.mpegurl|vnd\.apple/.test(ct)) {
        const body = await readSmall(res);
        const next = firstUrlInPlaylist(body);
        return next ? resolveStreamUrl(next, depth + 1) : url;
      }
      if (/apple\.mpegurl|vnd\.apple/.test(ct)) { ac.abort(); return url + (url.includes('#') ? '' : '#hls'); }
      ac.abort();
    } catch {}
    return url;
  }
  const res = await get(url);
  const next = firstUrlInPlaylist(await readSmall(res));
  return next ? resolveStreamUrl(next, depth + 1) : url;
}

class IcyStripper extends Transform {
  constructor(metaint, onTitle) {
    super();
    this.metaint = metaint;
    this.left = metaint;     // audio bytes until next metadata block
    this.metaLen = -1;       // -1: expecting length byte next (when left === 0)
    this.meta = [];
    this.metaGot = 0;
    this.onTitle = onTitle;
  }
  _transform(chunk, _enc, cb) {
    let i = 0;
    while (i < chunk.length) {
      if (this.left > 0) {
        const n = Math.min(this.left, chunk.length - i);
        this.push(chunk.subarray(i, i + n));
        this.left -= n; i += n;
      } else if (this.metaLen < 0) {
        this.metaLen = chunk[i] * 16; i += 1;
        this.meta = []; this.metaGot = 0;
        if (this.metaLen === 0) { this.metaLen = -1; this.left = this.metaint; }
      } else {
        const n = Math.min(this.metaLen - this.metaGot, chunk.length - i);
        this.meta.push(chunk.subarray(i, i + n));
        this.metaGot += n; i += n;
        if (this.metaGot >= this.metaLen) {
          const s = Buffer.concat(this.meta).toString('utf8').replace(/\0+$/, '');
          const m = /StreamTitle='([\s\S]*?)';/.exec(s);
          if (m && this.onTitle) this.onTitle(m[1].trim());
          this.metaLen = -1; this.left = this.metaint;
        }
      }
    }
    cb();
  }
}

function sendHeaders(res, type, name) {
  res.writeHead(200, {
    'Content-Type': type || 'audio/mpeg',
    'Cache-Control': 'no-cache, no-store',
    'Connection': 'close',
    'Accept-Ranges': 'none',
    ...(name ? { 'icy-name': encodeURIComponent(name).slice(0, 200) } : {}),
  });
}

// HTTP handler for /stream/<token>
async function handle(req, res, token) {
  let url;
  try { url = decode(token); } catch { res.writeHead(400); return res.end('Bad stream link'); }
  const origUrl = url;
  const hls = /#hls$/.test(url) || isHls(url);
  url = url.replace(/#hls$/, '');

  if (hls) {
    if (!ffmpegPath) { res.writeHead(415); return res.end('This station uses HLS, which needs ffmpeg installed on the server.'); }
    sendHeaders(res, 'audio/mpeg');
    if (req.method === 'HEAD') return res.end();
    const ff = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-user_agent', UA, '-i', url,
      '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-f', 'mp3', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
    ff.stdout.pipe(res);
    const stop = () => { try { ff.kill('SIGKILL'); } catch {} };
    res.on('close', stop);
    ff.on('exit', () => res.end());
    return;
  }

  const ac = new AbortController();
  res.on('close', () => ac.abort());
  let up;
  try {
    up = await get(url, { 'Icy-MetaData': '1' }, 5, ac.signal);
  } catch (e) {
    if (!res.headersSent) { res.writeHead(502); res.end('Station unreachable'); }
    return;
  }
  if (up.statusCode !== 200) {
    up.resume();
    res.writeHead(502); return res.end(`Station answered ${up.statusCode}`);
  }
  let type = String(up.headers['content-type'] || 'audio/mpeg').split(';')[0].trim();
  if (!/^audio\/|application\/ogg/.test(type)) type = 'audio/mpeg';
  sendHeaders(res, type);
  if (req.method === 'HEAD') { ac.abort(); return res.end(); }
  const metaint = Number(up.headers['icy-metaint']) || 0;
  const body = metaint > 0 ? up.pipe(new IcyStripper(metaint, (t) => events.emit('title', origUrl, t))) : up;
  body.pipe(res);
  up.on('error', () => res.destroy());
  body.on('error', () => res.destroy());
}

module.exports = { handle, encode, decode, resolveStreamUrl, events, hasFfmpeg: () => !!ffmpegPath, isHls };
