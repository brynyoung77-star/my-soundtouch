'use strict';
// Tiny helpers for the simple XML the SoundTouch speaker speaks. No dependencies.

const ENT = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'" };

function unescape(s) {
  if (s == null) return s;
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(lt|gt|amp|quot|apos);/g, (m) => ENT[m]);
}

function escape(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Returns the first <tag ...>inner</tag> (or self-closing) as { attrs, inner, raw } or null.
function element(xml, tag) {
  if (!xml) return null;
  const re = new RegExp(`<${tag}(\\s[^>]*?)?(/>|>([\\s\\S]*?)</${tag}>)`);
  const m = re.exec(xml);
  if (!m) return null;
  return { attrs: attrs(m[1] || ''), inner: m[3] == null ? '' : m[3], raw: m[0] };
}

function elements(xml, tag) {
  const out = [];
  if (!xml) return out;
  const re = new RegExp(`<${tag}(\\s[^>]*?)?(/>|>([\\s\\S]*?)</${tag}>)`, 'g');
  let m;
  while ((m = re.exec(xml))) out.push({ attrs: attrs(m[1] || ''), inner: m[3] == null ? '' : m[3], raw: m[0] });
  return out;
}

function text(xml, tag) {
  const el = element(xml, tag);
  return el ? unescape(el.inner.trim()) : '';
}

function attrs(s) {
  const out = {};
  const re = /([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(s))) out[m[1]] = unescape(m[3] != null ? m[3] : m[4]);
  return out;
}

module.exports = { element, elements, text, attrs, escape, unescape };
