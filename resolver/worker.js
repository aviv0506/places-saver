// places-saver-resolver: turns a Google Maps short link (maps.app.goo.gl / goo.gl/maps)
// into the full Google Maps URL plus name and coordinates.
// Only Google Maps short links are accepted, so this is not an open proxy.
const ALLOWED_ORIGIN = 'https://aviv0506.github.io';
const SHORT_HOSTS = ['maps.app.goo.gl', 'goo.gl', 'g.co'];
const FOLLOW_HOSTS = /(^|\.)(goo\.gl|g\.co|google\.[a-z.]+|consent\.google\.[a-z.]+)$/i;

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': origin === ALLOWED_ORIGIN ? ALLOWED_ORIGIN : 'null',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Vary': 'Origin',
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=86400',
  };
}
const json = (obj, status, origin) => new Response(JSON.stringify(obj), { status, headers: cors(origin) });

function num(s) { const n = parseFloat(s); return Number.isFinite(n) ? n : null; }
function ok(lat, lng) { return lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0); }
function dec(s) { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s.replace(/\+/g, ' '); } }

export function parseFinal(raw) {
  const out = { finalUrl: raw, name: '', lat: null, lng: null, placeId: '', cid: '', ftid: '', query: '' };
  let u; try { u = new URL(raw); } catch { return out; }
  const p = u.searchParams;
  out.placeId = p.get('query_place_id') || p.get('place_id') || '';
  out.cid = p.get('cid') || '';
  out.ftid = p.get('ftid') || '';
  const mFtid = raw.match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i);
  if (!out.ftid && mFtid) out.ftid = mFtid[1];
  if (!out.cid && out.ftid) { try { out.cid = BigInt(out.ftid.split(':')[1]).toString(); } catch {} }
  const mPid = raw.match(/!19s(ChIJ[0-9A-Za-z_-]+)/);
  if (!out.placeId && mPid) out.placeId = mPid[1];
  const m3 = raw.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  const mAt = raw.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  const ll = (p.get('ll') || p.get('center') || '').match(/^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/);
  for (const m of [m3, ll, mAt]) if (m && ok(num(m[1]), num(m[2]))) { out.lat = num(m[1]); out.lng = num(m[2]); break; }
  const mPlace = u.pathname.match(/\/maps\/place\/([^/]+)/);
  if (mPlace) out.name = dec(mPlace[1]).trim();
  const q = p.get('q') || p.get('query') || p.get('daddr') || '';
  if (q) {
    const mq = q.match(/^\s*(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (mq) { if (out.lat == null && ok(num(mq[1]), num(mq[2]))) { out.lat = num(mq[1]); out.lng = num(mq[2]); } }
    else out.query = q.trim();
  }
  if (/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(out.name)) out.name = '';
  if (!out.name && out.query) {
    // "?q=Name, street, city" style: first part is usually the place name.
    out.name = out.query.split(/\s*,\s*/)[0];
  }
  return out;
}

async function resolve(start) {
  let url = start;
  for (let i = 0; i < 6; i++) {
    const u = new URL(url);
    if (!FOLLOW_HOSTS.test(u.hostname)) break;
    // EU consent page: the real target is in ?continue=
    if (/^consent\.google\./i.test(u.hostname) && u.searchParams.get('continue')) { url = u.searchParams.get('continue'); continue; }
    if (!SHORT_HOSTS.includes(u.hostname.toLowerCase()) && /\/maps/.test(u.pathname) && /[@!]|place|[?&](q|query|cid|ll)=/.test(url)) break;
    const r = await fetch(url, {
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', 'Accept-Language': 'he,en;q=0.8' },
    });
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc) { url = new URL(loc, url).toString(); continue; }
    if (r.status === 200) {
      // Some short links answer 200 with a meta refresh / JS redirect.
      const html = (await r.text()).slice(0, 200000);
      const m = html.match(/https:\/\/(?:www\.)?google\.[a-z.]+\/maps[^"'<>\s\\]+/i);
      if (m && m[0] !== url) { url = m[0].replace(/&amp;/g, '&').replace(/\\u00(26|3d)/gi, (_, h) => String.fromCharCode(parseInt(h, 16))); continue; }
    }
    break;
  }
  return url;
}

export default {
  async fetch(req) {
    const origin = req.headers.get('Origin') || '';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (req.method !== 'GET') return json({ error: 'method' }, 405, origin);
    const target = new URL(req.url).searchParams.get('u') || '';
    let t; try { t = new URL(target); } catch { return json({ error: 'bad url' }, 400, origin); }
    const host = t.hostname.toLowerCase();
    const allowed = t.protocol === 'https:' && (host === 'maps.app.goo.gl' || (host === 'goo.gl' && t.pathname.startsWith('/maps')) || (host === 'g.co' && t.pathname.startsWith('/kgs')));
    if (!allowed) return json({ error: 'only Google Maps short links' }, 400, origin);
    try {
      const finalUrl = await resolve(t.toString());
      const out = parseFinal(finalUrl);
      if (!out.name || out.lat == null) {
        // e.g. ?cid= links: read the page's own title and map preview for name and location.
        try {
          const r = await fetch(finalUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', 'Accept-Language': 'he,en;q=0.8' } });
          const html = (await r.text()).slice(0, 400000);
          const og = html.match(/<meta[^>]+(?:property|itemprop)="(?:og:title|name)"[^>]+content="([^"]+)"/i) || html.match(/<meta[^>]+content="([^"]+)"[^>]+(?:property|itemprop)="(?:og:title|name)"/i);
          if (!out.name && og) {
            const title = og[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
            const [nm, ...rest] = title.split(' · ');
            if (nm && !/^google maps$/i.test(nm)) { out.name = nm.trim(); if (rest.length) out.address = rest.join(' · ').trim(); }
          }
          if (out.lat == null) {
            const c = html.match(/center=(-?\d+\.\d+)%2C(-?\d+\.\d+)/) || html.match(/\[null,null,(-?\d+\.\d+),(-?\d+\.\d+)\]/);
            if (c && ok(num(c[1]), num(c[2]))) { out.lat = num(c[1]); out.lng = num(c[2]); }
          }
        } catch {}
      }
      return json(out, 200, origin);
    } catch (e) {
      return json({ error: 'resolve failed' }, 502, origin);
    }
  },
};
