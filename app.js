'use strict';
const V = (document.currentScript && document.currentScript.src.split('?')[1]) || 'dev';
const $ = s => document.querySelector(s);
const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches;
const RAD = Math.PI / 180, clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const pl = (n, a, b) => `${n} ${n === 1 ? a : b}`;

// ---------- datos guardados ----------
const KEY = 'mapamundi-viajes-v1', RKEY = 'here-regions-v1', CKEY = 'here-countries-v1', HOME = 'here-home', BKEY = 'here-backup';
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
function write(k, v) {
  try { localStorage.setItem(k, JSON.stringify(v)); return true; }
  catch (e) { toast('No se pudo guardar: el navegador no deja espacio. Exporta una copia.'); return false; }
}
let trips = read(KEY, []), manualRegions = read(RKEY, []), manualCountries = read(CKEY, []);
const save = () => write(KEY, trips);

let iso = {}, cont = {}, cities = [], cityKeys = [], countryList = [];
let feats110 = [], feats50 = [], lines110 = [], lines50 = [], regFeats = [], regLines = [], regByCC = {}, regById = new Map();
let tab = 'map', level = 'country', selCountry = null, selRegion = null;

let dn; try { dn = new Intl.DisplayNames(['es'], { type: 'region' }); } catch (e) { dn = null; }
const cname = cc => { try { return (dn && dn.of(cc)) || cc; } catch (e) { return cc; } };
const rname = f => f.properties.es || f.properties.name;

// ---------- lugares ----------
const cityAt = new Map(), cityMemo = new Map();
function cityOf(p) {                       // ficha de la ciudad guardada: nombre en español y aeropuerto
  if (!p || p.lat == null || !cities.length) return null;
  const k = p.cc + p.lat + ',' + p.lon; if (cityMemo.has(k)) return cityMemo.get(k);
  let c = cityAt.get(k) || null;
  if (!c && p.name) { const n = '|' + norm(p.name) + '|'; let best = .3; cities.forEach((x, i) => { if (x[1] === p.cc) { const d = Math.hypot(x[2] - p.lat, x[3] - p.lon); if (d < best && cityKeys[i].includes(n)) { best = d; c = x; } } }); }
  cityMemo.set(k, c); return c;
}
const pname = p => p.kind === 'country' ? cname(p.cc) : (cityOf(p)?.[0] || p.name);
const pkey = p => { const c = cityOf(p); return p.cc + '|' + (c ? c[2] + ',' + c[3] : p.name); };
const code3 = p => (p.kind !== 'country' && cityOf(p)?.[5]) || (norm(pname(p)).replace(/[^a-z]/g, '') + 'xxx').slice(0, 3).toUpperCase();
function featOf(cc) { return feats50.find(f => f.cc === cc) || feats110.find(f => f.cc === cc); }
function coordsOf(p) {
  if (!p) return null; if (p.lat != null && p.lon != null) return [p.lon, p.lat];
  const f = featOf(p.cc); return f ? (f.ctr ||= d3.geoCentroid(mainland(f))) : null;
}
function mainland(f) {                     // el polígono mayor: Francia sin Guayana, EE. UU. sin Alaska
  if (f.geometry.type !== 'MultiPolygon') return f;
  let best = null, n = -1; f.geometry.coordinates.forEach(p => { const a = Math.abs(area(p[0])); if (a > n) { n = a; best = p; } });
  return { type: 'Polygon', coordinates: best };
}
const area = r => { let s = 0; for (let i = 1; i < r.length; i++) s += (r[i][0] - r[i - 1][0]) * (Math.sin(r[i][1] * RAD) + Math.sin(r[i - 1][1] * RAD)); return s; };
function tripKm(t) { const a = coordsOf(t.orig), b = coordsOf(t); if (!a || !b) return null; return d3.geoDistance(a, b) * 6371 * (t.round ? 2 : 1); }

// ---------- fechas ----------
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const isFuture = t => { const d = t.from || t.to; return !!d && d > today().slice(0, d.length); };
const tdate = t => t.from || t.to || '';
const shortD = d => !d ? '—' : d.length === 4 ? d : new Date(d + 'T12:00:00').toLocaleDateString('es', { day: '2-digit', month: 'short' }).replace('.', '').toUpperCase();
function nights(t) { if (t.from?.length !== 10 || t.to?.length !== 10) return '—'; return Math.max(0, Math.round((Date.parse(t.to) - Date.parse(t.from)) / 864e5)); }
const nf = new Intl.NumberFormat('es', { useGrouping: 'always' }), kmFmt = k => nf.format(Math.round(k)) + ' km';

// ---------- datos derivados (se recalculan solo cuando algo cambia) ----------
let D = { visited: new Set(), regions: new Set(), regCC: new Set(), routes: [], pins: [], origins: [], dots: [], km: 0, past: [] };
function derive() {
  const past = trips.filter(t => !isFuture(t)), visited = new Set([...past.map(t => t.cc), ...manualRegions.map(r => r.cc), ...manualCountries]);
  const regions = new Set(manualRegions.map(r => r.rid));
  if (regFeats.length) past.forEach(t => { if (t.lat != null) { const f = regionAt(t.lon, t.lat, t.cc); if (f) regions.add(f.rid); } });
  const pins = new Map(), origins = new Map(), routes = new Map();
  let km = 0; past.forEach(t => { km += tripKm(t) || 0; });
  trips.forEach(t => {
    const fut = isFuture(t), a = coordsOf(t.orig), b = coordsOf(t);
    if (t.kind === 'city' && b) { const k = pkey(t), o = pins.get(k); if (!o) pins.set(k, { t, c: b, fut, name: pname(t) }); else if (!fut) o.fut = false; }
    if (a && t.orig.kind !== 'country') origins.set(pkey(t.orig), { c: a, name: pname(t.orig) });
    if (a && b) { const k = pkey(t.orig) + '>' + pkey(t), o = routes.get(k); if (!o) routes.set(k, { a, b, fut, pts: arc(a, b) }); else if (!fut) o.fut = false; }
  });
  pins.forEach((v, k) => origins.delete(k));
  const pinned = new Set([...pins.values()].map(p => p.t.cc));
  const dots = [...visited].filter(cc => !pinned.has(cc)).map(featOf).filter(f => f && f.r < .03).map(f => f.c);   // países diminutos sin ciudad
  D = { visited, regions, regCC: new Set([...regions].map(r => regById.get(r)?.cc)), routes: [...routes.values()], pins: [...pins.values()], origins: [...origins.values()], dots, km, past };
}
const vec = (lon, lat) => { const l = lon * RAD, f = lat * RAD, c = Math.cos(f); return [c * Math.sin(l), Math.sin(f), c * Math.cos(l)]; };
function arc(a, b) {                       // ruta elevada sobre la superficie, para el globo
  const it = d3.geoInterpolate(a, b), h = Math.min(.2, d3.geoDistance(a, b) * .13), out = [];
  for (let i = 0; i <= 48; i++) { const p = it(i / 48), v = vec(p[0], p[1]); v.push(1 + h * Math.sin(Math.PI * i / 48)); out.push(v); }
  return out;
}

// ---------- geometría ----------
function bound(o, coords) {                // círculo que contiene la figura: sirve para no dibujar lo que no se ve
  const v = [0, 0, 0], pts = []; (function walk(c) { if (typeof c[0] === 'number') { const p = vec(c[0], c[1]); pts.push(p); v[0] += p[0]; v[1] += p[1]; v[2] += p[2]; } else c.forEach(walk); })(coords);
  const n = Math.hypot(...v) || 1; v[0] /= n; v[1] /= n; v[2] /= n; let m = 1;
  for (const p of pts) m = Math.min(m, p[0] * v[0] + p[1] * v[1] + p[2] * v[2]);
  o.v = v; o.r = Math.acos(clamp(m, -1, 1)); o.c = [Math.atan2(v[0], v[2]) / RAD, Math.asin(clamp(v[1], -1, 1)) / RAD]; return o;
}
let ice = [];
const toIce = topo => topojson.feature(topo, topo.objects.countries).features.filter(f => f.properties.name === 'Antarctica').map(f => bound(f, f.geometry.coordinates));
const toFeats = topo => topojson.feature(topo, topo.objects.countries).features.filter(f => f.properties.name !== 'Antarctica').map(f => { f.cc = f.properties.name === 'Kosovo' ? 'XK' : iso[String(f.id).padStart(3, '0')]; return bound(f, f.geometry.coordinates); });
const toLines = topo => topojson.mesh(topo, topo.objects.countries, (a, b) => a !== b).coordinates.map(c => bound({ type: 'LineString', coordinates: c }, c));
const regOld = new Map();
function upgradeRegions() {                // marcas hechas por provincia → su región
  if (!regOld.size || !manualRegions.some(r => regOld.has(r.rid))) return; const m = new Map();
  manualRegions.forEach(r => { const f = regById.get(regOld.get(r.rid)) || regById.get(r.rid); const x = f ? { rid: f.rid, name: f.properties.name, cc: f.cc } : r; m.set(x.rid, x); });
  manualRegions = [...m.values()]; write(RKEY, manualRegions);
}
function buildRegions(topo) {
  const o = Object.values(topo.objects)[0], own = new Map();
  regFeats = topojson.feature(topo, o).features;
  regFeats.forEach(f => {
    const p = f.properties; f.cc = p.iso_a2 && p.iso_a2 !== '-1' ? p.iso_a2 : null; f.rid = (p.iso_3166_2 && p.iso_3166_2[0] !== '-') ? p.iso_3166_2 : f.cc + ':' + p.name;
    if (!f.geometry) { f.r = 0; f.v = [0, 0, 0]; f.c = [0, 0]; return; }
    bound(f, f.geometry.coordinates); regById.set(f.rid, f); (p.old || []).forEach(o => regOld.set(o, f.rid)); if (f.cc) (regByCC[f.cc] ||= []).push(f);
  });
  o.geometries.forEach((g, i) => (function walk(a) { if (typeof a === 'number') { const k = a < 0 ? ~a : a, e = own.get(k); if (e) e.n++; else own.set(k, { n: 1, cc: regFeats[i].cc }); } else a && a.forEach(walk); })(g.arcs));
  own.forEach((e, k) => { if (e.n > 1 && e.cc) { const g = topojson.feature(topo, { type: 'LineString', arcs: [k] }).geometry; g.cc = e.cc; regLines.push(bound(g, g.coordinates)); } });
  upgradeRegions();
}
const near = (f, ll) => d3.geoDistance(f.c, ll) <= f.r + .002;
const regionCache = new Map();
function regionAt(lon, lat, cc) {
  const k = lon + ',' + lat + cc; if (regionCache.has(k)) return regionCache.get(k);
  const ll = [lon, lat], list = regByCC[cc] || []; let f = list.find(f => near(f, ll) && d3.geoContains(f, ll)) || null;
  if (!f) { let best = .35; list.forEach(r => { const d = d3.geoDistance(r.c, ll); if (d < best) { best = d; f = r; } }); }
  regionCache.set(k, f); return f;
}

// ---------- mapa ----------
const KMAX = 40;
let cv, ctx, mode = 'globe', rot = [-10, -20], gk = 1, dpr = 1, cw = 0, ch = 0, cy = 0, zoomB, curProj;
let dirty = true, raf = 0, lastMove = 0, settled = false, auto = !REDUCE, autoEnd = 0, lastTs = 0;
let lastX = 0, lastY = 0, lastK = 1, flatT, flyAnim = null, vel = [0, 0], inertia = false, lastEvT = 0, flight = null;
function initMap() {
  cv = $('#map'); ctx = cv.getContext('2d'); glOk = initGL(); flatT = d3.zoomIdentity;
  const home = coordsOf(read(HOME, null)); if (home) rot = [-home[0], -clamp(home[1] * .7, -50, 50)];
  zoomB = d3.zoom().scaleExtent([1, KMAX]).on('zoom', onZoom).filter(e => !e.button);
  resize(); new ResizeObserver(resize).observe(cv);
  d3.select(cv).call(zoomB).on('dblclick.zoom', null);
  let downPt = null, moved = 0, fingers = 0, tapT = 0;
  cv.addEventListener('pointerdown', e => { stopAuto(); inertia = false; flyAnim = null; vel = [0, 0]; lastEvT = 0; fingers++; if (fingers === 1) { moved = 0; downPt = [e.offsetX, e.offsetY]; } else moved = 99; });
  cv.addEventListener('pointermove', e => { if (downPt) moved = Math.max(moved, Math.hypot(e.offsetX - downPt[0], e.offsetY - downPt[1])); });
  cv.addEventListener('pointercancel', () => { fingers = 0; downPt = null; });
  cv.addEventListener('pointerup', e => {
    fingers = Math.max(0, fingers - 1); if (!downPt || fingers) return; downPt = null;
    if (moved < 8) {
      const now = performance.now();
      if (now - tapT < 300) { tapT = 0; zoomBy(2.2, [e.offsetX, e.offsetY]); } else { tapT = now; clickAt(e.offsetX, e.offsetY); }
    } else if (!REDUCE && mode === 'globe' && performance.now() - lastEvT < 60 && Math.hypot(...vel) > .02) { inertia = true; kick(); }
  });
  $('#zin').onclick = () => zoomBy(1.8); $('#zout').onclick = () => zoomBy(1 / 1.8);
  $('#zreset').onclick = () => { stopAuto(); if (mode === 'flat') d3.select(cv).transition().duration(350).call(zoomB.transform, flatHome()); else flyTo(-rot[0], -rot[1], 1, 1); };
  $('#mode').onclick = () => setMode(mode === 'globe' ? 'flat' : 'globe');
  autoEnd = performance.now() + 45000; setMode('globe');
}
function zoomBy(f, at) {
  stopAuto();
  if (mode === 'globe') { const p = at && curProj.invert(at); const ok = p && Math.hypot(at[0] - cw / 2, at[1] - cy) < curProj.scale(); flyTo(ok ? p[0] : -rot[0], ok ? p[1] : -rot[1], 1, clamp(gk * f, 1, KMAX), 260); }
  else d3.select(cv).transition().duration(220).call(zoomB.scaleBy, f, at);
}
const stopAuto = () => { auto = false; };
let flatB = null;
function flatBase() {
  if (flatB && flatB.cw === cw && flatB.ch === ch) return flatB.p;
  const sph = { type: 'Sphere' }, p0 = d3.geoNaturalEarth1().fitSize([cw, ch], sph), b = d3.geoPath(p0).bounds(sph);
  const k0 = Math.max(cw / (b[1][0] - b[0][0]), ch / (b[1][1] - b[0][1]));
  const p = d3.geoNaturalEarth1().scale(p0.scale() * k0).translate([cw / 2, ch / 2]);
  flatB = { cw, ch, p, B: d3.geoPath(p).bounds(sph) }; return p;
}
function flatHome() { const h = coordsOf(read(HOME, null)), B = (flatBase(), flatB.B), x = clamp(flatBase()([h ? h[0] : 12, 0])[0], B[0][0] + cw / 2, B[1][0] - cw / 2); return d3.zoomIdentity.translate(cw / 2 - x, 0); }
const ICON = { globe: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.600 2.600 3.900 5.600 3.900 9s-1.300 6.400-3.900 9c-2.600-2.600-3.900-5.600-3.900-9S9.400 5.600 12 3z"/></svg>', flat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4 3 6.500v13.500l6-2.500 6 2.500 6-2.500V4l-6 2.500zM9 4v13.500M15 6.500V20"/></svg>' };
function setMode(m) {
  mode = m; const o = m === 'globe' ? 'flat' : 'globe'; $('#mode').innerHTML = ICON[o]; $('#mode').setAttribute('aria-label', o === 'flat' ? 'Ver mapa plano' : 'Ver globo');
  gk = 1; lastK = 1; lastX = lastY = 0; flyAnim = null; inertia = false;
  zoomB.translateExtent(m === 'flat' ? (flatBase(), flatB.B) : [[-Infinity, -Infinity], [Infinity, Infinity]]);
  d3.select(cv).call(zoomB.transform, m === 'flat' ? flatHome() : d3.zoomIdentity); touch();
}
function resize() {
  const r = cv.getBoundingClientRect(); if (!r.width) return;
  dpr = Math.min(window.devicePixelRatio || 1, 3); cw = r.width; ch = r.height; cy = ch * .475;
  cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
  if (gl) { const g = Math.min(dpr, 2); glc.width = Math.round(cw * g); glc.height = Math.round(ch * g); }
  zoomB.extent([[0, 0], [cw, ch]]); if (mode === 'flat') { flatBase(); zoomB.translateExtent(flatB.B); d3.select(cv).call(zoomB.scaleBy, 1); }
  touch();
}
const globeR = () => Math.min(cw, ch * .8) / 2 * .9 * gk;
function onZoom(e) {
  const t = e.transform;
  if (mode === 'globe') {
    const zoomed = Math.abs(t.k - lastK) > 1e-6, se = e.sourceEvent, multi = se && se.touches && se.touches.length > 1; lastK = gk = t.k;
    if (se && !zoomed && !multi && se.type !== 'wheel') {       // el punto bajo el dedo sigue al dedo
      const f = 1 / RAD / globeR(), d0 = (t.x - lastX) * f / Math.max(.45, Math.cos(rot[1] * RAD)), d1 = -(t.y - lastY) * f, now = performance.now(), dt = Math.max(8, now - (lastEvT || now));
      rot[0] += d0; rot[1] = clamp(rot[1] + d1, -90, 90);
      vel = [d0 / dt * .6 + vel[0] * .4, d1 / dt * .6 + vel[1] * .4]; lastEvT = now;
    }
    lastX = t.x; lastY = t.y;
  }
  flatT = t; document.body.classList.toggle('zoomed', t.k > 1.08); touch();
}
function makeProj() {
  if (mode === 'globe') return d3.geoOrthographic().translate([cw / 2, cy]).scale(globeR()).rotate([rot[0], rot[1]]).clipAngle(90).precision(.6);
  const b = flatBase(), k = flatT.k, t0 = b.translate(); return d3.geoNaturalEarth1().scale(b.scale() * k).translate([t0[0] * k + flatT.x, t0[1] * k + flatT.y]).precision(.6);
}
function flyTo(lon, lat, kMin = 1, kSet, ms = 750) {
  stopAuto(); inertia = false;
  if (mode === 'flat') {
    const b = flatBase()([lon, lat]), k = kSet || Math.max(flatT.k, Math.max(kMin, 2.2));
    d3.select(cv).transition().duration(REDUCE ? 0 : ms).call(zoomB.transform, d3.zoomIdentity.translate(cw / 2 - k * b[0], ch * .42 - k * b[1]).scale(k)); return;
  }
  const from = rot.slice(), k0 = gk, k1 = kSet || Math.max(gk, kMin), dl = ((-lon - from[0]) % 360 + 540) % 360 - 180, t0 = performance.now(), dur = REDUCE ? 1 : ms;
  flyAnim = now => {
    const x = clamp((now - t0) / dur, 0, 1), e = x < .5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
    rot = [from[0] + dl * e, from[1] + (-lat - from[1]) * e]; if (x >= 1) flyAnim = null;
    d3.select(cv).call(zoomB.transform, d3.zoomIdentity.scale(k0 * Math.pow(k1 / k0, e)));
  }; kick();
}
const zoomFor = f => clamp(.55 / Math.max(f.r, .004), 1, 14);
const requestDraw = () => { dirty = true; settled = false; kick(); };
function touch() { lastMove = performance.now(); requestDraw(); }
function kick() { if (!raf) raf = requestAnimationFrame(loop); }
function loop(ts) {                        // solo corre mientras hay algo que mover; en reposo no gasta batería
  raf = 0; const dt = Math.min(50, ts - lastTs); lastTs = ts;
  if (tab !== 'map' || document.hidden || !zoomB) return;
  if (flyAnim) flyAnim(ts);
  if (inertia) { rot[0] += vel[0] * dt; rot[1] = clamp(rot[1] + vel[1] * dt, -90, 90); const dk = Math.pow(.02, dt / 1000); vel[0] *= dk; vel[1] *= dk; if (Math.hypot(...vel) < .003) inertia = false; touch(); }
  if (auto && ts > autoEnd) auto = false;
  const spin = auto && mode === 'globe' && !dlg.open && !selCountry; if (spin) { rot[0] += dt * .005; touch(); }
  if (flight) touch();
  if (dirty) { dirty = false; const moving = performance.now() - lastMove < 120; draw(ts, moving); settled = !moving; }
  if (!settled || fade < 1) dirty = true;
  if (dirty || flyAnim || inertia || spin || flight) kick();
}

// ---------- imagen satelital (WebGL2) ----------
let glc, gl, glU = {}, glOk = false, texReady = false, texName = null, glTex = null, texW = 1024;
const VS = `#version 300 es
in vec2 a;void main(){gl_Position=vec4(a,0.,1.);}`;
const FS = `#version 300 es
precision highp float;
uniform vec2 uRes,uC; uniform float uS,uMode,uNight,uPx,uTW,uFlat; uniform mat3 uM; uniform sampler2D uTex; out vec4 o;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
void main(){
  vec2 p=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y);
  float lon=0.,lat=0.,rim=0.,lit=1.,r=2.,lod=log2(uTW/(6.2831853*uS)); bool inside=false;
  if(uMode<.5){
    vec2 n=(p-uC)/uS; n.y=-n.y; float r2=dot(n,n); r=sqrt(r2);
    if(r2<=1.){ inside=true; vec3 v=vec3(n,sqrt(1.-r2)); vec3 w=uM*v; lat=asin(clamp(w.y,-1.,1.)); lon=atan(w.x,w.z); rim=pow(1.-v.z,4.); lit=dot(v,normalize(vec3(-.45,.5,.75))); lod+=.5*log2(1./max(v.z,.1)); }
  } else {
    float x=(p.x-uC.x)/uS, y=(uC.y-p.y)/uS, f=clamp(y/1.007226,-1.5708,1.5708),q,q4;
    for(int i=0;i<5;i++){ q=f*f; q4=q*q;
      f=clamp(f-(f*(1.007226+q*(.015085+q4*(-.044475+.028874*q-.005916*q4)))-y)/(1.007226+.045255*q-.311325*q4*q+.259866*q4*q4-.065076*q4*q4*q),-1.5708,1.5708); }
    q=f*f; q4=q*q; float yy=f*(1.007226+q*(.015085+q4*(-.044475+.028874*q-.005916*q4)));
    lon=x/(.8707-.131979*q+q4*(-.013791+q4*(.003971*q-.001529*q4))); lat=f;
    inside=abs(yy-y)<.002 && abs(lon)<=3.14159265;
  }
  vec3 col;
  if(inside){
    col=textureLod(uTex,vec2(lon/6.2831853+.5,.5-lat/3.14159265),max(lod,0.)).rgb;
    float g=dot(col,vec3(.299,.587,.114)), sea=smoothstep(.0,.10,col.b-max(col.r,col.g*.92));
    if(uNight>.5){ float warm=smoothstep(.0,.10,col.r-col.b*.72); vec3 base=mix(vec3(g),col,.3)*vec3(.95,1.15,1.5)+vec3(.012,.02,.036); col=mix(base,col*2.1,warm); }
    else { col=mix(vec3(g),col,.78); col=mix(col*.98,mix(vec3(.035,.085,.16),col*vec3(.55,.62,.7),.38),sea); }
    col=mix(col,vec3(.047,.086,.145),uFlat);
    if(uMode<.5) col=col*mix(mix(.42,1.08,smoothstep(-.35,.85,lit)),1.,uFlat)+rim*vec3(.30,.48,.85)*.28;
  }
  if(!inside||(uMode<.5&&r>.995)){
    vec3 bg=mix(vec3(.018,.027,.047),vec3(.027,.043,.075),p.y/uRes.y);
    vec2 c=floor(p/(26.*uPx)),d=p/(26.*uPx)-c-.5-.8*(vec2(h(c),h(c+3.))-.5); float s=h(c+9.);
    float star=smoothstep(.052*s+.012,0.,length(d))*step(.72,h(c+5.))*(.12+.38*h(c+7.));
    float glow=uMode<.5?pow(max(0.,1.-(r-1.)/.11),3.):0.;
    vec3 sky=bg+star*vec3(.85,.92,1.)*(1.-glow)+glow*vec3(.26,.44,.78)*.42;
    col=inside?mix(col,sky,clamp((r-1.)*uS+1.,0.,1.)):sky;
  }
  o=vec4(col,1.);
}`;
function initGL() {
  glc = $('#gl'); gl = glc.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'low-power' }); if (!gl) return false;
  glc.addEventListener('webglcontextlost', e => { e.preventDefault(); glOk = texReady = false; requestDraw(); });
  glc.addEventListener('webglcontextrestored', () => { glOk = setupGL(); requestDraw(); });
  return setupGL();
}
function setupGL() {
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  try {
    const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return false;
    gl.useProgram(pr); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    ['uRes', 'uC', 'uS', 'uMode', 'uNight', 'uPx', 'uTW', 'uFlat', 'uM', 'uTex'].forEach(n => glU[n] = gl.getUniformLocation(pr, n));
    glTex = gl.createTexture(); texName = null; loadEarth(); return true;
  } catch (e) { console.warn('Mapa sin imagen de satélite:', e.message); return false; }
}
function loadEarth() {                     // primero una versión de 45 KB y encima la buena
  if (!gl) return; const name = DARK.matches ? 'night' : 'day'; if (texName === name) return; texName = name; let best = 0;
  ['-lo', ''].forEach((s, i) => {
    const img = new Image();
    img.onload = async () => {
      try { await img.decode(); } catch (e) {}
      if (texName !== name || best > i || gl.isContextLost()) return; best = i + 1;
      gl.bindTexture(gl.TEXTURE_2D, glTex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D); texW = img.width;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      texReady = true; requestDraw();
    };
    img.src = `data/earth-${name}${s}.webp?${V}`;
  });
}
function basis() { const l = -rot[0] * RAD, z = vec(-rot[0], -rot[1]), x = [Math.cos(l), 0, -Math.sin(l)]; return [x, [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]], z]; }
const flatness = zk => { const x = clamp((zk - 2.2) / 3.6, 0, 1); return x * x * (3 - 2 * x); };   // al acercar, la foto deja paso a un mapa nítido
function drawGL(proj, globe, B, zk) {
  const c = proj.translate(), g = glc.width / cw;
  gl.viewport(0, 0, glc.width, glc.height); gl.uniform2f(glU.uRes, glc.width, glc.height); gl.uniform2f(glU.uC, c[0] * g, c[1] * g); gl.uniform1f(glU.uS, proj.scale() * g);
  gl.uniform1f(glU.uMode, globe ? 0 : 1); gl.uniform1f(glU.uNight, texName === 'night' ? 1 : 0); gl.uniform1f(glU.uPx, g); gl.uniform1f(glU.uTW, texW); gl.uniform1f(glU.uFlat, flatness(zk));
  if (globe) gl.uniformMatrix3fv(glU.uM, false, new Float32Array(B.flat()));
  gl.bindTexture(gl.TEXTURE_2D, glTex); gl.uniform1i(glU.uTex, 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}
const DARK = matchMedia('(prefers-color-scheme: dark)'); DARK.addEventListener('change', () => { loadEarth(); requestDraw(); });

// ---------- trazado rápido ----------
// Cada contorno guarda sus puntos ya convertidos (vector 3D y plano de Natural Earth): dibujar es solo multiplicar.
const raw = (l, f) => { const q = f * f, p = q * q; return [l * (.8707 - .131979 * q + p * (-.013791 + p * (.003971 * q - .001529 * p))), f * (1.007226 + q * (.015085 + p * (-.044475 + .028874 * q - .005916 * p)))]; };
function rings(f) {
  if (f.q) return f.q; const g = f.geometry || f, out = [], add = c => { const d = new Float32Array(c.length * 5); c.forEach((p, i) => { d.set(vec(p[0], p[1]), i * 5); d.set(raw(p[0] * RAD, p[1] * RAD), i * 5 + 3); }); out.push(d); };
  if (g.type === 'Polygon') g.coordinates.forEach(add); else if (g.type === 'MultiPolygon') g.coordinates.forEach(p => p.forEach(add)); else add(g.coordinates);
  f.q = out; f.open = g.type === 'LineString'; return out;
}
function tracer(proj, B, moving) {
  const [ox, oy] = proj.translate(), R = proj.scale(), min = moving ? 1.6 : .45;
  if (!B) return f => { for (const d of rings(f)) { let lx = 1e9, ly = 0; const n = d.length; for (let i = 0; i < n; i += 5) { const x = ox + R * d[i + 3], y = oy - R * d[i + 4], dx = x - lx, dy = y - ly; if (i === 0) ctx.moveTo(x, y); else if (dx * dx + dy * dy < min && i < n - 5) continue; else ctx.lineTo(x, y); lx = x; ly = y; } if (!f.open) ctx.closePath(); } };
  const [X, Y, Z] = B;
  return f => {
    for (const d of rings(f)) {
      const n = d.length; let lx = 1e9, ly = 0, pen = false;
      if (!f.open) { let front = false; for (let i = 0; i < n && !front; i += 5) front = d[i] * Z[0] + d[i + 1] * Z[1] + d[i + 2] * Z[2] > 0; if (!front) continue; }
      for (let i = 0; i < n; i += 5) {
        const a = d[i], b = d[i + 1], c = d[i + 2]; let u = a * X[0] + b * X[1] + c * X[2], v = a * Y[0] + b * Y[1] + c * Y[2];
        if (a * Z[0] + b * Z[1] + c * Z[2] < 0) { if (f.open) { pen = false; continue; } const h = Math.hypot(u, v) || 1; u /= h; v /= h; }   // detrás del horizonte: se pega al borde
        const x = ox + R * u, y = oy - R * v, dx = x - lx, dy = y - ly;
        if (!pen) { ctx.moveTo(x, y); pen = true; } else if (dx * dx + dy * dy < min && i < n - 5) continue; else ctx.lineTo(x, y); lx = x; ly = y;
      }
      if (!f.open) ctx.closePath();
    }
  };
}

// ---------- dibujo ----------
let labels = [], fadeT = -1e9, fade = 1;
function draw(ts, moving) {
  fade = REDUCE ? 1 : clamp((performance.now() - fadeT) / 450, 0, 1);
  const globe = mode === 'globe', proj = curProj = makeProj(), path = d3.geoPath(proj, ctx), R = proj.scale(), zk = globe ? gk : flatT.k, img = glOk && texReady;
  const B = globe ? basis() : null, zc = B && B[2], half = Math.hypot(cw / 2, Math.max(cy, ch - cy)), vis = globe ? (R > half ? Math.asin(half / R) : Math.PI / 2) : 0;
  const seen = globe ? f => { const a = vis + f.r; return a >= Math.PI || f.v[0] * zc[0] + f.v[1] * zc[1] + f.v[2] * zc[2] > Math.cos(a); }
    : f => { if (f.r > .6 || Math.abs(f.c[0]) + f.r / RAD > 178) return true; const p = proj(f.c), q = f.r * R * 1.25, qx = q / Math.max(.2, Math.cos(Math.min(1.4, Math.abs(f.c[1] * RAD) + f.r))); return p[0] > -qx && p[0] < cw + qx && p[1] > -q && p[1] < ch + q; };
  const front = globe ? c => { const v = vec(c[0], c[1]); return v[0] * zc[0] + v[1] * zc[1] + v[2] * zc[2] > .02; } : () => true;
  const pen = tracer(proj, B, moving), trace = list => { ctx.beginPath(); for (const f of list) if (seen(f)) pen(f); };
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, cw, ch); ctx.lineJoin = 'round';

  const feats = feats50.length ? feats50 : feats110, lines = feats50.length ? lines50 : lines110;
  const fl = img ? flatness(zk) : 1;
  if (img) drawGL(proj, globe, B, zk);
  else { ctx.fillStyle = '#060B14'; ctx.fillRect(0, 0, cw, ch); ctx.beginPath(); path({ type: 'Sphere' }); ctx.fillStyle = '#0C1625'; ctx.fill(); }
  if (fl > .01) { trace(feats.concat(ice)); ctx.fillStyle = `rgba(38,54,74,${fl})`; ctx.fill(); }
  const reg = level === 'region' && regFeats.length;
  const hot = feats.filter(f => D.visited.has(f.cc));
  const paint = (list, k = 1) => { trace(list); ctx.fillStyle = `rgba(255,107,44,${(.6 + .28 * fl) * k * fade})`; ctx.fill(); ctx.strokeStyle = `rgba(255,196,160,${.75 * k})`; ctx.lineWidth = .7; ctx.stroke(); };
  trace(lines); ctx.strokeStyle = `rgba(255,255,255,${.2 + .1 * fl})`; ctx.lineWidth = .6; ctx.stroke();
  if (reg) {
    const pale = hot.filter(f => !D.regCC.has(f.cc)), some = hot.filter(f => D.regCC.has(f.cc));
    trace(some); ctx.fillStyle = 'rgba(255,107,44,.14)'; ctx.fill(); if (pale.length) paint(pale, .38);
    ctx.beginPath(); for (const l of regLines) if ((zk >= 5 || D.visited.has(l.cc) || l.cc === selCountry) && seen(l)) pen(l); ctx.strokeStyle = 'rgba(255,255,255,.2)'; ctx.lineWidth = .5; ctx.stroke();
    paint([...D.regions].map(r => regById.get(r)).filter(Boolean));
  } else paint(hot);
  const sel = reg && selRegion ? [regById.get(selRegion)].filter(Boolean) : selCountry ? feats.filter(f => f.cc === selCountry) : [];
  if (sel.length) { trace(sel); ctx.fillStyle = 'rgba(255,255,255,.1)'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4; ctx.stroke(); }

  // rutas
  const place = w => { const x = B[0][0] * w[0] + B[0][1] * w[1] + B[0][2] * w[2], y = B[1][0] * w[0] + B[1][1] * w[1] + B[1][2] * w[2], z = zc[0] * w[0] + zc[1] * w[1] + zc[2] * w[2], a = w[3]; return [cw / 2 + R * a * x, cy - R * a * y, z > 0 || Math.hypot(x, y) * a > 1]; };
  const route = (r, n = 48) => { if (!globe) { path({ type: 'LineString', coordinates: n < 48 ? [r.a, d3.geoInterpolate(r.a, r.b)(n / 48)] : [r.a, r.b] }); return; } let on = false; for (let i = 0; i <= n; i++) { const p = place(r.pts[i]); if (p[2]) { on ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); } on = p[2]; } };
  ctx.lineCap = 'round';
  for (const f of [false, true]) { ctx.beginPath(); D.routes.forEach(r => { if (r.fut === f && !(flight && flight.r === r)) route(r); }); ctx.strokeStyle = f ? 'rgba(255,255,255,.4)' : 'rgba(255,255,255,.55)'; ctx.lineWidth = 1; ctx.setLineDash(f ? [1.5, 5] : []); ctx.stroke(); } ctx.setLineDash([]);

  // puntos
  const rad = clamp(1.9 + Math.sqrt(zk) * .5, 2.4, 4), dot = (c, fill, ring, s = 1) => { if (!front(c)) return; const p = proj(c); ctx.beginPath(); ctx.arc(p[0], p[1], rad * s + 1.5, 0, 7); ctx.fillStyle = ring; ctx.fill(); ctx.beginPath(); ctx.arc(p[0], p[1], rad * s, 0, 7); ctx.fillStyle = fill; ctx.fill(); };
  if (!reg) D.dots.forEach(c => dot(c, '#FF6B2C', 'rgba(255,214,190,.9)', .8));
  D.origins.forEach(o => dot(o.c, '#0C1828', 'rgba(255,255,255,.85)', .6)); D.pins.forEach(p => p.fut ? dot(p.c, '#0C1828', '#fff', .8) : dot(p.c, '#fff', 'rgba(8,16,28,.55)', .9));

  // nombres: se eligen en reposo y durante el gesto solo se mueven
  if (!moving) labels = pickLabels(proj, seen, front, zk, R, rad);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(6,12,22,.5)';
  for (const l of labels) { if (!front(l.c)) continue; const p = proj(l.c); ctx.font = l.font; ctx.fillStyle = l.fill; ctx.strokeText(l.t, p[0], p[1] + l.dy); ctx.fillText(l.t, p[0], p[1] + l.dy); }

  if (flight) {                            // el avión recorre la ruta recién guardada
    const x = clamp((ts - flight.t0) / 1700, 0, 1), n = Math.floor(x * 48), r = flight.r, at = i => globe ? place(r.pts[clamp(i, 0, 48)]) : proj(d3.geoInterpolate(r.a, r.b)(clamp(i, 0, 48) / 48));
    ctx.beginPath(); route(r, n); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.6; ctx.stroke();
    const p = at(n), q = at(n + 1), o = n >= 48 ? at(47) : p, e = n >= 48 ? p : q;
    if (x >= 1) flight = null; else { ctx.save(); ctx.translate(p[0] + (q[0] - p[0]) * (x * 48 - n), p[1] + (q[1] - p[1]) * (x * 48 - n)); ctx.rotate(Math.atan2(e[1] - o[1], e[0] - o[0]) + Math.PI / 2); ctx.scale(1.1, 1.1); ctx.translate(-11.5, -12); ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 6; ctx.fill(PLANE2D); ctx.restore(); }
  }
}
const PLANEP = 'M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z', PLANE2D = new Path2D(PLANEP);
let topCities = [];
function pickLabels(proj, seen, front, zk, R, rad) {
  const boxes = [], out = [];
  const tryAdd = (t, c, size, w, fill, dy) => {
    if (!front(c)) return; const p = proj(c); if (p[0] < 8 || p[0] > cw - 8 || p[1] < 96 || p[1] > ch - 90) return;
    ctx.font = `${w} ${size}px Plex, system-ui, sans-serif`; const hw = ctx.measureText(t).width / 2 + 5, b = [p[0] - hw, p[1] + dy - size * .7, p[0] + hw, p[1] + dy + size * .7];
    if (boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) return;
    boxes.push(b); out.push({ t, c, dy, fill, font: ctx.font });
  };
  if (zk >= 1.5) D.pins.concat(D.origins).forEach(p => tryAdd(p.name, p.c, 12, 600, '#fff', -rad - 11));
  if (zk >= 1.9) feats50.filter(f => f.cc && seen(f) && f.r * R > 26).sort((a, b) => b.r - a.r).slice(0, 60).forEach(f => tryAdd(cname(f.cc), f.ctr ||= d3.geoCentroid(mainland(f)), 12, 500, D.visited.has(f.cc) ? '#fff' : 'rgba(255,255,255,.66)', 0));
  if (zk >= 5) { const min = zk > 16 ? 6e4 : zk > 9 ? 25e4 : 8e5; let n = 0; for (const c of topCities) { if (c[4] < min || n > 45) break; const ll = [c[3], c[2]]; if (!front(ll)) continue; const k = out.length; tryAdd(c[0], ll, 11, 400, 'rgba(255,255,255,.55)', 0); if (out.length > k) n++; } }
  return out;
}
function clickAt(x, y) {
  const hide = c => mode === 'globe' && d3.geoDistance([-rot[0], -rot[1]], c) > Math.PI / 2;
  let hit = null, best = 20; D.pins.forEach(p => { if (hide(p.c)) return; const q = curProj(p.c), d = Math.hypot(q[0] - x, q[1] - y); if (d < best) { best = d; hit = p; } });
  if (hit) return showCity(hit.t);
  const off = mode === 'globe' && Math.hypot(x - cw / 2, y - cy) > curProj.scale(), ll = off ? null : curProj.invert([x, y]);
  let f = ll && (feats50.length ? feats50 : feats110).find(f => f.cc && near(f, ll) && d3.geoContains(f, ll));
  if (!f && ll) { let b = 16; feats50.forEach(s => { if (s.cc && s.r < .03 && !hide(s.c)) { const q = curProj(s.c), d = Math.hypot(q[0] - x, q[1] - y); if (d < b) { b = d; f = s; } } }); }   // islas y microestados
  if (!f) return clearSel();
  if (level === 'region' && regByCC[f.cc]) { const r = regByCC[f.cc].find(r => near(r, ll) && d3.geoContains(r, ll)); if (r) return pickRegion(r); }
  pickCountry(f.cc, true);
}

// ---------- estadísticas ----------
const TIERS = [[0, 'Turista'], [3, 'Viajero'], [10, 'Aventurero'], [20, 'Explorador'], [40, 'Globetrotter'], [80, 'Leyenda']];
const tierOf = c => TIERS.reduce((b, t, i) => c >= t[0] ? i : b, 0);
const CONT = [['EU', 'Europa'], ['NA', 'N. y Centroamérica'], ['SA', 'Sudamérica'], ['AS', 'Asia'], ['AF', 'África'], ['OC', 'Oceanía']];
function stats() {
  const c = D.visited.size, sov = [...D.visited].filter(cc => cont[cc]?.[2] === '1'), ci = D.pins.filter(p => !p.fut).length, reg = regFeats.length ? nf.format(D.regions.size) : '…';
  const ti = tierOf(c), nxt = TIERS[ti + 1], pct = nxt ? (c - TIERS[ti][0]) / (nxt[0] - TIERS[ti][0]) * 100 : 100, w = sov.length / 195 * 100;
  const wTxt = w && w < 10 ? w.toFixed(1).replace('.', ',') : Math.round(w), laps = D.km / 40075;
  const inReg = level === 'region';
  $('#chips').innerHTML = `<b>${inReg ? reg : c}</b><span>${inReg ? (D.regions.size === 1 ? 'región' : 'regiones') + ` en ${pl(D.regCC.size, 'país', 'países')}` : (c === 1 ? 'país' : 'países') + ` · ${wTxt} % del mundo`}</span>`;
  $('#stats').innerHTML = tab === 'countries'
    ? `<div class="mtop"><div class="tier">${wTxt} %</div><div class="miles">${sov.length} de 195 países</div></div><div class="tbar"><i style="width:${w}%"></i></div>`
    : `<div class="mtop"><div class="tier">${TIERS[ti][1]}</div><div class="miles">${kmFmt(D.km)}</div></div>
      <div class="tbar"><i style="width:${pct}%"></i></div>
      <div class="tmeta"><span>${nxt ? `${pl(nxt[0] - c, 'país', 'países')} más para ${nxt[1]}` : 'Nivel máximo'}</span><span>${laps >= .1 ? laps.toFixed(1).replace('.', ',') + ' vueltas al mundo' : ''}</span></div>
      <div class="kpis"><div><b>${c}</b><small>Países</small></div><div><b>${reg}</b><small>Regiones</small></div><div><b>${ci}</b><small>Ciudades</small></div><div><b>${D.past.length}</b><small>Viajes</small></div></div>`;
}

// ---------- listas ----------
const PLANE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PLANEP}"/></svg>`;
const EMPTY = `<div class="empty">${PLANE}<b>Tu primer viaje</b><p>Añade a dónde fuiste y cuándo. Si no recuerdas el día, basta con el año.</p><button class="btn" data-new>Añadir viaje</button></div>`;
function renderList() {
  if (tab === 'map') return; const el = $('#list'); openSwipe = null;
  if (tab === 'trips') {
    if (!trips.length) { el.innerHTML = EMPTY; return; }
    const fut = trips.filter(isFuture).sort((a, b) => tdate(a).localeCompare(tdate(b))), past = [...D.past].sort((a, b) => !tdate(a) - !tdate(b) || tdate(b).localeCompare(tdate(a)));
    let last = null;
    el.innerHTML = fut.concat(past).map(t => {
      const f = isFuture(t), y = f ? 'Próximos' : tdate(t).slice(0, 4) || 'Sin fecha', head = y !== last ? `<h2 class="year">${y}</h2>` : ''; last = y; const km = tripKm(t);
      return `${head}<div class="swipe"><button class="del-act" data-del="${esc(t.id)}" tabindex="-1" aria-hidden="true">Eliminar</button><button class="pass${f ? ' fut' : ''}" data-id="${esc(t.id)}"><span class="ribbon"><span>${esc(cname(t.cc))}</span><span>${t.round ? 'Ida y vuelta' : 'Solo ida'}</span></span>
        <span class="route"><span><span class="code">${t.orig ? code3(t.orig) : '···'}</span><span class="nm">${t.orig ? esc(pname(t.orig)) : 'Añade el origen'}</span></span><span class="flightline">${PLANE}<em>${km != null ? kmFmt(km) : ''}</em></span><span class="r"><span class="code">${code3(t)}</span><span class="nm">${esc(pname(t))}</span></span></span>
        <span class="perf"></span>
        <span class="stub">${t.from?.length === 4 ? `<span class="w2"><small>Año</small><b>${esc(t.from)}</b></span>` : `<span><small>Salida</small><b>${shortD(t.from)}</b></span><span><small>Regreso</small><b>${shortD(t.to)}</b></span>`}<span><small>Noches</small><b>${nights(t)}</b></span></span>${t.note ? `<span class="note">${esc(t.note)}</span>` : ''}</button></div>`;
    }).join(''); return;
  }
  const by = {}; [...D.visited].forEach(cc => by[cc] = []); D.past.forEach(t => by[t.cc].push(t));
  if (!D.visited.size) { el.innerHTML = EMPTY; return; }
  el.innerHTML = [...CONT, ['', 'Otros']].map(([k, n]) => {
    const L = Object.entries(by).filter(([cc]) => (CONT.some(c => c[0] === cont[cc]?.slice(0, 2)) ? cont[cc].slice(0, 2) : '') === k).sort((a, b) => cname(a[0]).localeCompare(cname(b[0]), 'es')); if (!L.length) return '';
    const all = Object.values(cont).filter(x => x === k + '1').length, v = L.filter(([cc]) => cont[cc]?.[2] === '1').length;
    return `<h2 class="year">${n}${k ? `<span>${v} de ${all}</span>` : ''}</h2><div class="rows">` + L.map(([cc, ts]) => {
      const cs = [...new Set(ts.filter(t => t.kind === 'city').map(pname))], rs = manualRegions.filter(r => r.cc === cc).length, y = ts.map(t => tdate(t).slice(0, 4)).filter(Boolean).sort().at(-1);
      return `<button class="tile" data-cc="${esc(cc)}"><span class="n">${esc(cname(cc))}</span><span class="t">${y || ''}</span><span class="s">${cs.length ? esc(cs.join(', ')) : ts.length ? pl(ts.length, 'viaje', 'viajes') : rs ? pl(rs, 'región marcada', 'regiones marcadas') : 'Marcado a mano'}</span></button>`;
    }).join('') + '</div>';
  }).join('');
}
function backupNote() {
  const b = read(BKEY, 0), days = Math.floor((Date.now() - b) / 864e5), ios = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone;
  $('#backup').innerHTML = 'Tus viajes se guardan solo en este dispositivo. ' + (b ? `Última copia: ${days ? `hace ${pl(days, 'día', 'días')}` : 'hoy'}.` : '<b>Aún no has exportado ninguna copia.</b>') + (ios ? '<br>Si la añades a la pantalla de inicio, empieza vacía: exporta aquí e importa allí.' : '');
}
function refresh() { derive(); stats(); renderList(); backupNote(); requestDraw(); }

// ---------- tarjeta sobre el mapa ----------
function setInfo(title, sub, btns) {
  const el = $('#info'); el.innerHTML = title ? `<div class="it"><div><strong>${title}</strong><span>${sub}</span></div><button class="x" aria-label="Cerrar">✕</button></div>` : sub;
  document.body.classList.toggle('sel', !!title); el.hidden = !title && !sub; if (!title) return; el.querySelector('.x').onclick = clearSel;
  const d = document.createElement('div'); d.className = 'btns'; btns.forEach(([l, f, alt]) => { const b = document.createElement('button'); b.className = alt ? 'btn alt' : 'btn'; b.textContent = l; b.onclick = f; d.appendChild(b); }); el.appendChild(d);
}
const hint = () => setInfo(null, level === 'region' && !D.regions.size ? 'Toca una región para marcarla' : !D.visited.size ? 'Toca un país para marcarlo' : '');
function clearSel() { selCountry = selRegion = null; hint(); requestDraw(); }
const addTo = p => ['Añadir viaje', () => openDialog(null, p)];
const lastOf = ts => { const y = ts.map(t => tdate(t).slice(0, 4)).filter(Boolean).sort().at(-1); return pl(ts.length, 'viaje', 'viajes') + (y ? ` · ${ts.length > 1 ? 'último en ' : ''}${y}` : ''); };
const seeTrips = cc => ['Ver viajes', () => { setTab('trips'); const t = D.past.filter(t => t.cc === cc).sort((a, b) => tdate(b).localeCompare(tdate(a)))[0], el = t && document.querySelector(`.pass[data-id="${CSS.escape(t.id)}"]`); if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('ping'); } }, true];
function pickCountry(cc, fromMap) {
  selCountry = cc; selRegion = null; requestDraw(); const f = featOf(cc);
  if (f && !fromMap) { const c = coordsOf({ cc }); flyTo(c[0], c[1], zoomFor(f)); }
  const ts = D.past.filter(t => t.cc === cc), man = manualCountries.includes(cc), pre = { kind: 'country', cc };
  if (ts.length) setInfo(esc(cname(cc)), lastOf(ts), [addTo(pre), seeTrips(cc)]);
  else if (D.visited.has(cc)) setInfo(esc(cname(cc)), man ? 'Visitado, marcado a mano' : 'Visitado, por tus regiones', [addTo(pre)].concat(man ? [['Quitar marca', () => toggleCountry(cc), true]] : []));
  else setInfo(esc(cname(cc)), 'Sin visitar', [['Ya estuve', () => toggleCountry(cc)], [...addTo(pre), true]]);
}
function toggleCountry(cc) {
  const c0 = D.visited.size, on = !manualCountries.includes(cc); manualCountries = on ? [...manualCountries, cc] : manualCountries.filter(x => x !== cc);
  write(CKEY, manualCountries); if (on) fadeT = performance.now(); refresh(); pickCountry(cc, true); if (on) cheer(c0);
}
function pickRegion(r) {
  selRegion = r.rid; selCountry = r.cc; requestDraw();
  const man = manualRegions.some(m => m.rid === r.rid), on = D.regions.has(r.rid), t = esc(rname(r)), n = regByCC[r.cc].filter(f => D.regions.has(f.rid)).length, s = `${esc(cname(r.cc))} · ${n} de ${pl(regByCC[r.cc].length, 'región', 'regiones')}`, add = addTo({ kind: 'country', cc: r.cc });
  if (man) setInfo(t, s, [add, ['Quitar marca', () => toggleRegion(r), true]]);
  else if (on) setInfo(t, s, [add, seeTrips(r.cc)]);
  else setInfo(t, s, [['Ya estuve', () => toggleRegion(r)], [...add, true]]);
}
function toggleRegion(r) {
  const c0 = D.visited.size, i = manualRegions.findIndex(m => m.rid === r.rid);
  if (i >= 0) manualRegions.splice(i, 1); else manualRegions.push({ rid: r.rid, name: r.properties.name, cc: r.cc });
  write(RKEY, manualRegions); refresh(); pickRegion(r); if (i < 0) cheer(c0);
}
function cheer(c0) { const c = D.visited.size; if (c <= c0) return false; toast(tierOf(c) > tierOf(c0) ? `¡Subiste a ${TIERS[tierOf(c)][1]}! Ya son ${c} países` : `País nuevo. Llevas ${c}`); return true; }
function setLevel(l) { level = l; stats(); $('#lv-country').setAttribute('aria-pressed', l === 'country'); $('#lv-region').setAttribute('aria-pressed', l === 'region'); clearSel(); }
function showCity(t) {
  selCountry = t.cc; selRegion = null; const c = coordsOf(t); flyTo(c[0], c[1], 1.6); requestDraw(); const k = pkey(t), ts = trips.filter(x => x.kind === 'city' && pkey(x) === k);
  setInfo(esc(pname(t)), esc(cname(t.cc)) + ' · ' + (ts.every(isFuture) ? 'próximo viaje' : lastOf(ts)), [ts.length === 1 ? ['Ver viaje', () => openDialog(ts[0].id)] : ['Añadir otro', () => openDialog(null, place(t))], ts.length === 1 ? ['Añadir otro', () => openDialog(null, place(t)), true] : seeTrips(t.cc)]);
}

// ---------- formulario ----------
const dlg = $('#dlg'); let editingId = null, touched = false, yearMode = false;
const place = s => s ? { kind: s.kind === 'country' ? 'country' : 'city', name: s.name || cname(s.cc), cc: s.cc, lat: s.lat, lon: s.lon } : null;
function search(q) {
  const n = norm(q); if (n.length < 2) return []; const out = [], cs = [];
  countryList.forEach(c => { if (c.key.startsWith(n) || (n.length > 2 && c.key.includes(' ' + n))) out.push({ kind: 'country', name: c.name, cc: c.cc }); });
  for (let i = 0; i < cities.length; i++) { const k = cityKeys[i], s = k.indexOf('|' + n + '|') >= 0 ? 3 : k.startsWith('|' + n) ? 2 : k.indexOf('|' + n) >= 0 ? 1.9 : n.length > 2 && k.indexOf(' ' + n) >= 0 ? 1 : 0; if (s) cs.push([s, cities[i]]); }
  cs.sort((a, b) => b[0] - a[0] || b[1][4] - a[1][4]);
  return out.slice(0, 3).concat(cs.slice(0, 7).map(([, c]) => ({ kind: 'city', name: c[0], cc: c[1], lat: c[2], lon: c[3], sub: regFeats.length ? regionAt(c[3], c[2], c[1]) : null })));
}
function recents() { const m = new Map(); [...trips].reverse().forEach(t => [t.orig, t].forEach(p => { if (p && p.kind !== 'country' && !m.has(pkey(p))) m.set(pkey(p), { ...place(p), name: pname(p) }); })); return [...m.values()].slice(0, 4); }
function makePicker(qId, resId, chipId, next) {
  const q = $('#' + qId), res = $('#' + resId), chip = $('#' + chipId); let val = null;
  const hide = () => { res.hidden = true; res.innerHTML = ''; };
  const set = s => { val = s; q.value = ''; hide(); chip.hidden = !s; q.hidden = !!s; if (s) { chip.innerHTML = `<button type="button" class="pick"><span>${esc(pname(s))}</span></button>`; chip.firstChild.onclick = () => { set(null); q.focus(); }; } preview(); };
  const show = () => {
    const typed = norm(q.value).length > 1, r = typed ? search(q.value) : recents(); if (!r.length && !typed) return hide();
    res.innerHTML = r.length ? r.map((x, i) => `<li><button type="button" data-i="${i}"><span>${esc(x.name)}</span><small>${x.kind === 'city' ? esc((x.sub && rname(x.sub) !== x.name ? rname(x.sub) + ', ' : '') + cname(x.cc)) : 'País'}</small></button></li>`).join('') : `<li class="none">${cities.length ? 'Sin resultados. Prueba con la ciudad grande más cercana.' : 'Cargando ciudades…'}</li>`;
    res.hidden = false; res.onclick = ev => { const b = ev.target.closest('button'); if (!b) return; touched = true; set(r[+b.dataset.i]); next(); };
  };
  q.addEventListener('input', show); q.addEventListener('focus', show);
  q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); res.querySelector('button')?.click(); } });
  return { get: () => val, set, hide, focus: () => q.focus() };
}
const destP = makePicker('q', 'res', 'chip', () => { if (!origP.get()) origP.focus(); });
const origP = makePicker('qo', 'reso', 'chipo', () => { if (!destP.get()) destP.focus(); });
function preview() { if (typeof origP === 'undefined') return; const a = destP.get(), b = origP.get(), k = a && b ? tripKm({ ...a, orig: b, round: $('#round').checked }) : null; $('#kmprev').textContent = k ? kmFmt(k) : ''; }
function setYearMode(y) { yearMode = y; $('#d-exact').setAttribute('aria-pressed', !y); $('#d-year').setAttribute('aria-pressed', y); document.querySelectorAll('.dx').forEach(e => e.hidden = y); $('.dy').hidden = !y; }
$('#d-exact').onclick = () => { touched = true; setYearMode(false); };
$('#d-year').onclick = () => { touched = true; if (!yearMode && $('#from').value) $('#yr').value = $('#from').value.slice(0, 4); setYearMode(true); $('#yr').focus(); };
$('#from').addEventListener('change', () => { $('#to').min = $('#from').value || '1900-01-01'; });
$('#round').addEventListener('change', preview);
function openDialog(id, preset) {
  editingId = id || null; const t = id ? trips.find(x => x.id === id) : null; $('#err').textContent = '';
  $('#dlgtitle').textContent = t ? 'Editar viaje' : 'Nuevo viaje'; $('#del').hidden = !t;
  $('#round').checked = t ? !!t.round : true; destP.set(place(t || preset)); origP.set(place(t ? t.orig : read(HOME, null)));
  const y = t?.from?.length === 4; setYearMode(y); $('#yr').value = y ? t.from : ''; $('#from').value = y ? '' : t?.from || ''; $('#to').value = t?.to || ''; $('#to').min = $('#from').value || '1900-01-01'; $('#note').value = t?.note || '';
  touched = false; dlg.style.transform = ''; dlg.showModal(); dlg.scrollTop = 0;
  if (!t) { if (!destP.get()) destP.focus(); else if (!origP.get()) origP.focus(); else dlg.focus(); }
}
const closeDlg = () => {
  if (!dlg.open || dlg.classList.contains('out')) return; document.activeElement?.blur(); if (REDUCE) return dlg.close();
  dlg.classList.add('out'); dlg.style.transform = 'translateY(100%)'; setTimeout(() => { dlg.close(); dlg.classList.remove('out'); dlg.style.transform = ''; kick(); }, 240);
};
dlg.addEventListener('close', kick); dlg.addEventListener('input', () => { touched = true; });
$('#cancel').onclick = closeDlg;
$('#del').onclick = () => { const id = editingId; closeDlg(); deleteTrip(id); };
$('#form').addEventListener('submit', e => {
  e.preventDefault(); const fail = (m, f) => { $('#err').textContent = m; if (f) f.focus(); };
  const dest = destP.get(), orig = origP.get(); let from = $('#from').value, to = $('#to').value;
  if (!dest) return fail('Elige el destino de la lista.', $('#q'));
  if (!orig && $('#qo').value.trim()) return fail('Elige el origen de la lista o déjalo vacío.', $('#qo'));
  if (yearMode) { from = $('#yr').value.trim(); to = ''; if (from && !(/^\d{4}$/.test(from) && +from >= 1900 && +from <= 2100)) return fail('Escribe el año con cuatro cifras.', $('#yr')); }
  else if (from && to && to < from) return fail('El regreso es anterior a la salida.');
  const c0 = D.visited.size, rec = { id: editingId || uid(), ...place(dest), orig: place(orig), round: $('#round').checked, from, to, note: $('#note').value.trim() }, isNew = !editingId;
  trips = editingId ? trips.map(t => t.id === editingId ? rec : t) : [...trips, rec];
  if (!save()) return; if (orig) write(HOME, place(orig)); closeDlg(); refresh(); navigator.storage?.persist?.().catch(() => {});
  if (!cheer(c0)) toast(isNew ? 'Viaje guardado' : 'Cambios guardados');
  if (tab === 'map') {
    const c = coordsOf(rec), a = coordsOf(orig); selCountry = selRegion = null; hint(); const r = isNew && a && D.routes.find(r => r.a[0] === a[0] && r.a[1] === a[1] && r.b[0] === c[0] && r.b[1] === c[1]);
    if (r) { const m = d3.geoInterpolate(a, c)(.5); flyTo(m[0], m[1], 1, clamp(.9 / Math.max(.06, d3.geoDistance(a, c)), 1, 6)); if (!REDUCE) { flight = { r, t0: performance.now() + 500 }; kick(); } } else if (c) flyTo(c[0], c[1], 1.6);
  }
});
let downOut = false; dlg.addEventListener('pointerdown', e => { downOut = e.target === dlg && e.clientY < dlg.getBoundingClientRect().top; });
dlg.addEventListener('click', e => { if (e.target === dlg && downOut && !touched) closeDlg(); });
$('#shead').addEventListener('pointerdown', e => {      // arrastrar la hoja hacia abajo para cerrar
  if (e.target.closest('button')) return; const y0 = e.clientY, t0 = performance.now(), h = $('#shead'); let dy = 0; h.setPointerCapture(e.pointerId); dlg.style.transition = 'none';
  const mv = ev => { dy = Math.max(0, ev.clientY - y0) * (touched ? .25 : 1); dlg.style.transform = `translateY(${dy}px)`; };
  const up = () => { h.removeEventListener('pointermove', mv); dlg.style.transition = ''; if (!touched && (dy > 120 || dy / (performance.now() - t0) > .6 && dy > 30)) closeDlg(); else dlg.style.transform = ''; };
  h.addEventListener('pointermove', mv); h.addEventListener('lostpointercapture', up, { once: true });
});

// ---------- deslizar para borrar ----------
const SW = 104; let openSwipe = null, swiped = false, toastT;
function closeSwipe() { if (openSwipe) { openSwipe.style.transform = ''; openSwipe.classList.remove('open'); openSwipe = null; } }
$('#list').addEventListener('pointerdown', e => {
  const p = e.target.closest('.pass'); if (!p) return; const sx = e.clientX, sy = e.clientY, base = p.classList.contains('open') ? -SW : 0; let drag = false, dx = base; swiped = false;
  const move = ev => {
    const mx = ev.clientX - sx, my = ev.clientY - sy;
    if (!drag) { if (Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) { drag = true; if (openSwipe !== p) closeSwipe(); p.parentElement.classList.add('on'); p.style.transition = 'none'; try { p.setPointerCapture(e.pointerId); } catch (_) {} } else return; }
    dx = clamp(base + mx, -SW - 24, 0); p.style.transform = `translateX(${dx}px)`;
  };
  const up = () => {
    p.removeEventListener('pointermove', move); p.removeEventListener('pointerup', up); p.removeEventListener('pointercancel', up); if (!drag) return; swiped = true; p.style.transition = '';
    if (dx < -SW / 2) { p.style.transform = `translateX(${-SW}px)`; p.classList.add('open'); openSwipe = p; } else { p.style.transform = ''; p.classList.remove('open'); if (openSwipe === p) openSwipe = null; }
  };
  p.addEventListener('pointermove', move); p.addEventListener('pointerup', up); p.addEventListener('pointercancel', up);
});
function toast(msg, undo) {
  const el = $('#toast'); el.innerHTML = `<span>${esc(msg)}</span>`;
  if (undo) { const b = document.createElement('button'); b.textContent = 'Deshacer'; b.onclick = () => { undo(); el.hidden = true; }; el.appendChild(b); }
  el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, undo ? 6000 : 3200);
}
function deleteTrip(id) {
  const i = trips.findIndex(t => t.id === id); if (i < 0) return; const [t] = trips.splice(i, 1); save(); clearSel(); refresh();
  toast('Viaje eliminado', () => { trips.splice(Math.min(i, trips.length), 0, t); save(); refresh(); });
}

// ---------- pestañas y copia ----------
$('#add').onclick = () => openDialog();
$('#list').addEventListener('click', e => {
  if (e.target.closest('[data-new]')) return openDialog(); const d = e.target.closest('.del-act'); if (d) return deleteTrip(d.dataset.del);
  const b = e.target.closest('.pass,.tile'); if (!b) return; if (swiped) { swiped = false; return; }
  if (b.classList.contains('open')) return closeSwipe(); closeSwipe();
  if (b.dataset.id) openDialog(b.dataset.id); else { setTab('map'); pickCountry(b.dataset.cc); }
});
const scrolls = {}, themeC = $('meta[name=theme-color]');
function setTab(t) {
  const p = $('#panel'); if (t === tab) { p.scrollTo({ top: 0, behavior: REDUCE ? 'auto' : 'smooth' }); return; } scrolls[tab] = p.scrollTop; tab = t;
  document.querySelectorAll('.tabbar button').forEach(b => b.dataset.tab === t ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  document.body.classList.toggle('onmap', t === 'map'); themeC.content = t === 'map' ? '#05080F' : getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(); p.hidden = t === 'map';
  if (t === 'map') { if (zoomB) requestDraw(); return; }
  $('#ptitle').textContent = t === 'trips' ? 'Mis vuelos' : 'Destinos'; stats(); renderList(); p.scrollTop = scrolls[t] || 0;
}
document.querySelectorAll('.tabbar button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
$('#chips').onclick = () => setTab('trips'); $('#lv-country').onclick = () => setLevel('country'); $('#lv-region').onclick = () => setLevel('region');
document.addEventListener('visibilitychange', () => { if (!document.hidden && zoomB) requestDraw(); });
['gesturestart', 'gesturechange', 'gestureend'].forEach(n => document.addEventListener(n, e => e.preventDefault()));
document.addEventListener('touchmove', e => { if (e.touches.length > 1 && !e.target.closest('.panel,dialog')) e.preventDefault(); }, { passive: false });

$('#export').onclick = async () => {
  const name = `here-${today()}.json`, file = new File([JSON.stringify({ app: 'here', version: 3, trips, regions: manualRegions, countries: manualCountries, home: read(HOME, null) }, null, 1)], name, { type: 'application/json' });
  const done = () => { write(BKEY, Date.now()); backupNote(); };
  if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); done(); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); done();
};
$('#import').onclick = () => $('#file').click();
const okCC = c => typeof c === 'string' && /^[A-Z]{2}$/.test(c), okD = d => typeof d === 'string' && /^\d{4}(-\d\d-\d\d)?$/.test(d) ? d : '';
const cleanP = p => { if (!p || !okCC(p.cc)) return null; const g = Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180, city = p.kind === 'city' && g; return { kind: city ? 'city' : 'country', name: String(p.name || cname(p.cc)).slice(0, 80), cc: p.cc, ...(city ? { lat: p.lat, lon: p.lon } : {}) }; };
$('#file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const d = JSON.parse(await f.text()), arr = Array.isArray(d) ? d : d.trips; if (!Array.isArray(arr)) throw 0;
    const has = new Set(trips.map(t => t.id)), add = arr.map(t => { const p = cleanP(t); return p && { id: /^[\w-]{1,40}$/.test(t.id) ? t.id : uid(), ...p, orig: cleanP(t.orig), round: !!t.round, from: okD(t.from), to: okD(t.to), note: String(t.note || '').slice(0, 200) }; }).filter(t => t && !has.has(t.id));
    trips = trips.concat(add); const hr = new Set(manualRegions.map(r => r.rid));
    (Array.isArray(d.regions) ? d.regions : []).forEach(r => { if (r && typeof r.rid === 'string' && okCC(r.cc) && !hr.has(r.rid)) manualRegions.push({ rid: r.rid, name: String(r.name || ''), cc: r.cc }); });
    manualCountries = [...new Set([...manualCountries, ...(Array.isArray(d.countries) ? d.countries.filter(okCC) : [])])];
    upgradeRegions(); if (save() && write(RKEY, manualRegions) && write(CKEY, manualCountries)) { if (!read(HOME, null) && cleanP(d.home)) write(HOME, cleanP(d.home)); refresh(); toast(add.length ? `${pl(add.length, 'viaje importado', 'viajes importados')}` : 'Copia leída: no había viajes nuevos'); }
  } catch (err) { toast('Ese archivo no es una copia de Here'); }
};

// ---------- arranque por etapas: primero el globo, después el detalle ----------
const get = u => fetch(`data/${u}?${V}`).then(r => { if (!r.ok) throw new Error(u); return r.json(); });
(async () => {
  stats(); const later = ['countries.json', 'cities.json', 'admin1.json'].map(u => { const p = get(u); p.catch(() => {}); return p; });
  try {
    const [i, c, t110] = await Promise.all(['iso.json', 'continents.json', 'countries110.json'].map(get)); iso = i; cont = c;
    feats110 = toFeats(t110); ice = toIce(t110); lines110 = toLines(t110); countryList = [...new Set([...Object.values(iso), 'XK'])].map(cc => ({ cc, name: cname(cc), key: norm(cname(cc)) }));
    initMap(); refresh(); hint();
  } catch (e) { console.error(e); $('#info').textContent = 'No se pudo cargar el mapa. Revisa la conexión y vuelve a abrir la app.'; return; }
  const step = () => new Promise(r => setTimeout(r, 30));
  const part = async (p, fn) => { try { const d = await p; await step(); fn(d); refresh(); } catch (e) { console.error(e); toast('Falta parte del mapa por la conexión. Vuelve a abrir la app.'); } };
  await part(later[1], cs => { cities = cs; cityKeys = cs.map(c => norm('|' + c[0] + (c[6] ? '|' + c[6] : '') + '|').replace(/\s*\|\s*/g, '|')); cs.forEach(c => cityAt.set(c[1] + c[2] + ',' + c[3], c)); topCities = cs.filter(c => c[4] >= 6e4).sort((a, b) => b[4] - a[4]); });
  await part(later[0], t => { feats50 = toFeats(t); lines50 = toLines(t); });
  await part(later[2], buildRegions);
  document.fonts?.ready.then(requestDraw);
})();
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
