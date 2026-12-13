import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signOut }
  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, collection, doc, onSnapshot, setDoc, deleteDoc, getDoc }
  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { parseShare, hasCity, normName, parseMapsUrl, isOpaque, isPlaceId } from './share-parse.js?v=8';

/* Firebase web config: public identifiers, protected by Firestore rules (owner-only). */
const firebaseConfig = {
  apiKey: 'AIzaSyCja5yEEiEYjxKI8c_VB88UhJA8a5AHHyA',
  authDomain: 'places-saver-app.firebaseapp.com',
  projectId: 'places-saver-app',
  storageBucket: 'places-saver-app.firebasestorage.app',
  messagingSenderId: '345099078366',
  appId: '1:345099078366:web:229cd5cab75de98fb9504f'
};
const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
let db;
try { db = initializeFirestore(fb, { localCache: persistentLocalCache() }); }
catch { db = initializeFirestore(fb, {}); }

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const show = id => { if (id !== '#loading') window.__appReady = true; for (const s of ['#loading','#signin','#keySetup','#app']) $(s).classList.toggle('hidden', s !== id); };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const fmtDate = s => { if (!s) return ''; const [y,m,d] = s.split('-'); return d ? `${+d}.${+m}.${y}` : s; };
const newId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
function toast(t){ const el = document.createElement('div'); el.className='toast'; el.textContent=t; document.body.append(el); setTimeout(()=>el.remove(), 2600); }

const DEFAULT_CATS = [
  { n:'מסעדה', c:'#ff5a3c', e:'🍽️', t:['restaurant','meal_takeaway','meal_delivery','food','fast_food_restaurant','pizza_restaurant','sushi_restaurant','hamburger_restaurant'] },
  { n:'בית קפה', c:'#a0632b', e:'☕', t:['cafe','coffee_shop','bakery','tea_house','dessert_shop','ice_cream_shop'] },
  { n:'בר', c:'#8a3ffc', e:'🍸', t:['bar','night_club','pub','wine_bar'] },
  { n:'חוף', c:'#0aa2c0', e:'🏖️', t:['beach'] },
  { n:'טבע', c:'#2f9e44', e:'🌳', t:['park','natural_feature','national_park','hiking_area','campground','garden'] },
  { n:'אטרקציה', c:'#f59f00', e:'🎡', t:['tourist_attraction','museum','art_gallery','amusement_park','zoo','aquarium','movie_theater','performing_arts_theater'] },
  { n:'מלון', c:'#3b5bdb', e:'🏨', t:['lodging','hotel','hostel'] },
  { n:'קניות', c:'#d6336c', e:'🛍️', t:['shopping_mall','store','market','clothing_store','book_store'] },
  { n:'אחר', c:'#6b7b88', e:'📍', t:[] }
];
let customCats = []; // [{n, e}]
const normCats = a => (Array.isArray(a) ? a : []).map(x => typeof x === 'string' ? { n: x, e: '⭐' } : (x && x.n ? { n: String(x.n), e: x.e || '⭐' } : null)).filter(Boolean);
const allCats = () => [...DEFAULT_CATS, ...customCats.map(x => ({ n: x.n, c: hashColor(x.n), e: x.e || '⭐', t:[], custom: true }))];
const saveCats = () => setDoc(doc(db, 'users', user.uid, 'settings', 'app'), { cats: customCats }, { merge: true }).catch(() => toast('השמירה נכשלה, נסה שוב'));
function hashColor(n){ let h=0; for (const ch of n) h=(h*31+ch.charCodeAt(0))%360; return `hsl(${h} 65% 46%)`; }
const catOf = n => allCats().find(c => c.n === n) || DEFAULT_CATS.at(-1);
function guessCat(types=[]){
  const order = ['בר','בית קפה','מסעדה','חוף','טבע','אטרקציה','מלון','קניות'];
  for (const n of order) { const c = DEFAULT_CATS.find(x => x.n === n); if (c.t.some(t => types.includes(t))) return n; }
  if (types.some(t => /_restaurant$/.test(t))) return 'מסעדה';
  if (types.some(t => /bar$|pub/.test(t))) return 'בר';
  return 'אחר';
}
function gmapsLink(p){
  if (p.gmapsUrl) return p.gmapsUrl;
  if (p.placeId) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name||'place')}&query_place_id=${encodeURIComponent(p.placeId)}`;
  if (p.shareUrl && /^https:\/\//.test(p.shareUrl)) return p.shareUrl;
  return `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;
}

/* ---------- state ---------- */
let user = null, places = [], photoCache = new Map(), unsub = null;
let mapsKey = '', gm = null, map = null, markers = new Map(), geocoder = null, sessionToken = null;
let activeCat = 'הכל';

/* ---------- shared from Google Maps (iPhone Shortcut) ---------- */
// The Shortcut opens ?share=<text>. Keep it through sign-in / key setup, then clear it from the address.
const SHARE_KEY = 'pendingShare';
(function captureShare(){
  let txt = '';
  try {
    const qs = new URLSearchParams(location.search);
    txt = qs.get('share') || qs.get('text') || qs.get('url') || '';
    // A scheme-less short link (maps.app.goo.gl/XXXX) may arrive unencoded, with its own
    // params (e.g. ?g_st=ic) split off into ours: put them back on the link.
    const short = /^\s*(?:https?:\/\/)?((?:maps\.app\.goo\.gl|goo\.gl\/maps)\/\S*)\s*$/i.exec(txt);
    let extra = '';
    if (short) {
      const ex = new URLSearchParams();
      for (const [k, v] of qs) if (!['share','text','url'].includes(k)) ex.append(k, v);
      extra = ex.toString();
      txt = 'https://' + short[1] + (extra ? (short[1].includes('?') ? '&' : '?') + extra : '');
    }
    if (txt || qs.has('share') || qs.has('text') || qs.has('url')) {
      for (const k of ['share','text','url']) qs.delete(k);
      if (short) for (const k of [...new URLSearchParams(extra).keys()]) qs.delete(k);
      const rest = qs.toString();
      history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash);
    }
  } catch {}
  if (txt) { try { localStorage.setItem(SHARE_KEY, JSON.stringify({ t: txt, at: Date.now() })); } catch { window.__share = txt; } }
})();
function takeShare(){
  let v = window.__share || ''; window.__share = '';
  try {
    const raw = localStorage.getItem(SHARE_KEY);
    if (raw) { localStorage.removeItem(SHARE_KEY); const o = JSON.parse(raw); if (o && Date.now() - o.at < 30*60*1000) v = o.t; }
  } catch {}
  return v;
}
function hasPendingShare(){ try { return !!localStorage.getItem(SHARE_KEY) || !!window.__share; } catch { return !!window.__share; } }

/* ---------- auth ---------- */
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });
$('#signinBtn').onclick = async () => {
  $('#signinMsg').textContent = '';
  try { await signInWithPopup(auth, provider); }
  catch (e) {
    if (['auth/popup-blocked','auth/operation-not-supported-in-this-environment','auth/cancelled-popup-request'].includes(e.code)) {
      try { await signInWithRedirect(auth, provider); } catch (e2) { $('#signinMsg').textContent = 'ההתחברות נכשלה: ' + e2.code; }
    } else if (e.code !== 'auth/popup-closed-by-user') $('#signinMsg').textContent = 'ההתחברות נכשלה: ' + e.code;
  }
};
getRedirectResult(auth).catch(e => { $('#signinMsg').textContent = 'ההתחברות נכשלה: ' + e.code; });

onAuthStateChanged(auth, async u => {
  user = u;
  if (unsub) { unsub(); unsub = null; }
  if (!u) { show('#signin'); $('#signinShare').classList.toggle('hidden', !hasPendingShare()); return; }
  show('#loading');
  $('#whoami').textContent = u.email || '';
  const settingsRef = doc(db, 'users', u.uid, 'settings', 'app');
  let s = {};
  try { const snap = await Promise.race([getDoc(settingsRef), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))]); s = snap.exists() ? snap.data() : {}; } catch {}
  customCats = normCats(s.cats);
  mapsKey = s.mapsKey || localStorage.getItem('mapsKey') || '';
  // Shared key: the owner's saved key is published to /config/app (rules: signed-in users read, owner writes),
  // so friends don't have to paste anything.
  try {
    const cfgRef = doc(db, 'config', 'app');
    const cfg = await Promise.race([getDoc(cfgRef), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000))]);
    const shared = cfg.exists() ? (cfg.data().mapsKey || '') : '';
    if (s.mapsKey && shared !== s.mapsKey) setDoc(cfgRef, { mapsKey: s.mapsKey }, { merge: true }).catch(() => {});
    if (!mapsKey && shared) mapsKey = shared;
  } catch {}
  if (!mapsKey) { show('#keySetup'); return; }
  startApp();
});

/* ---------- maps key setup ---------- */
$('#keySave').onclick = async () => {
  const k = $('#keyIn').value.trim();
  if (!/^AIza[0-9A-Za-z_\-]{30,}$/.test(k)) { $('#keyMsg').textContent = 'זה לא נראה כמו מפתח של גוגל (מתחיל ב-AIza).'; return; }
  mapsKey = k;
  try { localStorage.setItem('mapsKey', k); } catch {}
  try { await setDoc(doc(db, 'users', user.uid, 'settings', 'app'), { mapsKey: k }, { merge: true }); } catch {}
  location.reload();
};
$('#changeKey').onclick = async () => {
  try { localStorage.removeItem('mapsKey'); } catch {}
  try { await setDoc(doc(db, 'users', user.uid, 'settings', 'app'), { mapsKey: '' }, { merge: true }); } catch {}
  location.reload();
};

/* ---------- app start ---------- */
let started = false;
async function startApp(){
  show('#app');
  if (started) return; started = true;
  try { await loadMaps(mapsKey); } catch (e) { toast('המפה לא נטענה. בדוק את המפתח בהגדרות.'); console.error(e); }
  const col = collection(db, 'users', user.uid, 'places');
  let first = true;
  unsub = onSnapshot(col, snap => {
    places = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    backfillCities();
    places.sort((a,b) => (b.visited||'').localeCompare(a.visited||'') || (b.created||0) - (a.created||0));
    render();
    if (first) { first = false; handleShare(); }
  }, e => { console.error(e); toast('שגיאה בטעינת המקומות'); if (first) { first = false; handleShare(); } });
}
window.addEventListener('pageshow', e => { if (e.persisted && started && gm) handleShare(); });

let sharing = false;
async function handleShare(){
  if (sharing) return;
  const txt = takeShare(); if (!txt) return;
  const s = parseShare(txt);
  if (!s) { toast('לא זיהיתי מקום במה ששותף'); return; }
  if (!gm) { toast('המפה לא נטענה, אי אפשר לאתר את המקום'); return; }
  sharing = true;
  const extra = { shareUrl: s.link };
  try {
    // iPhone Google Maps often shares only a maps.app.goo.gl link: ask our resolver what it points to.
    if (s.link && SHORT_LINK_RE.test(s.link) && (!s.name || s.lat == null)) {
      const busy = loadingToast('מאתר את המקום…');
      const r = await resolveShort(s.link);
      busy.remove();
      if (r) {
        // Never trust a code as a name; re-read the final Google URL ourselves (handles Google's bot-check redirect).
        for (const k of ['name', 'query']) if (r[k] && isOpaque(r[k])) { if (!r.placeId && isPlaceId(r[k])) r.placeId = r[k]; r[k] = ''; }
        if (r.finalUrl) {
          const f = parseMapsUrl(r.finalUrl);
          if (!r.name && f.name) r.name = f.name;
          if (!r.address && f.address) r.address = f.address;
          if (r.lat == null && f.lat != null) { r.lat = f.lat; r.lng = f.lng; }
          if (!r.placeId && f.placeId) r.placeId = f.placeId;
          if (!r.query && f.query) r.query = f.query;
        }
        if (!s.name && r.name) s.name = r.name;
        if (!s.address && r.address) s.address = r.address;
        if (s.lat == null && r.lat != null) { s.lat = r.lat; s.lng = r.lng; }
        if (!s.placeId && r.placeId) s.placeId = r.placeId;
        s.query = [s.name, s.address].filter(Boolean).join(', ') || r.query || '';
      }
    }
    if (isOpaque(s.name)) { if (!s.placeId && isPlaceId(s.name)) s.placeId = s.name; s.name = ''; s.query = s.address || ''; }
    if (s.placeId) {
      try { await openFromPlace(new gm.places.Place({ id: s.placeId }), extra); return; }
      catch (e) { console.error(e); if (!s.query && s.lat == null) { toast('לא מצאתי את המקום. חפש אותו כאן למעלה.'); pendingShareUrl = s.link; $('#q').focus(); return; } }
    }
    if (!s.query) {
      if (s.lat != null) { await openNewAt(s.lat, s.lng, { ...extra }); return; }
      toast('גוגל שלח רק קישור בלי שם. חפש את המקום כאן למעלה.');
      pendingShareUrl = s.link; $('#q').focus(); return;
    }
    toast('מחפש את "' + (s.name || s.query) + '"…');
    const req = { textQuery: s.query, fields: FIELDS, language: 'he', region: 'il', maxResultCount: 5 };
    if (s.lat != null) req.locationBias = { center: { lat: s.lat, lng: s.lng }, radius: 300 };
    else if (!hasCity(s.query)) req.locationBias = { center: { lat: 32.0853, lng: 34.7818 }, radius: 40000 };
    let found = [];
    try { ({ places: found } = await gm.places.Place.searchByText(req)); } catch (e) { console.error(e); }
    found = found || [];
    if (!found.length) {
      if (s.lat != null) { await openNewAt(s.lat, s.lng, { ...extra, name: s.name }); return; }
      toast('לא מצאתי את המקום. חפש אותו כאן למעלה.');
      pendingShareUrl = s.link; $('#q').value = s.name || s.query; $('#q').focus(); runSearch(); return;
    }
    const exact = s.name ? found.filter(p => normName(p.displayName) === normName(s.name)) : [];
    if (found.length === 1) { await openFromPlace(found[0], extra); return; }
    // We know where the shared place is: take the result standing right there.
    if (s.lat != null) {
      const near = found.map(p => ({ p, d: p.location ? distM(s.lat, s.lng, p.location.lat(), p.location.lng()) : 1e9 })).sort((a, b) => a.d - b.d);
      if (near[0].d < 80 && (near.length < 2 || near[1].d - near[0].d > 15 || exact.length === 1)) {
        await openFromPlace(exact.length === 1 && near.some(x => x.p === exact[0] && x.d < 80) ? exact[0] : near[0].p, extra); return;
      }
    }
    if (exact.length === 1) { await openFromPlace(exact[0], extra); return; }
    pickPlace(exact.length > 1 ? exact : found, extra);
  } finally { sharing = false; }
}
let pendingShareUrl = '';
const RESOLVER = 'https://places-saver-resolver.avivsabati.workers.dev/';
const SHORT_LINK_RE = /^https:\/\/(maps\.app\.goo\.gl\/|goo\.gl\/maps\/|g\.co\/kgs\/)/i;
async function resolveShort(link){
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(RESOLVER + '?u=' + encodeURIComponent(link), { signal: ctl.signal });
    if (!r.ok) return null;
    const j = await r.json();
    return j && !j.error ? j : null;
  } catch (e) { console.error(e); return null; }
  finally { clearTimeout(tm); }
}
function loadingToast(t){ const el = document.createElement('div'); el.className = 'toast'; el.textContent = t; document.body.append(el); return el; }
function distM(a, b, c, d){
  const R = 6371000, r = x => x * Math.PI / 180;
  const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function pickPlace(list, extra){
  const box = $('#pickList');
  box.innerHTML = list.map((p, i) =>
    `<button type="button" data-i="${i}"><b>${esc(p.displayName)}</b><small>${esc(p.formattedAddress || '')}</small></button>`).join('');
  box.onclick = e => {
    const b = e.target.closest('button[data-i]'); if (!b) return;
    $('#pickDlg').close(); openFromPlace(list[+b.dataset.i], extra);
  };
  $('#pickDlg').showModal();
}
$('#pickClose').onclick = () => $('#pickDlg').close();

/* ---------- Google Maps ---------- */
function loadMaps(key){
  // Google's dynamic library loader (inline bootstrap).
  (g=>{var h,a,k,p="The Google Maps JavaScript API",c="google",l="importLibrary",q="__ib__",m=document,b=window;b=b[c]||(b[c]={});var d=b.maps||(b.maps={}),r=new Set,e=new URLSearchParams,u=()=>h||(h=new Promise(async(f,n)=>{await (a=m.createElement("script"));e.set("libraries",[...r]+"");for(k in g)e.set(k.replace(/[A-Z]/g,t=>"_"+t[0].toLowerCase()),g[k]);e.set("callback",c+".maps."+q);a.src=`https://maps.${c}apis.com/maps/api/js?`+e;d[q]=f;a.onerror=()=>h=n(Error(p+" could not load."));a.nonce=m.querySelector("script[nonce]")?.nonce||"";m.head.append(a)}));d[l]?console.warn(p+" only loads once. Ignoring:",g):d[l]=(f,...n)=>r.add(f)&&u().then(()=>d[l](f,...n))})
  ({ key, v: 'weekly', language: 'he', region: 'IL' });
  return initMap();
}
async function initMap(){
  const { Map } = await google.maps.importLibrary('maps');
  await google.maps.importLibrary('places');
  await google.maps.importLibrary('geocoding');
  gm = google.maps;
  geocoder = new gm.Geocoder();
  map = new Map($('#map'), {
    center: { lat: 32.0853, lng: 34.7818 }, zoom: 13,
    mapTypeControl: false, streetViewControl: false, fullscreenControl: false,
    clickableIcons: true, gestureHandling: 'greedy'
  });
  map.addListener('click', async ev => {
    if (ev.placeId) { ev.stop(); openFromPlaceId(ev.placeId); return; }
    const lat = ev.latLng.lat(), lng = ev.latLng.lng();
    openNewAt(lat, lng);
  });
  window.__mapReady = true;
}
function pinIcon(color){
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="40" viewBox="0 0 30 40"><path d="M15 1C7.3 1 1 7.1 1 14.7 1 25 15 39 15 39s14-14 14-24.3C29 7.1 22.7 1 15 1z" fill="${color}" stroke="#fff" stroke-width="2"/><circle cx="15" cy="15" r="5.5" fill="#fff"/></svg>`;
  return { url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg), scaledSize: new gm.Size(30, 40), anchor: new gm.Point(15, 39) };
}
function renderMarkers(){
  if (!map) return;
  const seen = new Set();
  for (const p of places) {
    if (!isFinite(p.lat) || !isFinite(p.lng)) continue;
    if (!matches(p)) continue;
    seen.add(p.id);
    let m = markers.get(p.id);
    const color = catOf(p.cat).c;
    if (!m) { m = new gm.Marker({ map }); m.addListener('click', () => openExisting(p.id)); markers.set(p.id, m); }
    m.setPosition({ lat: p.lat, lng: p.lng }); m.setTitle(p.name || ''); m.setIcon(pinIcon(color));
  }
  for (const [id, m] of markers) if (!seen.has(id)) { m.setMap(null); markers.delete(id); }
}
function fitAll(){
  if (!map) return;
  const pts = places.filter(p => isFinite(p.lat) && isFinite(p.lng) && matches(p));
  if (!pts.length) return;
  if (pts.length === 1) { map.setCenter({ lat: pts[0].lat, lng: pts[0].lng }); map.setZoom(15); return; }
  const b = new gm.LatLngBounds(); pts.forEach(p => b.extend({ lat: p.lat, lng: p.lng })); map.fitBounds(b, 60);
}
$('#fitBtn').onclick = fitAll;

/* ---------- search (Places API New: autocomplete) ---------- */
let searchTimer = 0, searchSeq = 0;
$('#q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 250); });
$('#q').addEventListener('focus', () => { if ($('#q').value.trim()) runSearch(); });
document.addEventListener('click', e => { if (!e.target.closest('.searchbar')) $('#sugg').classList.add('hidden'); });
async function runSearch(){
  const input = $('#q').value.trim();
  const box = $('#sugg');
  if (!input || !gm) { box.classList.add('hidden'); return; }
  const seq = ++searchSeq;
  try {
    if (!sessionToken) sessionToken = new gm.places.AutocompleteSessionToken();
    const req = { input, sessionToken, language: 'he', region: 'il' };
    if (map) req.origin = map.getCenter();
    if (map && map.getBounds()) req.locationBias = map.getBounds();
    const { suggestions } = await gm.places.AutocompleteSuggestion.fetchAutocompleteSuggestions(req);
    if (seq !== searchSeq) return;
    const preds = suggestions.map(s => s.placePrediction).filter(Boolean).slice(0, 6);
    box.innerHTML = preds.length ? preds.map((p, i) =>
      `<button type="button" data-i="${i}" role="option"><b>${esc(p.mainText?.text || p.text?.text)}</b><small>${esc(p.secondaryText?.text || '')}</small></button>`).join('')
      : '<button type="button" disabled>לא נמצא. נסה ניסוח אחר.</button>';
    box.classList.remove('hidden');
    box.onclick = e => {
      const b = e.target.closest('button[data-i]'); if (!b) return;
      const pred = preds[+b.dataset.i];
      box.classList.add('hidden'); $('#q').value = ''; $('#q').blur();
      openFromPlace(pred.toPlace());
    };
  } catch (e) { console.error(e); box.innerHTML = '<button type="button" disabled>החיפוש נכשל. בדוק את המפתח בהגדרות.</button>'; box.classList.remove('hidden'); }
}
const FIELDS = ['id','displayName','formattedAddress','location','types','photos','googleMapsURI'];
// Extra fields only on the single place-details call when opening a place (not on searches).
const DETAIL_FIELDS = [...FIELDS, 'addressComponents', 'priceLevel'];
const PRICE = { FREE: 0, INEXPENSIVE: 1, MODERATE: 2, EXPENSIVE: 3, VERY_EXPENSIVE: 4 };
function cityCountry(comps){
  let city = '', country = '';
  for (const c of comps || []) {
    const t = c.types || [];
    const name = c.longText ?? c.long_name ?? '';
    if (!city && t.includes('locality')) city = name;
    if (t.includes('country')) country = name;
  }
  if (!city) for (const c of comps || []) { const t = c.types || []; if (t.includes('postal_town') || t.includes('administrative_area_level_2')) { city = c.longText ?? c.long_name ?? ''; break; } }
  return { city, country };
}
// Fallback without any API call: "street, city 12345, country"
function cityCountryFromAddress(addr){
  const parts = String(addr || '').split(',').map(x => x.trim()).filter(Boolean);
  if (parts.length < 2) return { city: '', country: parts.length === 1 && !/\d/.test(parts[0]) ? parts[0] : '' };
  const country = parts.at(-1);
  const city = parts.at(-2).replace(/\b\d{5,7}\b/g, '').replace(/\s+/g, ' ').trim();
  return { city: /^\d+$/.test(city) ? '' : city, country: /\d/.test(country) ? '' : country };
}
async function openFromPlaceId(id){ openFromPlace(new gm.places.Place({ id })); }
async function openFromPlace(place, extra = {}){
  if (!extra.shareUrl && pendingShareUrl) { extra = { ...extra, shareUrl: pendingShareUrl }; }
  pendingShareUrl = '';
  try {
    await place.fetchFields({ fields: DETAIL_FIELDS });
    sessionToken = null;
    const existing = places.find(p => p.placeId && p.placeId === place.id);
    if (existing) {
      if (map && isFinite(existing.lat)) map.panTo({ lat: existing.lat, lng: existing.lng });
      openExisting(existing.id); toast('המקום הזה כבר שמור אצלך, אפשר לערוך'); return;
    }
    const lat = place.location.lat(), lng = place.location.lng();
    if (map) { map.panTo({ lat, lng }); if (map.getZoom() < 15) map.setZoom(16); }
    let gphoto = '';
    try { if (place.photos?.length) gphoto = place.photos[0].getURI({ maxWidth: 900 }); } catch {}
    openForm({
      id: null, name: place.displayName || '', address: place.formattedAddress || '', lat, lng,
      placeId: place.id, gmapsUrl: place.googleMapsURI || '', gphoto, cat: guessCat(place.types || []),
      ...(() => { const cc = cityCountry(place.addressComponents); const fb = cityCountryFromAddress(place.formattedAddress); return { city: cc.city || fb.city, country: cc.country || fb.country }; })(),
      priceLevel: PRICE[place.priceLevel] ?? (typeof place.priceLevel === 'number' ? place.priceLevel : null),
      rating: 0, visited: today(), note: '', photoIds: [], shareUrl: extra.shareUrl || ''
    });
  } catch (e) { console.error(e); toast('לא הצלחתי לטעון את פרטי המקום'); }
}
async function openNewAt(lat, lng, extra = {}){
  let address = '';
  let cc = { city: '', country: '' };
  try { const r = await geocoder.geocode({ location: { lat, lng }, language: 'he' }); address = r.results?.[0]?.formatted_address || ''; cc = cityCountry(r.results?.[0]?.address_components); } catch {}
  if (!cc.city || !cc.country) { const fb = cityCountryFromAddress(address); cc = { city: cc.city || fb.city, country: cc.country || fb.country }; }
  if (map) { map.panTo({ lat, lng }); if (map.getZoom() < 15) map.setZoom(16); }
  openForm({ id: null, name: extra.name || '', address, lat, lng, city: cc.city, country: cc.country, placeId: '', gmapsUrl: '', gphoto: '', cat: 'אחר', rating: 0, visited: today(), note: '', photoIds: [], shareUrl: extra.shareUrl || '' });
}
$('#hereBtn').onclick = () => {
  if (!navigator.geolocation) { toast('אין גישה למיקום בדפדפן הזה'); return; }
  $('#hereBtn').disabled = true;
  navigator.geolocation.getCurrentPosition(pos => {
    $('#hereBtn').disabled = false;
    const { latitude: lat, longitude: lng } = pos.coords;
    if (map) { map.setCenter({ lat, lng }); map.setZoom(17); }
    openNewAt(lat, lng);
  }, err => { $('#hereBtn').disabled = false; toast(err.code === 1 ? 'צריך לאשר גישה למיקום בהגדרות' : 'לא הצלחתי למצוא את המיקום'); },
  { enableHighAccuracy: true, timeout: 15000 });
};

/* ---------- list ---------- */
function render(){
  $('#count').textContent = places.length ? `· ${places.length}` : '';
  renderMarkers();
  const cats = ['הכל', ...allCats().filter(c => c.custom || places.some(p => p.cat === c.n)).map(c => c.n)];
  if (!cats.includes(activeCat)) activeCat = 'הכל';
  $('#chips').innerHTML = cats.map(n => `<button type="button" aria-pressed="${n===activeCat}" data-c="${esc(n)}">${n==='הכל'?'הכל':`${catOf(n).e} ${esc(n)}`} (${n==='הכל'?places.length:places.filter(p=>p.cat===n).length})</button>`).join('');
  const f = $('#filterQ').value.trim().toLowerCase();
  const list = sortPlaces(places.filter(p => matches(p) &&
    (!f || [p.name,p.address,p.note,p.cat,p.city,p.country].some(x => (x||'').toLowerCase().includes(f)))));
  drawFilterChips();
  $('#list').innerHTML = list.length ? list.map(p => {
    const c = catOf(p.cat);
    const img = p.thumb || p.gphoto;
    return `<button type="button" class="card" data-id="${esc(p.id)}">
      ${img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer-when-downgrade">` : `<span class="ph">${c.e}</span>`}
      <span style="flex:1;min-width:0"><b>${esc(p.name || 'בלי שם')}</b>
      <small><span class="dot" style="background:${c.c}"></span>${esc(p.cat)}${p.rating?` · ${'★'.repeat(p.rating)}`:''}${p.visited?` · ${fmtDate(p.visited)}`:''}${p.city?` · ${esc(p.city)}`:''}${p.priceLevel?` · ${'₪'.repeat(p.priceLevel)}`:''}</small>
      ${p.note ? `<small style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.note)}</small>` : ''}</span></button>`;
  }).join('') : `<p class="empty">${places.length ? 'אין תוצאות' : 'עוד לא שמרת מקומות. חפש מקום למעלה או לחץ "שמור איפה שאני".'}</p>`;
}
$('#chips').onclick = e => { const b = e.target.closest('button[data-c]'); if (!b) return; activeCat = b.dataset.c; render(); if (activeCat !== 'הכל') fitAll(); };
$('#filterQ').oninput = render;
$('#list').onclick = e => { const b = e.target.closest('.card'); if (b) openExisting(b.dataset.id); };
function setTab(t){
  $('#tabMap').setAttribute('aria-selected', t==='map'); $('#tabList').setAttribute('aria-selected', t==='list');
  $('#mapView').classList.toggle('hidden', t!=='map'); $('#listView').classList.toggle('hidden', t!=='list');
}
$('#tabMap').onclick = () => setTab('map'); $('#tabList').onclick = () => setTab('list');

/* ---------- place form ---------- */
let draft = null, draftPhotos = [], removedPhotos = [];
function fillCats(sel){
  if (sel !== undefined && draft) draft.cat = sel;
  const cur = draft ? draft.cat : sel;
  $('#fCats').innerHTML = allCats().map(c => `<button type="button" data-cat="${esc(c.n)}" aria-pressed="${c.n===cur}">${c.e} ${esc(c.n)}</button>`).join('')
    + `<button type="button" class="add" data-newcat="1">+ קטגוריה חדשה</button>`;
}
$('#fCats').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  e.preventDefault();
  if (b.dataset.newcat) { openCatEditor(null, n => fillCats(n)); return; }
  fillCats(b.dataset.cat);
});
function drawStars(){
  const r = draft.rating || 0;
  if (!$('#fStars').children.length) $('#fStars').innerHTML = [1,2,3,4,5].map(i => `<button type="button" data-s="${i}" role="radio" aria-label="${i} כוכבים">★</button>`).join('');
  for (const b of $('#fStars').children) { const i = +b.dataset.s; b.classList.toggle('on', i <= r); b.setAttribute('aria-checked', i === r); }
}
$('#fStars').addEventListener('click', e => {
  const b = e.target.closest('button[data-s]'); if (!b) return;
  e.preventDefault(); e.stopPropagation();
  const s = +b.dataset.s; draft.rating = draft.rating === s ? 0 : s; drawStars();
});
function drawPhotos(){
  $('#fPhotos').innerHTML = draftPhotos.map((ph, i) => `<figure><img src="${esc(ph.data)}" alt=""><button type="button" data-rm="${i}" aria-label="הסר">✕</button></figure>`).join('');
}
$('#fPhotos').onclick = e => { const b = e.target.closest('button[data-rm]'); if (!b) return; const [ph] = draftPhotos.splice(+b.dataset.rm, 1); if (ph.id) removedPhotos.push(ph.id); drawPhotos(); };
function openForm(p){
  draft = { ...p }; draftPhotos = []; removedPhotos = [];
  $('#fTitle').textContent = p.id ? (p.name || 'מקום') : 'שמור מקום';
  $('#fName').value = p.name || '';
  $('#fAddrShow').textContent = p.address || '';
  fillCats(p.cat || 'אחר');
  $('#fDate').value = p.visited || '';
  $('#fNote').value = p.note || '';
  $('#fGphoto').classList.toggle('hidden', !p.gphoto); if (p.gphoto) $('#fGphoto').src = p.gphoto;
  $('#fGmaps').href = gmapsLink(p);
  resetReviews(p);
  $('#fDelete').classList.toggle('hidden', !p.id);
  $('#fMsg').textContent = '';
  drawStars(); drawPhotos();
  $('#placeDlg').showModal();
  if (!p.id && !p.name) setTimeout(() => $('#fName').focus(), 50);
  if (p.id && p.photoIds?.length) loadPhotos(p);
}
async function loadPhotos(p){
  $('#fMsg').textContent = 'טוען תמונות…';
  try {
    const snaps = await Promise.all(p.photoIds.map(id => photoCache.has(id) ? null : getDoc(doc(db, 'users', user.uid, 'photos', id))));
    snaps.forEach((s, i) => { if (s && s.exists()) photoCache.set(p.photoIds[i], s.data().data); });
    if (draft && draft.id === p.id) {
      draftPhotos = p.photoIds.filter(id => photoCache.has(id)).map(id => ({ id, data: photoCache.get(id) }));
      drawPhotos(); $('#fMsg').textContent = '';
    }
  } catch { $('#fMsg').textContent = 'לא הצלחתי לטעון את התמונות'; }
}
function openExisting(id){ const p = places.find(x => x.id === id); if (p) openForm(p); }
$('#fCancel').onclick = () => $('#placeDlg').close();
$('#addPhoto').onclick = () => $('#fileIn').click();
$('#fileIn').onchange = async () => {
  const files = [...$('#fileIn').files]; $('#fileIn').value = '';
  $('#fMsg').textContent = 'מכין תמונות…';
  for (const f of files) {
    try { draftPhotos.push({ id: null, data: await compress(f, 1200, 650_000) }); } catch { toast('תמונה אחת לא נטענה'); }
  }
  drawPhotos(); $('#fMsg').textContent = '';
};
async function compress(file, maxSide, maxBytes){
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  let src = bmp, w, h;
  if (!src) { src = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = URL.createObjectURL(file); }); }
  w = src.width; h = src.height;
  const s = Math.min(1, maxSide / Math.max(w, h)); w = Math.round(w*s); h = Math.round(h*s);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  cv.getContext('2d').drawImage(src, 0, 0, w, h);
  let q = 0.78, out = cv.toDataURL('image/jpeg', q);
  while (out.length * 0.75 > maxBytes && q > 0.35) { q -= 0.1; out = cv.toDataURL('image/jpeg', q); }
  return out;
}
async function thumbOf(dataUrl){
  const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = dataUrl; });
  const s = 160 / Math.max(im.width, im.height), cv = document.createElement('canvas');
  cv.width = Math.round(im.width*s); cv.height = Math.round(im.height*s);
  cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.7);
}
$('#placeForm').onsubmit = async e => {
  e.preventDefault();
  const name = $('#fName').value.trim();
  if (!name) { $('#fMsg').textContent = 'צריך לתת שם למקום'; $('#fName').focus(); return; }
  $('#fSave').disabled = true; $('#fMsg').textContent = 'שומר…';
  try {
    const id = draft.id || newId();
    const photoIds = [];
    for (const ph of draftPhotos) {
      if (!ph.id) { ph.id = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2,6); await setDoc(doc(db, 'users', user.uid, 'photos', ph.id), { place: id, data: ph.data }); photoCache.set(ph.id, ph.data); }
      photoIds.push(ph.id);
    }
    for (const rid of removedPhotos) { try { await deleteDoc(doc(db, 'users', user.uid, 'photos', rid)); } catch {} }
    const thumb = draftPhotos.length ? await thumbOf(draftPhotos[0].data) : '';
    const data = {
      name, cat: draft.cat || 'אחר', note: $('#fNote').value.trim(), visited: $('#fDate').value,
      rating: draft.rating || 0, address: draft.address || '', lat: draft.lat ?? null, lng: draft.lng ?? null,
      placeId: draft.placeId || '', gmapsUrl: draft.gmapsUrl || '', gphoto: draft.gphoto || '', shareUrl: draft.shareUrl || '',
      city: draft.city || cityCountryFromAddress(draft.address).city, country: draft.country || cityCountryFromAddress(draft.address).country,
      priceLevel: draft.priceLevel ?? null,
      photoIds, thumb, created: draft.created || Date.now(), updated: Date.now()
    };
    await setDoc(doc(db, 'users', user.uid, 'places', id), data);
    $('#placeDlg').close(); toast('נשמר ✓');
  } catch (err) { console.error(err); $('#fMsg').textContent = 'השמירה נכשלה: ' + (err.code || err.message); }
  finally { $('#fSave').disabled = false; }
};
$('#fDelete').onclick = async () => {
  if (!draft?.id) return;
  if (!confirm('למחוק את המקום?')) return;
  try {
    for (const pid of draft.photoIds || []) { try { await deleteDoc(doc(db, 'users', user.uid, 'photos', pid)); } catch {} }
    await deleteDoc(doc(db, 'users', user.uid, 'places', draft.id));
    $('#placeDlg').close(); toast('נמחק');
  } catch { $('#fMsg').textContent = 'המחיקה נכשלה'; }
};

/* ---------- menu ---------- */
$('#menuBtn').onclick = () => $('#menuDlg').showModal();
$('#menuClose').onclick = () => $('#menuDlg').close();
$('#helpShareBtn').onclick = () => { $('#menuDlg').close(); $('#helpDlg').showModal(); };
$('#helpClose').onclick = () => $('#helpDlg').close();
$('#copyShareUrl').onclick = async () => {
  const t = 'https://aviv0506.github.io/places-saver/?share=';
  try { await navigator.clipboard.writeText(t); toast('הועתק ✓'); } catch { prompt('העתק את הכתובת:', t); }
};
$('#signoutBtn').onclick = async () => { $('#menuDlg').close(); try { localStorage.removeItem('mapsKey'); } catch {} await signOut(auth); location.reload(); };
$('#exportBtn').onclick = () => {
  const data = JSON.stringify({ exported: new Date().toISOString(), places: places.map(({ thumb, ...p }) => p) }, null, 2);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  a.download = `places-backup-${today()}.json`; a.click();
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

/* ---------- categories ---------- */
const EMOJIS = ['⭐','🍦','🍕','🍣','🍔','🌮','🥙','🍷','🍺','🎵','💃','❤️','🏛️','🖼️','🏊','⛰️','🏕️','🛍️','💈','🧘','🏋️','🐶','👶','🎂','✨','📍'];
let catEditCb = null, catEditOld = null, catEmoji = '⭐';
function drawEmojis(){ $('#catEmojis').innerHTML = EMOJIS.map(e => `<button type="button" data-e="${e}" aria-pressed="${e===catEmoji}">${e}</button>`).join(''); }
$('#catEmojis').addEventListener('click', e => { const b = e.target.closest('button[data-e]'); if (!b) return; e.preventDefault(); catEmoji = b.dataset.e; drawEmojis(); });
function openCatEditor(old, cb){
  catEditCb = cb; catEditOld = old;
  const c = old ? customCats.find(x => x.n === old) : null;
  catEmoji = c ? c.e : '⭐';
  $('#catTitle').textContent = old ? 'עריכת קטגוריה' : 'קטגוריה חדשה';
  $('#catName').value = old || '';
  drawEmojis();
  $('#catDlg').showModal();
  setTimeout(() => $('#catName').focus(), 50);
}
$('#catCancel').onclick = () => $('#catDlg').close();
$('#catForm').addEventListener('submit', async e => {
  e.preventDefault();
  const n = $('#catName').value.trim().slice(0, 30);
  if (!n) { $('#catName').focus(); return; }
  if (DEFAULT_CATS.some(c => c.n === n) && !catEditOld) { $('#catDlg').close(); catEditCb && catEditCb(n); return; }
  if (catEditOld) {
    const c = customCats.find(x => x.n === catEditOld);
    if (c) { c.n = n; c.e = catEmoji; }
    if (catEditOld !== n) {
      for (const p of places.filter(p => p.cat === catEditOld)) { try { await setDoc(doc(db, 'users', user.uid, 'places', p.id), { cat: n }, { merge: true }); } catch {} }
      if (activeCat === catEditOld) activeCat = n;
    }
  } else if (!customCats.some(x => x.n === n)) customCats.push({ n, e: catEmoji });
  else customCats.find(x => x.n === n).e = catEmoji;
  saveCats();
  $('#catDlg').close();
  render(); drawCatsList();
  catEditCb && catEditCb(n);
});
function drawCatsList(){
  $('#catsList').innerHTML = customCats.length ? customCats.map(c => `<div class="catrow"><span>${esc(c.e)} ${esc(c.n)} <small class="msg">(${places.filter(p=>p.cat===c.n).length})</small></span><button type="button" data-edit="${esc(c.n)}">✏️ שנה</button><button type="button" data-del="${esc(c.n)}">🗑️</button></div>`).join('') : '<p class="msg">עוד אין לך קטגוריות משלך.</p>';
}
$('#catsBtn').onclick = () => { $('#menuDlg').close(); drawCatsList(); $('#catsDlg').showModal(); };
$('#catsClose').onclick = () => $('#catsDlg').close();
$('#catsAdd').onclick = () => openCatEditor(null, null);
$('#catsList').addEventListener('click', async e => {
  const ed = e.target.closest('button[data-edit]'); if (ed) { openCatEditor(ed.dataset.edit, null); return; }
  const del = e.target.closest('button[data-del]'); if (!del) return;
  const n = del.dataset.del, cnt = places.filter(p => p.cat === n).length;
  if (del.dataset.sure !== '1') { del.dataset.sure = '1'; del.textContent = cnt ? `למחוק? ${cnt} מקומות יעברו ל"אחר"` : 'בטוח?'; return; }
  customCats = customCats.filter(x => x.n !== n);
  for (const p of places.filter(p => p.cat === n)) { try { await setDoc(doc(db, 'users', user.uid, 'places', p.id), { cat: 'אחר' }, { merge: true }); } catch {} }
  saveCats(); render(); drawCatsList();
});


/* ---------- Google rating + reviews (loaded live on tap; never stored) ---------- */
const reviewCache = new Map(); // placeId -> {rating, count, reviews, url} for this session only
function resetReviews(p){
  const can = !!(p.placeId || (p.name && p.lat != null));
  $('#gRev').classList.toggle('hidden', !can);
  $('#gRevBody').innerHTML = '';
  $('#gRevBtn').classList.remove('hidden');
  $('#gRevBtn').disabled = false;
  if (p.placeId && reviewCache.has(p.placeId)) drawReviews(reviewCache.get(p.placeId));
}
function starsTxt(n){ const r = Math.round(n || 0); return '★'.repeat(r) + '☆'.repeat(Math.max(0, 5 - r)); }
function drawReviews(d){
  $('#gRevBtn').classList.add('hidden');
  const fmt = n => Number(n).toLocaleString('he-IL');
  let h = '';
  if (d.rating) h += `<p class="grating"><b>⭐ ${esc(Number(d.rating).toFixed(1))}</b> · ${esc(fmt(d.count || 0))} ביקורות בגוגל</p>`;
  else h += `<p class="grating">אין עדיין דירוג בגוגל</p>`;
  for (const r of d.reviews) {
    const a = r.author || {};
    const name = a.uri && /^https:\/\//.test(a.uri) ? `<a href="${esc(a.uri)}" target="_blank" rel="noopener">${esc(a.name || 'משתמש גוגל')}</a>` : esc(a.name || 'משתמש גוגל');
    const img = a.photo && /^https:\/\//.test(a.photo) ? `<img src="${esc(a.photo)}" alt="" referrerpolicy="no-referrer">` : '';
    h += `<div class="grev"><div class="grevh">${img}<span>${name}</span><span class="gst">${starsTxt(r.rating)}</span><small>${esc(r.when || '')}</small></div>${r.text ? `<p>${esc(r.text)}</p>` : ''}</div>`;
  }
  const link = d.url && /^https:\/\//.test(d.url) ? `<a href="${esc(d.url)}" target="_blank" rel="noopener">כל הביקורות בגוגל מפס</a> · ` : '';
  h += `<p class="gattr">${link}מקור: <span class="glogo">Google</span></p>`;
  $('#gRevBody').innerHTML = h;
}
async function findPlaceId(p){
  // IDs-only text search (no extra cost tier); store only the id.
  const req = { textQuery: p.name + (p.address ? ' ' + p.address : ''), fields: ['id'], maxResultCount: 1, language: 'he', region: 'il' };
  if (p.lat != null) req.locationBias = { center: { lat: p.lat, lng: p.lng }, radius: 300 };
  const { places: res } = await gm.places.Place.searchByText(req);
  return res && res[0] ? res[0].id : '';
}
$('#gRevBtn').onclick = async () => {
  const p = draft; if (!p) return;
  if (!gm) { $('#gRevBody').textContent = 'המפה עוד נטענת, נסה שוב בעוד רגע'; return; }
  $('#gRevBtn').disabled = true; $('#gRevBody').textContent = 'טוען מגוגל…';
  try {
    let pid = p.placeId;
    if (!pid) {
      pid = await findPlaceId(p);
      if (!pid) { $('#gRevBody').textContent = 'לא מצאתי את המקום בגוגל'; $('#gRevBtn').disabled = false; return; }
      p.placeId = pid;
      if (p.id) setDoc(doc(db, 'users', user.uid, 'places', p.id), { placeId: pid }, { merge: true }).catch(() => {});
    }
    if (reviewCache.has(pid)) { drawReviews(reviewCache.get(pid)); return; }
    const place = new gm.places.Place({ id: pid, requestedLanguage: 'he' });
    await place.fetchFields({ fields: ['rating', 'userRatingCount', 'reviews', 'googleMapsURI', 'priceLevel'] });
    const pl = PRICE[place.priceLevel] ?? null;
    if (pl != null && p.priceLevel == null) { p.priceLevel = pl; if (p.id) setDoc(doc(db, 'users', user.uid, 'places', p.id), { priceLevel: pl }, { merge: true }).catch(() => {}); }
    const d = {
      rating: place.rating || 0, count: place.userRatingCount || 0, url: place.googleMapsURI || '',
      reviews: (place.reviews || []).slice(0, 5).map(r => ({
        rating: r.rating, text: r.text || '', when: r.relativePublishTimeDescription || '',
        author: { name: r.authorAttribution?.displayName || '', uri: r.authorAttribution?.uri || '', photo: r.authorAttribution?.photoURI || '' }
      }))
    };
    reviewCache.set(pid, d);
    if (draft === p) drawReviews(d);
  } catch (e) {
    console.error(e);
    $('#gRevBody').textContent = /quota|RESOURCE_EXHAUSTED|429/i.test(String(e?.message || e)) ? 'הגעת למכסה היומית החינמית של ביקורות. נסה שוב מחר.' : 'לא הצלחתי לטעון ביקורות';
    $('#gRevBtn').disabled = false;
  }
};


/* ---------- filters & sorting ---------- */
const filt = { sort: 'new', from: '', to: '', minStars: 0, city: '', country: '', price: 0 };
try { Object.assign(filt, JSON.parse(localStorage.getItem('filters') || '{}')); } catch {}
const saveFilt = () => { try { localStorage.setItem('filters', JSON.stringify(filt)); } catch {} };
let backfilled = false;
function backfillCities(){
  if (backfilled || !user) return; backfilled = true;
  for (const p of places) {
    if (p.city || p.country || !p.address) continue;
    const cc = cityCountryFromAddress(p.address);
    if (!cc.city && !cc.country) continue;
    p.city = cc.city; p.country = cc.country;
    setDoc(doc(db, 'users', user.uid, 'places', p.id), { city: cc.city, country: cc.country }, { merge: true }).catch(() => {});
  }
}
function matches(p){
  if (activeCat !== 'הכל' && p.cat !== activeCat) return false;
  if (filt.from && (!p.visited || p.visited < filt.from)) return false;
  if (filt.to && (!p.visited || p.visited > filt.to)) return false;
  if (filt.minStars && (p.rating || 0) < filt.minStars) return false;
  if (filt.city && p.city !== filt.city) return false;
  if (filt.country && p.country !== filt.country) return false;
  if (filt.price && p.priceLevel !== filt.price) return false;
  return true;
}
function sortPlaces(list){
  const by = {
    new: (a, b) => (b.visited || '').localeCompare(a.visited || '') || (b.created || 0) - (a.created || 0),
    old: (a, b) => (a.visited || '9999').localeCompare(b.visited || '9999') || (a.created || 0) - (b.created || 0),
    stars: (a, b) => (b.rating || 0) - (a.rating || 0) || (b.visited || '').localeCompare(a.visited || ''),
    name: (a, b) => (a.name || '').localeCompare(b.name || '', 'he')
  }[filt.sort] || ((a, b) => 0);
  return [...list].sort(by);
}
const SORT_TXT = { new: 'חדש → ישן', old: 'ישן → חדש', stars: 'הכי הרבה כוכבים', name: 'לפי שם' };
function activeFilters(){
  const a = [];
  if (filt.sort !== 'new') a.push(['sort', '↕️ ' + SORT_TXT[filt.sort]]);
  if (filt.from || filt.to) a.push(['date', '📅 ' + (filt.from ? fmtDate(filt.from) : '…') + ' – ' + (filt.to ? fmtDate(filt.to) : '…')]);
  if (filt.minStars) a.push(['minStars', '★'.repeat(filt.minStars) + '+']);
  if (filt.city) a.push(['city', '🏙️ ' + filt.city]);
  if (filt.country) a.push(['country', '🌍 ' + filt.country]);
  if (filt.price) a.push(['price', '₪'.repeat(filt.price)]);
  return a;
}
function drawFilterChips(){
  const a = activeFilters();
  $('#filtBtn').textContent = a.length ? `⚙️ סינון (${a.length})` : '⚙️ סינון';
  $('#fchips').classList.toggle('hidden', !a.length);
  $('#fchips').innerHTML = a.map(([k, t]) => `<button type="button" data-k="${k}">${esc(t)} ✕</button>`).join('') +
    (a.length > 1 ? `<button type="button" data-k="all">נקה הכל</button>` : '');
}
function clearFilter(k){
  if (k === 'all') Object.assign(filt, { sort: 'new', from: '', to: '', minStars: 0, city: '', country: '', price: 0 });
  else if (k === 'date') { filt.from = ''; filt.to = ''; }
  else if (k === 'sort') filt.sort = 'new';
  else filt[k] = (k === 'minStars' || k === 'price') ? 0 : '';
  saveFilt(); render();
}
$('#fchips').onclick = e => { const b = e.target.closest('button[data-k]'); if (b) clearFilter(b.dataset.k); };
let fDraft = null;
function uniq(key){ return [...new Set(places.map(p => p[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'he')); }
function drawFiltSheet(){
  const seg = (name, opts, cur) => opts.map(([v, t]) => `<button type="button" data-f="${name}" data-v="${v}" aria-pressed="${String(cur) === String(v)}">${t}</button>`).join('');
  $('#fsSort').innerHTML = seg('sort', Object.entries(SORT_TXT), fDraft.sort);
  $('#fsStars').innerHTML = seg('minStars', [[0, 'הכל'], [1, '★+'], [2, '★★+'], [3, '★★★+'], [4, '★★★★+'], [5, '★★★★★']], fDraft.minStars);
  $('#fsPrice').innerHTML = seg('price', [[0, 'הכל'], [1, '₪'], [2, '₪₪'], [3, '₪₪₪'], [4, '₪₪₪₪']], fDraft.price);
  const opt = (list, cur) => `<option value="">הכל</option>` + list.map(x => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('');
  $('#fsCity').innerHTML = opt(uniq('city'), fDraft.city);
  $('#fsCountry').innerHTML = opt(uniq('country'), fDraft.country);
  $('#fsFrom').value = fDraft.from; $('#fsTo').value = fDraft.to;
}
$('#filtBtn').onclick = () => { fDraft = { ...filt }; drawFiltSheet(); $('#filtDlg').showModal(); };
$('#filtDlg').addEventListener('click', e => {
  const b = e.target.closest('button[data-f]'); if (!b) return;
  const k = b.dataset.f; fDraft[k] = k === 'sort' ? b.dataset.v : +b.dataset.v; drawFiltSheet();
});
$('#fsCity').onchange = e => { fDraft.city = e.target.value; };
$('#fsCountry').onchange = e => { fDraft.country = e.target.value; };
$('#fsFrom').onchange = e => { fDraft.from = e.target.value; };
$('#fsTo').onchange = e => { fDraft.to = e.target.value; };
$('#fsClear').onclick = () => { fDraft = { sort: 'new', from: '', to: '', minStars: 0, city: '', country: '', price: 0 }; drawFiltSheet(); };
$('#fsApply').onclick = () => { Object.assign(filt, fDraft); saveFilt(); $('#filtDlg').close(); render(); fitAll(); };
