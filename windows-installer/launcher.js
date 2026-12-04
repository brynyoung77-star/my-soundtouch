'use strict';
// Windows background launcher for My SoundTouch (used by the installer).
// Keeps the server running: logs to %ProgramData%\MySoundTouch\log.txt and restarts it if it stops.
const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');

const DATA_DIR = process.env.DATA_DIR || path.join(process.env.ProgramData || 'C:\\ProgramData', 'MySoundTouch');
fs.mkdirSync(DATA_DIR, { recursive: true });
const LOG = path.join(DATA_DIR, 'log.txt');

let fd;
function openLog() {
  try { if (fs.statSync(LOG).size > 2e6) fs.renameSync(LOG, LOG + '.old'); } catch {}
  fd = fs.openSync(LOG, 'a');
}
function log(chunk) {
  try {
    fs.writeSync(fd, chunk);
    if (fs.fstatSync(fd).size > 2e6) { fs.closeSync(fd); openLog(); }
  } catch {}
}
const stamp = () => new Date().toLocaleString('en-GB');
openLog();

const env = { ...process.env, DATA_DIR };
const ff = path.join(DATA_DIR, 'ffmpeg.exe');
if (!env.FFMPEG_PATH && fs.existsSync(ff)) env.FFMPEG_PATH = ff;

let quick = 0;
function start() {
  const began = Date.now();
  log(`\r\n--- ${stamp()}: starting ---\r\n`);
  const child = fork(path.join(__dirname, 'server.js'), [], { env, cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  child.stdout.on('data', log);
  child.stderr.on('data', log);
  child.on('exit', (code, signal) => {
    quick = Date.now() - began < 60000 ? quick + 1 : 0;
    const wait = Math.min(5000 * 2 ** Math.min(quick, 5), 120000);
    log(`--- ${stamp()}: stopped (${signal || 'code ' + code}), restarting in ${wait / 1000}s ---\r\n`);
    setTimeout(start, wait);
  });
}
start();
