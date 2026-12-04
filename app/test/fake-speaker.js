'use strict';
// A pretend SoundTouch speaker for testing without the real thing.
// HTTP API on 8090, WebSocket on 8080, DLNA renderer on 8091, and a test radio station on 9000.
const http = require('http');
const crypto = require('crypto');

const ID = 'A0F6FD123456';
const st = { name: 'Living Room', volume: 25, muted: false, source: 'STANDBY', play: 'STOP_STATE', track: '', item: '', upnpUrl: '', streamBytes: 0 };
const log = [];
const sockets = new Set();

function npXml() {
  if (st.source === 'STANDBY') return `<nowPlaying deviceID="${ID}" source="STANDBY"><ContentItem source="STANDBY" isPresetable="false" /></nowPlaying>`;
  return `<nowPlaying deviceID="${ID}" source="${st.source}"><ContentItem source="${st.source}" location="${st.upnpUrl}" isPresetable="${st.source !== 'AUX'}"><itemName>${st.item}</itemName></ContentItem>` +
    `<track>${st.track}</track><artist></artist><album></album><stationName></stationName><art artImageStatus="SHOW_DEFAULT_IMAGE" /><playStatus>${st.play}</playStatus></nowPlaying>`;
}
function push(inner) {
  const msg = `<updates deviceID="${ID}">${inner}</updates>`;
  for (const s of sockets) wsSend(s, msg);
}

const api = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    log.push(`${req.method} ${req.url} ${body}`);
    const ok = () => res.end('<?xml version="1.0" encoding="UTF-8" ?><status>/ok</status>');
    const u = req.url;
    if (u === '/info') return res.end(`<info deviceID="${ID}"><name>${st.name}</name><type>SoundTouch 30</type><components><component><componentCategory>SCM</componentCategory><softwareVersion>27.0.6</softwareVersion></component></components><networkInfo type="SCM"><macAddress>${ID}</macAddress><ipAddress>127.0.0.1</ipAddress></networkInfo></info>`);
    if (u === '/now_playing') return res.end(npXml());
    if (u === '/volume' && req.method === 'GET') return res.end(`<volume deviceID="${ID}"><targetvolume>${st.volume}</targetvolume><actualvolume>${st.volume}</actualvolume><muteenabled>${st.muted}</muteenabled></volume>`);
    if (u === '/volume') { st.volume = Number(/>(\d+)</.exec(body)[1]); push('<volumeUpdated><volume><targetvolume>' + st.volume + '</targetvolume></volume></volumeUpdated>'); return ok(); }
    if (u === '/presets') return res.end('<presets><preset id="1"><ContentItem source="TUNEIN" location="/v1/playback/station/s24940" sourceAccount="" isPresetable="true"><itemName>Old TuneIn Station</itemName><containerArt>http://x/y.png</containerArt></ContentItem></preset></presets>');
    if (u === '/sources') return res.end('<sources><sourceItem source="AUX" sourceAccount="AUX" status="READY" isLocal="true">AUX IN</sourceItem><sourceItem source="BLUETOOTH" status="UNAVAILABLE" isLocal="true" /><sourceItem source="TUNEIN" status="READY" /></sources>');
    if (u === '/bass') return res.end('<bass><targetbass>0</targetbass><actualbass>-2</actualbass></bass>');
    if (u === '/bassCapabilities') return res.end('<bassCapabilities><bassAvailable>true</bassAvailable><bassMin>-9</bassMin><bassMax>0</bassMax><bassDefault>0</bassDefault></bassCapabilities>');
    if (u === '/name') { st.name = /<name>(.*)<\/name>/.exec(body)[1]; push('<infoUpdated/>'); return ok(); }
    if (u === '/select') { st.source = /source="([^"]+)"/.exec(body)[1]; st.item = (/<itemName>(.*?)</.exec(body) || [])[1] || ''; st.play = 'PLAY_STATE'; push('<nowPlayingUpdated>' + npXml() + '</nowPlayingUpdated>'); return ok(); }
    if (u === '/key') {
      const k = />(\w+)</.exec(body)[1];
      if (/release/.test(body)) {
        if (k === 'POWER') { st.source = st.source === 'STANDBY' ? 'AUX' : 'STANDBY'; st.play = 'PLAY_STATE'; }
        if (k === 'PLAY_PAUSE') st.play = st.play === 'PLAY_STATE' ? 'PAUSE_STATE' : 'PLAY_STATE';
        if (k === 'MUTE') { st.muted = !st.muted; push('<volumeUpdated/>'); }
        push('<nowPlayingUpdated>' + npXml() + '</nowPlayingUpdated>');
      }
      return ok();
    }
    if (u.startsWith('/test/press')) { push(`<nowSelectionUpdated><preset id="${new URL(u, 'http://x').searchParams.get('n')}"><ContentItem source="TUNEIN"/></preset></nowSelectionUpdated>`); return res.end('pressed'); }
    if (u === '/test/state') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ st, log })); }
    res.statusCode = 404; res.end('<errors><error>not found</error></errors>');
  });
});

// Minimal WebSocket server (text frames out only).
function wsSend(sock, text) {
  const data = Buffer.from(text);
  let head;
  if (data.length < 126) head = Buffer.from([0x81, data.length]);
  else { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(data.length, 2); }
  try { sock.write(Buffer.concat([head, data])); } catch {}
}
const wsServer = http.createServer();
wsServer.on('upgrade', (req, sock) => {
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: gabbo\r\n\r\n`);
  sockets.add(sock);
  log.push('WS connected protocol=' + req.headers['sec-websocket-protocol']);
  sock.on('close', () => sockets.delete(sock));
  sock.on('error', () => sockets.delete(sock));
  sock.on('data', () => {});
});

// DLNA renderer.
let streamReq = null;
const dlna = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.url === `/XD/BO5EBO5E-F00D-F00D-FEED-${ID}.xml`) {
      return res.end(`<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/AVTransport/Control</controlURL></service></serviceList></device></root>`);
    }
    if (req.url === '/AVTransport/Control') {
      const action = /#(\w+)"/.exec(req.headers.soapaction)[1];
      log.push('SOAP ' + action);
      if (action === 'SetAVTransportURI') {
        if (st.source === 'STANDBY') { res.statusCode = 500; return res.end('<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorCode>701</errorCode><errorDescription>Standby</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>'); }
        st.upnpUrl = /<CurrentURI>(.*?)<\/CurrentURI>/.exec(body)[1].replace(/&amp;/g, '&');
        const meta = /<CurrentURIMetaData>([\s\S]*?)<\/CurrentURIMetaData>/.exec(body)[1];
        st.track = (/dc:title&gt;(.*?)&lt;/.exec(meta) || [])[1] || '';
      }
      if (action === 'Play') {
        st.source = 'UPNP'; st.play = 'BUFFERING_STATE'; st.item = ''; st.streamBytes = 0;
        if (streamReq) streamReq.destroy();
        const myReq = streamReq = http.get(st.upnpUrl, (r) => {
          st.streamType = r.headers['content-type'];
          st.streamStatus = r.statusCode;
          r.on('end', () => setTimeout(() => { if (streamReq === myReq) { const mode = process.env.END_MODE || 'stop'; if (mode === 'silent') return; if (mode === 'invalid') { st.source = 'INVALID_SOURCE'; st.play = 'INVALID_PLAY_STATUS'; } else st.play = 'STOP_STATE'; log.push('track ended'); push('<nowPlayingUpdated>' + npXml() + '</nowPlayingUpdated>'); } }, 5000));
          r.on('data', (d) => { st.streamBytes += d.length; st.streamSample = (st.streamSample || '') ; if (st.play !== 'PLAY_STATE') { st.play = 'PLAY_STATE'; push('<nowPlayingUpdated>' + npXml() + '</nowPlayingUpdated>'); } st.lastChunk = d.toString('latin1').slice(0, 40); });
        });
        streamReq.on('error', (e) => log.push('stream error ' + e.message));
        push('<nowPlayingUpdated>' + npXml() + '</nowPlayingUpdated>');
      }
      if (action === 'GetTransportInfo') return res.end(`<s:Envelope><s:Body><u:GetTransportInfoResponse><CurrentTransportState>${process.env.END_MODE === 'silent' ? 'PLAYING' : st.play === 'PLAY_STATE' ? 'PLAYING' : st.play === 'PAUSE_STATE' ? 'PAUSED_PLAYBACK' : 'STOPPED'}</CurrentTransportState></u:GetTransportInfoResponse></s:Body></s:Envelope>`);
      if (action === 'GetPositionInfo') return res.end('<s:Envelope><s:Body><u:GetPositionInfoResponse><TrackDuration>NOT_IMPLEMENTED</TrackDuration><RelTime>NOT_IMPLEMENTED</RelTime></u:GetPositionInfoResponse></s:Body></s:Envelope>');
      return res.end('<s:Envelope><s:Body></s:Body></s:Envelope>');
    }
    res.statusCode = 404; res.end();
  });
});

// Test radio station: ICY stream with metadata every 1000 bytes, plus a .pls playlist pointing at it.
const radio = http.createServer((req, res) => {
  if (req.url === '/station.pls') { res.setHeader('Content-Type', 'audio/x-scpls'); return res.end('[playlist]\nNumberOfEntries=1\nFile1=http://127.0.0.1:9000/live\n'); }
  if (req.url === '/live') {
    const meta = req.headers['icy-metadata'] === '1';
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', ...(meta ? { 'icy-metaint': '1000' } : {}) });
    let n = 0;
    const tick = () => {
      res.write(Buffer.alloc(1000, 0x41));
      if (meta) {
        const m = Buffer.from(`StreamTitle='Test Artist - Song ${Math.floor(n / 3)}';`);
        const blocks = Math.ceil(m.length / 16);
        const buf = Buffer.alloc(1 + blocks * 16); buf[0] = blocks; m.copy(buf, 1);
        res.write(buf);
      }
      n++;
    };
    const t = setInterval(tick, 200);
    res.on('close', () => clearInterval(t));
    return;
  }
  res.statusCode = 404; res.end();
});

api.listen(8090); wsServer.listen(8080); dlna.listen(8091); radio.listen(9000);
console.log('fake speaker up');
