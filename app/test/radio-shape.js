// Checks the radio module's handling of Radio Browser data, with a canned reply.
const assert = require('assert');
const sample = [
  { stationuuid: 'a', name: ' BBC Radio 2 HLS ', url: 'http://x/r2.m3u8', url_resolved: 'http://x/r2.m3u8', favicon: 'http://f', countrycode: 'GB', tags: 'pop,music', codec: 'AAC', bitrate: 96, hls: 1, votes: 5 },
  { stationuuid: 'b', name: 'BBC Radio 2', url: 'http://y/r2', url_resolved: 'http://y/r2-resolved', favicon: '', countrycode: 'GB', tags: '', codec: 'MP3', bitrate: 128, hls: 0, votes: 9 },
  { stationuuid: 'c', name: 'No URL', url: '', url_resolved: '' },
];
global.fetch = async (url) => ({ ok: true, json: async () => (String(url).includes('/countries') ? [{ name: 'United Kingdom', iso_3166_1: 'GB', stationcount: 900 }, { name: 'Tiny', iso_3166_1: 'TT', stationcount: 2 }] : sample) });
const radio = require('../lib/radio');
(async () => {
  const r = await radio.search({ q: 'BBC Radio 2', country: 'GB' });
  assert.equal(r.length, 2);
  assert.equal(r[0].id, 'b'); assert.equal(r[0].url, 'http://y/r2-resolved');
  assert.equal(r[1].hls, true); assert.equal(r[1].name, 'BBC Radio 2 HLS');
  const c = await radio.countries();
  assert.deepEqual(c, [{ code: 'GB', name: 'United Kingdom' }]);
  console.log('radio ok');
})().catch((e) => { console.error(e); process.exit(1); });
