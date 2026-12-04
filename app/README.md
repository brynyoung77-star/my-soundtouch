# My SoundTouch: the app

This folder is the program itself. For installing and using it, see the [main README](../README.md).

## Running it

```
node server.js
```

Node 22+ only, no dependencies to install. Options (environment variables): `PORT` (default 8095), `SPEAKER_IP` (skip auto-discovery), `DATA_DIR` (where `config.json` and `log.txt` go; default `./data`).

## Layout

- `server.js`: HTTP server, API for the phone app, preset handling.
- `lib/soundtouch.js`: the speaker's local API (HTTP on port 8090, WebSocket on 8080 with the `gabbo` protocol).
- `lib/upnp.js`: SSDP discovery and UPnP AVTransport (port 8091), used for radio and music playback.
- `lib/discovery.js`: finding speakers on the network.
- `lib/stream.js`: relays streams to the speaker (ICY metadata, playlists, HLS via ffmpeg).
- `lib/radio.js`: Radio Browser directory search.
- `lib/music.js`: local music library (folders, tags, cover art).
- `lib/store.js`: settings and presets in `config.json`.
- `public/`: the phone app (plain HTML/CSS/JS, installable as a home-screen shortcut).
- `scripts/`, `*.bat`, `Dockerfile`: ways to run it as a background service without the Windows installer.

## Testing without a speaker

`node test/fake-speaker.js` starts a pretend speaker on 127.0.0.1. Run it, then `SPEAKER_IP=127.0.0.1 node server.js`.
