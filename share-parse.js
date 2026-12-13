// Parses what Google Maps shares on iPhone (name, address lines, a maps link)
// into { name, address, link, lat, lng, placeId, query }. Pure: no DOM, testable in node.

const URL_RE = /https?:\/\/[^\s<>"']+/gi;
const PREFIX_RE = /^(check out|take a look at|here'?s|look at|תסתכל(?:י)? על|תראה|תראי)\s+/i;
const SUFFIX_RE = /\s+(on|in|at)\s+google\s*maps\s*:?\s*$|\s*(ב|על)?גוגל\s*מפות\s*:?\s*$|\s*ב-?google maps\s*:?\s*$/i;

function num(s){ const n = parseFloat(s); return isFinite(n) ? n : null; }
function validLatLng(lat, lng){ return lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0); }
function decodePart(s){ try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s.replace(/\+/g, ' '); } }

// Google sometimes answers with a bot check (/sorry/) or consent page; the real Maps URL is in ?continue=.
export function unwrapGoogleUrl(raw){
  for (let i = 0; i < 3; i++) {
    let u; try { u = new URL(raw); } catch { return raw; }
    const c = u.searchParams.get('continue');
    if (c && (/^\/sorry\//.test(u.pathname) || /^consent\./i.test(u.hostname))) { raw = c; continue; }
    break;
  }
  return raw;
}
const PID_RE = /^(ChIJ|Ej|Gh|Ei|Eh)[A-Za-z0-9_-]{10,}$/;
// A long code with no spaces (place ID or Google token) is never a name.
export function isOpaque(s){ return /^[A-Za-z0-9_-]{20,}$/.test(String(s || '').trim()); }
export function isPlaceId(s){ return PID_RE.test(String(s || '').trim()); }

// Reads what a Google Maps URL itself tells us.
export function parseMapsUrl(raw){
  const out = { name: '', address: '', lat: null, lng: null, placeId: '', query: '' };
  raw = unwrapGoogleUrl(raw);
  let u; try { u = new URL(raw); } catch { return out; }
  const p = u.searchParams;
  out.placeId = p.get('query_place_id') || p.get('place_id') || '';
  const m3 = raw.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  const mAt = raw.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  const ll = (p.get('ll') || p.get('center') || '').match(/^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/);
  for (const m of [m3, mAt, ll]) if (m && validLatLng(num(m[1]), num(m[2]))) { out.lat = num(m[1]); out.lng = num(m[2]); break; }
  const mPlace = u.pathname.match(/\/maps\/place\/([^/]+)/);
  if (mPlace) out.name = decodePart(mPlace[1]).trim();
  const q = p.get('q') || p.get('query') || p.get('daddr') || '';
  if (q) {
    const mq = q.match(/^\s*(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (mq) { if (out.lat == null && validLatLng(num(mq[1]), num(mq[2]))) { out.lat = num(mq[1]); out.lng = num(mq[2]); } }
    else out.query = q.trim();
  }
  // ?q=place_id:XXXX
  const mq2 = out.query.match(/^place_id:(\S+)$/i);
  if (mq2) { if (!out.placeId) out.placeId = mq2[1]; out.query = ''; }
  for (const seg of u.pathname.split('/')) { const d = decodePart(seg); if (!out.placeId && isPlaceId(d)) out.placeId = d; }
  if (out.name && (isOpaque(out.name) || isPlaceId(out.name))) { if (!out.placeId && isPlaceId(out.name)) out.placeId = out.name; out.name = ''; }
  if (out.query && isOpaque(out.query)) { if (!out.placeId && isPlaceId(out.query)) out.placeId = out.query; out.query = ''; }
  if (out.name && /^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(out.name)) out.name = '';
  // "?q=Name, street 9, city": first part is the name, rest the address.
  if (!out.name && out.query) { const parts = out.query.split(/\s*,\s*/); out.name = parts[0]; out.address = parts.slice(1).join(', '); }
  return out;
}

export function parseShare(text){
  const res = { name: '', address: '', link: '', lat: null, lng: null, placeId: '', query: '' };
  if (!text) return null;
  let t = String(text).replace(/\r/g, '').replace(/[‎‏‪-‮]/g, '').trim();
  if (!t) return null;
  // If the whole thing still looks URL-encoded (no spaces, has %xx), decode once.
  if (!/\s/.test(t) && /%[0-9a-f]{2}/i.test(t) && !/^https?:\/\//i.test(t)) { try { t = decodeURIComponent(t); } catch {} }
  // The iPhone Shortcut may send the short link without "https://".
  t = t.replace(/(^|[\s(])((?:maps\.app\.goo\.gl|goo\.gl\/maps)\/)/gi, '$1https://$2');
  const urls = (t.match(URL_RE) || []).map(s => s.replace(/[),.;!?]+$/, ''));
  const mapsUrl = urls.find(s => /google\.[a-z.]+\/maps|maps\.google\.|maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs/i.test(s)) || urls[0] || '';
  res.link = /^https:\/\//i.test(mapsUrl) ? mapsUrl : '';
  const fromUrl = mapsUrl ? parseMapsUrl(mapsUrl) : {};
  Object.assign(res, { lat: fromUrl.lat ?? null, lng: fromUrl.lng ?? null, placeId: fromUrl.placeId || '' });

  let lines = t.replace(URL_RE, '\n').split('\n').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  lines = lines.map(s => s.replace(PREFIX_RE, '').replace(SUFFIX_RE, '').replace(/[:\-–—]\s*$/, '').trim()).filter(Boolean);
  // Drop lines that are only a Plus Code or only coordinates.
  lines = lines.filter(s => !/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(s));

  if (lines.length >= 2) { res.name = lines[0]; res.address = lines.slice(1).join(', '); }
  else if (lines.length === 1) {
    const one = lines[0];
    // "Name, street 5, city" on one line: first part is the name.
    const parts = one.split(/\s*,\s*/);
    if (parts.length >= 3) { res.name = parts[0]; res.address = parts.slice(1).join(', '); }
    else res.name = one;
  }
  if (/^(dropped pin|pinned location|my location|סיכה|נעץ|מיקום שסומן|מיקום מסומן|המיקום שלי)/i.test(res.name)) { res.name = ''; res.address = res.address || ''; }
  if (!res.name) res.name = fromUrl.name || fromUrl.query || '';
  if (!res.name && !res.link && res.lat == null) return null;
  res.query = [res.name, res.address].filter(Boolean).join(', ') || fromUrl.query || '';
  return res;
}

// Rough check whether a text names a city/region, so the search can be left unbiased.
export function hasCity(s){
  return /תל[ -]?אביב|ירושלים|חיפה|יפו|רמת[ -]?גן|גבעתיים|הרצליה|רעננה|הוד[ -]?השרון|כפר[ -]?סבא|נתניה|באר[ -]?שבע|אילת|israel|ישראל|tel[ -]?aviv|jerusalem|haifa|jaffa|eilat|netanya|herzliya|,\s*[A-Z][a-z]+(\s[A-Z][a-z]+)*$|\b(USA|UK|France|Italy|Spain|Germany|Greece|Japan|Thailand|Portugal|Netherlands|NY|CA)\b/i.test(s || '');
}

export function normName(s){ return String(s || '').toLowerCase().replace(/["'׳״`’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }
