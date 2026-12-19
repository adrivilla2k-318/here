'use strict';
const KEY = 'mapamundi-viajes-v1';
const $ = s => document.querySelector(s);
const W = 1000, H = 520;
const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

let trips = [], cities = [], cityKeys = [], countryList = [], iso = {};
let view = 'trips', tab = 'map', level = 'country', editingId = null, selCountry = null, selRegion = null;
let regFeats = [], regByCC = {}, manualRegions = [];
const RKEY = 'here-regions-v1';
function loadRegions() { try { return JSON.parse(localStorage.getItem(RKEY)) || []; } catch (e) { return []; } }
function saveRegions() { try { localStorage.setItem(RKEY, JSON.stringify(manualRegions)); } catch (e) {} }
let dn; try { dn = new Intl.DisplayNames(['es'], { type: 'region' }); } catch (e) { dn = null; }
const cname = cc => { try { return (dn && dn.of(cc)) || cc; } catch (e) { return cc; } };

function load() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } }
function save() { try { localStorage.setItem(KEY, JSON.stringify(trips)); } catch (e) {} }

const fmt = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
function range(t) {
  if (!t.from && !t.to) return 'Sin fecha';
  if (t.from && t.to && t.to !== t.from) return fmt(t.from) + ' → ' + fmt(t.to);
  return fmt(t.from || t.to);
}
const yearOf = t => (t.from || t.to || '').slice(0, 4) || 'Sin fecha';

// ---------- mapa (canvas: globo 3D y plano) ----------
let cv, ctx, mode = 'globe', rot = [-10, -20], gk = 1, dpr = 1, cw = 0, ch = 0, dirty = true;
let feats50 = [], feats110 = [], zoomB, lastX = 0, lastY = 0, auto = !matchMedia('(prefers-reduced-motion: reduce)').matches, curProj, moved = 0, downPt = null;
const stars = Array.from({ length: 90 }, () => [Math.random(), Math.random(), Math.random() * 1.2 + .3, Math.random() * .6 + .3]);
const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches;
const toFeats = topo => topojson.feature(topo, topo.objects.countries).features.filter(f => f.properties.name !== 'Antarctica').map(f => (f.cc = f.properties.name === 'Kosovo' ? 'XK' : iso[String(f.id).padStart(3, '0')], f));

function buildMap(t50, t110) {
  feats50 = toFeats(t50); feats110 = toFeats(t110);
  cv = $('#map'); ctx = cv.getContext('2d'); glOk = initGL();
  new ResizeObserver(resize).observe(cv); resize();
  zoomB = d3.zoom().scaleExtent([1, 80]).on('zoom', onZoom).filter(e => !e.button);
  d3.select(cv).call(zoomB).on('dblclick.zoom', null);
  cv.addEventListener('pointerdown', e => { auto = false; inertia = false; vel = [0, 0]; lastEvT = 0; moved = 0; downPt = [e.offsetX, e.offsetY]; });
  cv.addEventListener('pointermove', e => { if (downPt) moved = Math.max(moved, Math.hypot(e.offsetX - downPt[0], e.offsetY - downPt[1])); });
  cv.addEventListener('pointerup', e => { if (downPt && moved < 6) clickAt(e.offsetX, e.offsetY); else if (mode === 'globe' && performance.now() - lastEvT < 90 && Math.hypot(vel[0], vel[1]) > .02) inertia = true; downPt = null; });
  $('#zin').onclick = () => d3.select(cv).transition().duration(200).call(zoomB.scaleBy, 1.8);
  $('#zout').onclick = () => d3.select(cv).transition().duration(200).call(zoomB.scaleBy, 1 / 1.8);
  $('#zreset').onclick = () => { auto = false; d3.select(cv).transition().duration(350).call(zoomB.transform, mode === 'flat' ? flatHome() : d3.zoomIdentity); };
  $('#mode').onclick = () => setMode(mode === 'globe' ? 'flat' : 'globe');
  setMode('globe');
  requestAnimationFrame(loop);
}
let flatB = null;
function flatBase() {
  if (flatB && flatB.cw === cw && flatB.ch === ch) return flatB.p;
  const sph = { type: 'Sphere' }, p0 = d3.geoNaturalEarth1().fitSize([cw, ch], sph), b = d3.geoPath(p0).bounds(sph);
  const k0 = Math.max(cw / (b[1][0] - b[0][0]), ch / (b[1][1] - b[0][1]));
  const p = d3.geoNaturalEarth1().scale(p0.scale() * k0).translate([cw / 2, ch / 2]);
  flatB = { cw, ch, p, B: d3.geoPath(p).bounds(sph) }; return p;
}
const flatExtent = () => { flatBase(); return flatB.B; };
function flatHome() { const x = flatBase()([12, 0])[0]; return d3.zoomIdentity.translate(cw / 2 - x, 0); }
function setMode(m) {
  mode = m; $('#mode').textContent = m === 'globe' ? 'Plano' : 'Globo'; gk = 1; lastX = 0; lastY = 0;
  if (m === 'flat') { zoomB.translateExtent(flatExtent()); d3.select(cv).call(zoomB.transform, flatHome()); }
  else { zoomB.translateExtent([[-Infinity, -Infinity], [Infinity, Infinity]]); d3.select(cv).call(zoomB.transform, d3.zoomIdentity); }
  dirty = true;
}
function resize() {
  const r = cv.getBoundingClientRect(); dpr = window.devicePixelRatio || 1; cw = r.width; ch = r.height;
  cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
  if (glc) { glc.width = cv.width; glc.height = cv.height; }
  if (zoomB && mode === 'flat') zoomB.translateExtent(flatExtent());
  dirty = true;
}
function onZoom(e) {
  const t = e.transform;
  if (mode === 'globe') {
    const zoomed = Math.abs(t.k - lastK) > 1e-6; lastK = t.k; gk = t.k;
    const se = e.sourceEvent, multi = se && se.touches && se.touches.length > 1;
    if (se && !zoomed && !multi && se.type !== 'wheel') {
      const f = 0.28 / gk;
      const d0 = (t.x - lastX) * f, d1 = -(t.y - lastY) * f, now = performance.now(), dt = Math.max(1, now - (lastEvT || now));
      rot[0] += d0; rot[1] = Math.max(-90, Math.min(90, rot[1] + d1));
      vel = [d0 / dt * .6 + vel[0] * .4, d1 / dt * .6 + vel[1] * .4]; lastEvT = now;
    }
    lastX = t.x; lastY = t.y;
  }
  flatT = t; dirty = true;
}
let lastK = 1, flatT = d3.zoomIdentity, flyAnim = null, vel = [0, 0], inertia = false, lastEvT = 0;
function makeProj() {
  if (mode === 'globe') {
    return d3.geoOrthographic().translate([cw / 2, ch / 2]).scale(Math.min(cw, ch) / 2 * .9 * gk).rotate([rot[0], rot[1]]).clipAngle(90);
  }
  const base = flatBase(), k = flatT.k, t0 = base.translate();
  return d3.geoNaturalEarth1().scale(base.scale() * k).translate([t0[0] * k + flatT.x, t0[1] * k + flatT.y]);
}
function flyTo(lon, lat, kMin) {
  auto = false;
  if (mode === 'flat') {
    const b = flatBase()([lon, lat]); if (!b) return; const k = Math.max(flatT.k, kMin || 2.5);
    d3.select(cv).transition().duration(650).call(zoomB.transform, d3.zoomIdentity.translate(cw / 2 - k * b[0], ch * .36 - k * b[1]).scale(k)); return;
  }
  const from = rot.slice(), to = [-lon, -lat], t0 = performance.now();
  flyAnim = now => { const k = Math.min(1, (now - t0) / 700), e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    let dl = ((to[0] - from[0] + 540) % 360) - 180; rot[0] = from[0] + dl * e; rot[1] = from[1] + (to[1] - from[1]) * e; dirty = true; if (k >= 1) flyAnim = null; };
}
const requestDraw = () => { dirty = true; };
let lastTs = 0;
function loop(ts) {
  const dt = ts - lastTs; lastTs = ts;
  if (flyAnim) flyAnim(ts);
  if (inertia) { rot[0] += vel[0] * dt; rot[1] = Math.max(-90, Math.min(90, rot[1] + vel[1] * dt)); const dk = Math.pow(.0008, dt / 1000); vel[0] *= dk; vel[1] *= dk; if (Math.hypot(vel[0], vel[1]) < .004) inertia = false; dirty = true; }
  if (auto && mode === 'globe' && !dlg.open) { rot[0] += dt * 0.012; dirty = true; }
  if (dirty) { dirty = false; draw(ts); }
  requestAnimationFrame(loop);
}

function cityPins() {
  const seen = new Map();
  trips.filter(t => t.kind === 'city').forEach(t => { const k = t.name + '|' + t.cc; if (!seen.has(k)) seen.set(k, t); });
  return [...seen.values()];
}
function coordsOf(p) {
  if (!p) return null; if (p.lat != null && p.lon != null) return [p.lon, p.lat];
  const f = feats50.find(f => f.cc === p.cc); return f ? d3.geoCentroid(f) : null;
}
function tripKm(t) { const a = coordsOf(t.orig), b = coordsOf(t); if (!a || !b) return null; return d3.geoDistance(a, b) * 6371 * (t.round ? 2 : 1); }
const kmFmt = k => Math.round(k).toLocaleString('es') + ' km';
function routeLines() {
  const seen = new Set(), out = [];
  trips.forEach(t => { const a = coordsOf(t.orig), b = coordsOf(t); if (!a || !b) return; const k = t.orig.name + t.orig.cc + '>' + t.name + t.cc; if (seen.has(k)) return; seen.add(k); out.push([a, b]); });
  return out;
}
function originPins() {
  const seen = new Map(); trips.forEach(t => { const c = coordsOf(t.orig); if (c) seen.set(t.orig.name + t.orig.cc, c); }); return [...seen.values()];
}
function buildRegions(topo) {
  const o = topo.objects[Object.keys(topo.objects)[0]];
  regFeats = topojson.feature(topo, o).features; regByCC = {};
  regFeats.forEach(f => { const p = f.properties; f.cc = p.iso_a2 && p.iso_a2 !== '-1' ? p.iso_a2 : null; f.rid = (p.iso_3166_2 && p.iso_3166_2[0] !== '-') ? p.iso_3166_2 : f.cc + ':' + p.name; if (f.cc) (regByCC[f.cc] ||= []).push(f); });
}
const regionCache = new Map();
function regionAt(lon, lat, cc) {
  const k = lon + ',' + lat + cc; if (regionCache.has(k)) return regionCache.get(k);
  const list = regByCC[cc] || []; let f = list.find(f => d3.geoContains(f, [lon, lat])) || null;
  if (!f && list.length) { let best = 1e9; list.forEach(r => { const d = d3.geoDistance(d3.geoCentroid(r), [lon, lat]); if (d < best) { best = d; f = r; } }); if (best > .35) f = null; }
  regionCache.set(k, f); return f;
}
function visitedRegions() {
  const s = new Set(manualRegions.map(r => r.rid));
  trips.forEach(t => { if (t.lat != null && t.lon != null) { const f = regionAt(t.lon, t.lat, t.cc); if (f) s.add(f.rid); } });
  return s;
}
// ---------- imagen satelital (WebGL) ----------
let glc, gl, glU = {}, glOk = false, texReady = false, texName = null, glTex = null;
const VS = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
const FS = `precision highp float;
uniform vec2 uRes,uC; uniform float uS,uMode,uNight,uDpr; uniform mat3 uM; uniform sampler2D uTex;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
void main(){
  vec2 p=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y);
  float lon=0.,lat=0.,rim=0.,shade=1.,r=2.; bool inside=false;
  if(uMode<.5){
    vec2 n=(p-uC)/uS; n.y=-n.y; float r2=dot(n,n); r=sqrt(r2);
    if(r2<=1.){ inside=true; vec3 v=vec3(n,sqrt(1.-r2)); vec3 w=uM*v; lat=asin(clamp(w.y,-1.,1.)); lon=atan(w.x,w.z); rim=pow(1.-v.z,3.); shade=.78+.22*pow(v.z,.5); }
  } else {
    float x=(p.x-uC.x)/uS, y=(uC.y-p.y)/uS;
    float phi=clamp(y/1.007226,-1.5708,1.5708);
    for(int i=0;i<10;i++){
      float p2=phi*phi,p4=p2*p2;
      float f=phi*(1.007226+p2*(.015085+p4*(-.044475+.028874*p2-.005916*p4)))-y;
      float d=1.007226+.045255*p2-.311325*p4*p2+.259866*p4*p4-.065076*p4*p4*p2;
      phi=clamp(phi-f/d,-1.5708,1.5708);
    }
    float p2=phi*phi,p4=p2*p2;
    float yy=phi*(1.007226+p2*(.015085+p4*(-.044475+.028874*p2-.005916*p4)));
    float xf=.8707-.131979*p2+p4*(-.013791+p4*(.003971*p2-.001529*p4));
    lon=x/xf; lat=phi;
    inside=abs(yy-y)<.002 && abs(lon)<=3.14159265;
  }
  vec3 col;
  if(inside){
    col=texture2D(uTex,vec2(lon/6.2831853+.5,.5-lat/3.14159265)).rgb;
    float g=dot(col,vec3(.299,.587,.114));
    col=mix(vec3(g),col,uNight>.5?1.:1.18);
    col*=uNight>.5?1.25:1.04;
    if(uMode<.5){ col*=shade; col+=rim*vec3(.22,.45,1.)*.55; }
  } else {
    vec3 bg=mix(vec3(.012,.02,.05),vec3(.035,.075,.16),p.y/uRes.y);
    vec2 q=floor(p/(1.6*uDpr)); float s=h(q);
    float star=step(.9965,s)*(.35+.65*h(q+7.));
    float glow=uMode<.5?pow(max(0.,1.-(r-1.)/.16),3.)*step(1.,r):0.;
    col=bg+star+glow*vec3(.3,.58,1.)*.9;
  }
  gl_FragColor=vec4(col,1.);
}`;
function initGL() {
  glc = $('#gl'); gl = glc.getContext('webgl', { antialias: false, alpha: false }); if (!gl) return false;
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  try {
    const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return false;
    gl.useProgram(pr);
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    ['uRes', 'uC', 'uS', 'uMode', 'uNight', 'uDpr', 'uM', 'uTex'].forEach(n => glU[n] = gl.getUniformLocation(pr, n));
    glTex = gl.createTexture(); loadEarth(); return true;
  } catch (e) { return false; }
}
function loadEarth() {
  if (!glOk && !gl) return;
  const name = matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day'; if (texName === name) return; texName = name;
  const img = new Image();
  img.onload = () => {
    if (texName !== name) return;
    gl.bindTexture(gl.TEXTURE_2D, glTex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    texReady = true; dirty = true;
  };
  img.src = 'data/earth-' + name + '.jpg';
}
function viewMat(proj) {
  const c = proj.translate(), R = proj.scale(), toV = ll => { const l = ll[0] * Math.PI / 180, f = ll[1] * Math.PI / 180; return [Math.cos(f) * Math.sin(l), Math.sin(f), Math.cos(f) * Math.cos(l)]; };
  const z = toV(proj.invert([c[0], c[1]])), x0 = toV(proj.invert([c[0] + R * .999, c[1]]));
  const d = x0[0] * z[0] + x0[1] * z[1] + x0[2] * z[2];
  let x = [x0[0] - z[0] * d, x0[1] - z[1] * d, x0[2] - z[2] * d]; const n = Math.hypot(...x); x = x.map(v => v / n);
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return new Float32Array([...x, ...y, ...z]);
}
function drawGL(proj, globe) {
  const c = proj.translate();
  gl.viewport(0, 0, glc.width, glc.height);
  gl.uniform2f(glU.uRes, glc.width, glc.height); gl.uniform2f(glU.uC, c[0] * dpr, c[1] * dpr); gl.uniform1f(glU.uS, proj.scale() * dpr);
  gl.uniform1f(glU.uMode, globe ? 0 : 1); gl.uniform1f(glU.uNight, texName === 'night' ? 1 : 0); gl.uniform1f(glU.uDpr, dpr);
  if (globe) gl.uniformMatrix3fv(glU.uM, false, viewMat(proj));
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, glTex); gl.uniform1i(glU.uTex, 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

let PAL = {};
function readPal() { const s = getComputedStyle(document.documentElement), g = n => s.getPropertyValue(n).trim(); PAL = { ocean1: g('--ocean1'), ocean2: g('--ocean2'), land: g('--land'), border: g('--border'), visited: g('--visited'), vglow: g('--vglow'), glow: g('--glow'), stars: g('--stars') === '1', route: g('--route'), pin: g('--pin'), grat: g('--grat') }; dirty = true; }
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readPal(); loadEarth(); });
function draw(ts) {
  if (!PAL.land) readPal();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, cw, ch);
  const proj = curProj = makeProj(), path = d3.geoPath(proj, ctx), globe = mode === 'globe';
  const feats = (globe && gk < 2.5) ? feats110 : feats50;
  const visited = visitedSet(), sphere = { type: 'Sphere' }, useImg = glOk && texReady;
  if (useImg) drawGL(proj, globe);
  if (useImg) { /* el fondo lo dibuja WebGL */ } else if (globe) {
    if (PAL.stars) stars.forEach(s => { ctx.globalAlpha = s[3]; ctx.fillStyle = '#cfe0ff'; ctx.fillRect(s[0] * cw, s[1] * ch, s[2], s[2]); }); ctx.globalAlpha = 1;
    const R = proj.scale(), g = ctx.createRadialGradient(cw / 2, ch / 2, R * .97, cw / 2, ch / 2, R * 1.2);
    g.addColorStop(0, PAL.glow); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, cw, ch);
    ctx.save(); ctx.shadowColor = 'rgba(10,37,64,.28)'; ctx.shadowBlur = 26; ctx.shadowOffsetY = 10;
    const o = ctx.createRadialGradient(cw / 2 - R * .35, ch / 2 - R * .4, R * .05, cw / 2, ch / 2, R * 1.05);
    o.addColorStop(0, PAL.ocean1); o.addColorStop(1, PAL.ocean2);
    ctx.beginPath(); path(sphere); ctx.fillStyle = o; ctx.fill(); ctx.restore();
  } else {
    const o = ctx.createLinearGradient(0, 0, 0, ch); o.addColorStop(0, PAL.ocean1); o.addColorStop(1, PAL.ocean2);
    ctx.fillStyle = o; ctx.fillRect(0, 0, cw, ch);
  }
  ctx.beginPath(); path(d3.geoGraticule10()); ctx.strokeStyle = useImg ? 'rgba(255,255,255,.12)' : PAL.grat; ctx.lineWidth = .6; ctx.stroke();
  const zk = globe ? gk : flatT.k;
  if (level === 'region' && regFeats.length) {
    const vr = visitedRegions(), vcc = new Set(); regFeats.forEach(f => { if (vr.has(f.rid)) vcc.add(f.cc); });
    const pale = new Set([...visited].filter(cc => !vcc.has(cc)));
    ctx.beginPath(); feats.forEach(f => { if (!pale.has(f.cc)) path(f); }); if (!useImg) { ctx.fillStyle = PAL.land; ctx.fill(); } ctx.strokeStyle = useImg ? 'rgba(255,255,255,.4)' : PAL.border; ctx.lineWidth = .6; ctx.stroke();
    if (pale.size) { ctx.save(); ctx.globalAlpha = useImg ? .8 : .38; ctx.beginPath(); feats.forEach(f => { if (pale.has(f.cc)) path(f); }); ctx.fillStyle = useImg ? 'rgba(255,107,44,.52)' : PAL.visited; ctx.fill(); ctx.restore(); ctx.beginPath(); feats.forEach(f => { if (pale.has(f.cc)) path(f); }); ctx.strokeStyle = useImg ? 'rgba(255,255,255,.4)' : PAL.border; ctx.lineWidth = .6; ctx.stroke(); }
    ctx.beginPath(); regFeats.forEach(f => { if (f.cc && (visited.has(f.cc) || zk >= 3)) path(f); }); ctx.strokeStyle = useImg ? 'rgba(255,255,255,.4)' : PAL.border; ctx.lineWidth = .45; ctx.stroke();
    ctx.save(); ctx.shadowColor = useImg ? 'rgba(255,150,60,.9)' : PAL.vglow; ctx.shadowBlur = useImg ? 10 : 8;
    ctx.beginPath(); regFeats.forEach(f => { if (vr.has(f.rid)) path(f); }); ctx.fillStyle = useImg ? 'rgba(255,107,44,.52)' : PAL.visited; ctx.fill(); ctx.restore();
    ctx.beginPath(); regFeats.forEach(f => { if (vr.has(f.rid)) path(f); }); ctx.strokeStyle = (useImg ? '#FFB347' : 'rgba(255,255,255,.7)'); ctx.lineWidth = .6; ctx.stroke();
    if (selRegion) { ctx.beginPath(); regFeats.forEach(f => { if (f.rid === selRegion) path(f); }); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.2; ctx.stroke(); }
  } else {
    ctx.beginPath(); feats.forEach(f => { if (!visited.has(f.cc)) path(f); }); if (!useImg) { ctx.fillStyle = PAL.land; ctx.fill(); }
    ctx.strokeStyle = useImg ? 'rgba(255,255,255,.4)' : PAL.border; ctx.lineWidth = .5; ctx.stroke();
    ctx.save(); ctx.shadowColor = useImg ? 'rgba(255,150,60,.9)' : PAL.vglow; ctx.shadowBlur = useImg ? 10 : 8;
    ctx.beginPath(); feats.forEach(f => { if (visited.has(f.cc)) path(f); }); ctx.fillStyle = useImg ? 'rgba(255,107,44,.52)' : PAL.visited; ctx.fill(); ctx.restore();
    ctx.beginPath(); feats.forEach(f => { if (visited.has(f.cc)) path(f); }); ctx.strokeStyle = (useImg ? '#FFB347' : 'rgba(255,255,255,.7)'); ctx.lineWidth = .8; ctx.stroke();
  }
  if (selCountry && level !== 'region') { ctx.beginPath(); feats.forEach(f => { if (f.cc === selCountry) path(f); }); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.2; ctx.stroke(); }
  const rl = routeLines();
  if (rl.length) { ctx.beginPath(); rl.forEach(c => path({ type: 'LineString', coordinates: c })); ctx.strokeStyle = useImg ? '#FFE2A8' : PAL.route; ctx.lineWidth = 1.6; ctx.setLineDash([3, 5]); ctx.lineCap = 'round'; ctx.stroke(); ctx.setLineDash([]); }
  const ctr = globe ? [-rot[0], -rot[1]] : null, rad = Math.max(4, Math.min(8, 3.5 + Math.sqrt(zk)));
  cityPins().forEach(t => {
    if (globe && d3.geoDistance(ctr, [t.lon, t.lat]) > Math.PI / 2 - .02) return;
    const p = proj([t.lon, t.lat]); if (!p) return;
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2;
    ctx.beginPath(); ctx.arc(p[0], p[1], rad + 2.5, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); ctx.restore();
    ctx.beginPath(); ctx.arc(p[0], p[1], rad, 0, 7); ctx.fillStyle = PAL.pin; ctx.fill();
  });
  originPins().forEach(c => {
    if (globe && d3.geoDistance(ctr, c) > Math.PI / 2 - .02) return;
    const p = proj(c); if (!p) return;
    ctx.beginPath(); ctx.arc(p[0], p[1], rad * .75, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = PAL.pin; ctx.stroke();
  });
}
function clickAt(x, y) {
  if (!curProj) return;
  const hit = cityPins().find(t => { const p = curProj([t.lon, t.lat]); return p && Math.hypot(p[0] - x, p[1] - y) < 14 && (mode !== 'globe' || d3.geoDistance([-rot[0], -rot[1]], [t.lon, t.lat]) < Math.PI / 2); });
  if (hit) { showCity(hit); return; }
  const ll = curProj.invert([x, y]); if (!ll || !isFinite(ll[0])) return;
  const f = feats50.find(f => f.cc && d3.geoContains(f, ll));
  if (!f) return;
  if (level === 'region' && regByCC[f.cc]) { const r = regByCC[f.cc].find(r => d3.geoContains(r, ll)); if (r) { pickRegion(r); return; } }
  pickCountry(f.cc, true);
}

// ---------- datos derivados ----------
const visitedSet = () => new Set([...trips.map(t => t.cc), ...manualRegions.map(r => r.cc)]);
function stats() {
  const c = visitedSet().size;
  const ci = new Set(trips.filter(t => t.kind === 'city').map(t => t.name + t.cc)).size;
  const nreg = regFeats.length ? visitedRegions().size : 0;
  let km = 0; trips.forEach(t => { km += tripKm(t) || 0; });
  const kmTxt = km >= 1000 ? Math.round(km / 1000) + ' mil' : Math.round(km);
  const TIERS = [[0, 'Turista'], [3, 'Viajero'], [10, 'Aventurero'], [20, 'Explorador'], [40, 'Globetrotter'], [80, 'Leyenda']];
  let ti = 0; TIERS.forEach((t, i) => { if (c >= t[0]) ti = i; });
  const nxt = TIERS[ti + 1], pct = nxt ? (c - TIERS[ti][0]) / (nxt[0] - TIERS[ti][0]) * 100 : 100;
  const laps = km > 4000 ? (km / 40075).toFixed(2).replace('.', ',') + ' vueltas al mundo' : '';
  $('#stats').innerHTML = `<div class="mtop"><div><small>Pasajero frecuente</small><div class="tier">${TIERS[ti][1]}</div></div><div class="miles"><small>Kilómetros</small><b>${kmTxt}</b></div></div>
    <div class="tbar"><i style="width:${pct}%"></i></div>
    <div class="tmeta"><span>${Math.min(100, Math.round(c / 195 * 100))}% del mundo</span><span>${nxt ? `${nxt[0] - c} ${nxt[0] - c === 1 ? 'país' : 'países'} para ${nxt[1]}` : 'Nivel máximo'}</span></div>
    <div class="kpis"><div><b>${c}</b><small>Países</small></div><div><b>${nreg}</b><small>Regiones</small></div><div><b>${ci}</b><small>Ciudades</small></div><div><b>${trips.length}</b><small>Viajes</small></div></div>${laps ? `<div class="tmeta" style="margin-top:10px"><span>≈ ${laps}</span></div>` : ''}`;
  $('#chips').innerHTML = `<span class="pill glass"><b>${c}</b>${c === 1 ? 'país' : 'países'}</span><span class="pill glass"><b>${nreg}</b>${nreg === 1 ? 'región' : 'regiones'}</span><span class="pill glass"><b>${kmTxt}</b>km</span>`;
}

// ---------- listas ----------
function sortTrips() {
  return [...trips].sort((a, b) => {
    const da = a.from || a.to || '', db = b.from || b.to || '';
    if (!da && !db) return 0; if (!da) return 1; if (!db) return -1;
    return db.localeCompare(da);
  });
}
const PLANE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z"/></svg>';
const code3 = s => (norm(s).replace(/[^a-z]/g, '') + 'xxx').slice(0, 3).toUpperCase();
function bars(id) {
  let h = 7; for (const c of String(id)) h = (h * 33 + c.charCodeAt(0)) >>> 0;
  let x = 0, out = ''; while (x < 58) { h = (h * 1103515245 + 12345) >>> 0; const w = 1 + (h >>> 8) % 3, gap = 1 + (h >>> 12) % 2; out += `<rect x="${x}" y="0" width="${w}" height="26"/>`; x += w + gap; }
  return `<svg class="bc" viewBox="0 0 58 26" aria-hidden="true">${out}</svg>`;
}
const shortD = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('es', { day: '2-digit', month: 'short' }).replace('.', '').toUpperCase() : '—';
function nights(t) { if (!t.from || !t.to) return '—'; const n = Math.round((new Date(t.to) - new Date(t.from)) / 864e5); return n >= 0 ? n : '—'; }
function renderList() {
  const el = $('#list'); openSwipe = null;
  if (!trips.length) { el.innerHTML = '<p class="empty">Aún no hay vuelos.<br>Pulsa «Añadir viaje» para sellar el primero.</p>'; return; }
  let html = '';
  if (view === 'trips') {
    const order = [...trips].sort((a, b) => (a.from || a.to || '9').localeCompare(b.from || b.to || '9')), num = {}; order.forEach((t, i) => num[t.id] = String(i + 1).padStart(3, '0'));
    let last = null;
    sortTrips().forEach(t => {
      const y = yearOf(t);
      if (y !== last) { html += `<div class="year">${y === 'Sin fecha' ? 'SIN FECHA' : y}</div>`; last = y; }
      const tk = tripKm(t), yr4 = (t.from || t.to || '').slice(0, 4) || '----';
      html += `<div class="swipe"><button class="del-act" data-del="${t.id}" aria-label="Eliminar viaje">Eliminar</button><button class="pass" data-id="${t.id}"><div class="ribbon"><span>VIAJE ${num[t.id]}${t.round ? ' · IDA Y VUELTA' : ''}</span><span>${flag(t.cc)} ${yr4}</span></div>
        <div class="route"><div><span class="code">${t.orig ? code3(t.orig.name) : '---'}</span><span class="nm">${t.orig ? esc(t.orig.name) : 'Añade origen'}</span></div><div class="flightline">${PLANE}<em>${tk != null ? kmFmt(tk) : ''}</em></div><div class="r"><span class="code">${code3(t.name)}</span><span class="nm">${esc(t.name)}</span></div></div>
        <div class="perf"></div>
        <div class="stub"><div><small>Salida</small><b>${shortD(t.from)}</b></div><div><small>Regreso</small><b>${shortD(t.to)}</b></div><div><small>Noches</small><b>${nights(t)}</b></div>${bars(t.id)}</div>${t.note ? `<div class="note">${esc(t.note)}</div>` : ''}</button></div>`;
    });
  } else {
    const by = {};
    trips.forEach(t => (by[t.cc] ||= []).push(t));
    html += `<div class="year">${Object.keys(by).length} DESTINOS</div><div class="tiles">`;
    Object.entries(by).sort((a, b) => cname(a[0]).localeCompare(cname(b[0]), 'es')).forEach(([cc, ts]) => {
      const cs = new Set(ts.filter(t => t.kind === 'city').map(t => t.name));
      const ys = ts.map(t => (t.from || t.to || '').slice(0, 4)).filter(Boolean).sort();
      const yr = ys.length ? (ys[0] === ys.at(-1) ? ys[0] : ys[0] + '–' + ys.at(-1)) : '';
      html += `<button class="tile" data-cc="${cc}"><span class="fl">${flag(cc)}</span><span class="n">${esc(cname(cc))}</span><span class="s">${cs.size ? [...cs].slice(0, 3).map(esc).join(', ') + (cs.size > 3 ? '…' : '') : 'Sin ciudades'}</span><span class="t">${ts.length} ${ts.length === 1 ? 'VIAJE' : 'VIAJES'}${yr ? ' · ' + yr : ''}</span></button>`;
    });
    html += '</div>';
  }
  el.innerHTML = html;
}
const flag = cc => `<i class="cc">${/^[A-Z]{2}$/.test(cc) ? cc : '··'}</i>`;
const tint = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return `hsl(${Math.abs(h) % 360} 85% 60% / .16)`; };
const rot2 = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return ((Math.abs(h) % 9) - 4); };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function refresh() { stats(); requestDraw(); renderList(); }

// ---------- info bajo el mapa ----------
function setInfo(html, btns, fn) {
  const el = $('#info'); el.innerHTML = `<span>${html}</span>`;
  if (typeof btns === 'string') btns = [[btns, fn]];
  if (btns && btns.length) { const d = document.createElement('div'); d.className = 'btns'; btns.forEach(([l, f, alt]) => { const b = document.createElement('button'); if (alt) b.className = 'alt'; b.textContent = l; b.onclick = f; d.appendChild(b); }); el.appendChild(d); }
}
function pickRegion(r) {
  selRegion = r.rid; selCountry = r.cc; requestDraw();
  const manual = manualRegions.some(m => m.rid === r.rid), auto = !manual && visitedRegions().has(r.rid);
  const nm = `<strong>${esc(r.properties.name)}</strong>, ${esc(cname(r.cc))}`;
  const add = ['Añadir viaje', () => openDialog(null, { kind: 'country', name: cname(r.cc), cc: r.cc })];
  if (manual) setInfo(nm + ' · marcada a mano', [['Quitar', () => toggleRegion(r), true], add]);
  else if (auto) setInfo(nm + ' · visitada en tus viajes', [add]);
  else setInfo(nm + ' · sin visitar', [['Marcar visitada', () => toggleRegion(r)]]);
}
function toggleRegion(r) {
  const i = manualRegions.findIndex(m => m.rid === r.rid);
  if (i >= 0) manualRegions.splice(i, 1); else manualRegions.push({ rid: r.rid, name: r.properties.name, cc: r.cc });
  saveRegions(); refresh(); pickRegion(r);
}
function setLevel(l) {
  level = l; selRegion = null;
  $('#lv-country').setAttribute('aria-pressed', l === 'country'); $('#lv-region').setAttribute('aria-pressed', l === 'region');
  setInfo(l === 'region' ? 'Toca una región para marcarla como visitada.' : 'Toca un país o una ciudad del mapa.'); requestDraw();
}
function pickCountry(cc, fromMap) {
  selCountry = cc; selRegion = null; requestDraw(); const f = feats50.find(x => x.cc === cc); if (f && !fromMap) { const c = d3.geoCentroid(f); flyTo(c[0], c[1], 3); }
  const n = trips.filter(t => t.cc === cc).length;
  setInfo(`<strong>${esc(cname(cc))}</strong> · ${n ? n + (n === 1 ? ' viaje' : ' viajes') : 'sin visitar'}`, 'Añadir viaje', () => openDialog(null, { kind: 'country', name: cname(cc), cc }));
}
function showCity(t) {
  selCountry = t.cc; flyTo(t.lon, t.lat); requestDraw();
  const n = trips.filter(x => x.name === t.name && x.cc === t.cc).length;
  setInfo(`<strong>${esc(t.name)}</strong>, ${esc(cname(t.cc))} · ${n} ${n === 1 ? 'viaje' : 'viajes'}`, 'Añadir otro', () => openDialog(null, { kind: 'city', name: t.name, cc: t.cc, lat: t.lat, lon: t.lon }));
}

// ---------- diálogo ----------
const dlg = $('#dlg');
function search(q) {
  const n = norm(q); if (n.length < 2) return [];
  const out = [];
  countryList.forEach(c => { if (c.key.startsWith(n) || c.key.split(' ').some(w => w.startsWith(n) && n.length > 2)) out.push({ kind: 'country', name: c.name, cc: c.cc }); });
  const cs = [];
  for (let i = 0; i < cities.length; i++) {
    const k = cityKeys[i];
    if (k.startsWith(n)) cs.push(i); else if (n.length > 2 && k.includes(' ' + n)) cs.push(i);
  }
  cs.sort((a, b) => cities[b][4] - cities[a][4]);
  cs.slice(0, 8).forEach(i => { const c = cities[i]; out.push({ kind: 'city', name: c[0], cc: c[1], lat: c[2], lon: c[3] }); });
  return out.slice(0, 9);
}
function makePicker(qId, resId, chipId, onPick) {
  const q = $('#' + qId), res = $('#' + resId), chip = $('#' + chipId); let val = null;
  const hide = () => { res.hidden = true; res.innerHTML = ''; };
  const set = s => {
    val = s;
    if (!s) { chip.hidden = true; q.parentElement.hidden = false; return; }
    chip.hidden = false; q.parentElement.hidden = true;
    chip.innerHTML = `<span>${flag(s.cc)} ${esc(s.name)}</span><button type="button" aria-label="Cambiar lugar">✕</button>`;
    chip.querySelector('button').onclick = () => { set(null); q.focus(); };
  };
  q.addEventListener('input', () => {
    const r = search(q.value);
    if (!r.length) { hide(); return; }
    res.innerHTML = r.map((x, i) => `<li><button type="button" data-i="${i}"><span>${flag(x.cc)} ${esc(x.name)}</span><small>${x.kind === 'city' ? esc(cname(x.cc)) : 'País'}</small></button></li>`).join('');
    res.hidden = false;
    res.onclick = ev => { const b = ev.target.closest('button'); if (!b) return; set(r[+b.dataset.i]); q.value = ''; hide(); if (onPick) onPick(); };
  });
  return { get: () => val, set, clear() { q.value = ''; hide(); }, focus: () => q.focus() };
}
const destP = makePicker('q', 'res', 'chip', () => $('#from').focus());
const origP = makePicker('qo', 'reso', 'chipo', () => destP.get() ? $('#from').focus() : destP.focus());
const HOME = 'here-home';
function loadHome() { try { return JSON.parse(localStorage.getItem(HOME)); } catch (e) { return null; } }
function saveHome(o) { try { localStorage.setItem(HOME, JSON.stringify(o)); } catch (e) {} }
const pick = s => s ? { kind: s.kind, name: s.name, cc: s.cc, lat: s.lat, lon: s.lon } : null;

function openDialog(id, preset) {
  editingId = id; $('#err').textContent = '';
  const t = id ? trips.find(x => x.id === id) : null;
  $('#dlgtitle').textContent = t ? 'Editar viaje' : 'Nuevo viaje';
  $('#del').hidden = !t;
  destP.set(t ? pick(t) : (preset || null)); destP.clear();
  origP.set(t ? (t.orig || null) : loadHome()); origP.clear();
  $('#from').value = t?.from || ''; $('#to').value = t?.to || ''; $('#note').value = t?.note || '';
  $('#round').checked = t ? !!t.round : true;
  dlg.showModal();
  if (!origP.get()) origP.focus(); else if (!destP.get()) destP.focus();
}
$('#cancel').onclick = () => dlg.close();
$('#del').onclick = () => { const id = editingId; dlg.close(); deleteTrip(id); };
$('#form').addEventListener('submit', e => {
  e.preventDefault();
  const from = $('#from').value, to = $('#to').value, err = $('#err'), dest = destP.get(), orig = origP.get();
  if (!dest) { err.textContent = 'Elige el destino de la lista.'; return; }
  if (!orig) { err.textContent = 'Elige desde dónde sales para calcular los kilómetros.'; return; }
  if (from && to && to < from) { err.textContent = 'La fecha de regreso es anterior a la de salida.'; return; }
  const rec = { id: editingId || uid(), ...pick(dest), orig: pick(orig), round: $('#round').checked, from, to, note: $('#note').value.trim() };
  if (editingId) trips = trips.map(t => t.id === editingId ? rec : t); else trips.push(rec);
  saveHome(pick(orig)); save(); dlg.close(); selCountry = dest.cc; refresh();
  const c = coordsOf(dest); if (c) flyTo(c[0], c[1]);
  const k = tripKm(rec);
  setInfo(`Guardado: <strong>${esc(orig.name)} → ${esc(dest.name)}</strong>${k != null ? ' · ' + kmFmt(k) : ''}`);
});
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

['gesturestart','gesturechange','gestureend'].forEach(n => document.addEventListener(n, e => e.preventDefault()));
document.addEventListener('touchmove', e => { if (e.touches.length > 1 && !e.target.closest('.panel,dialog')) e.preventDefault(); }, { passive: false });
// ---------- eventos globales ----------
// ---------- deslizar para borrar ----------
const SW = 104; let openSwipe = null, swiped = false, toastT;
function closeSwipe() { if (openSwipe) { openSwipe.style.transform = ''; openSwipe.classList.remove('open'); openSwipe = null; } }
$('#list').addEventListener('pointerdown', e => {
  const p = e.target.closest('.pass'); if (!p) return;
  const sx = e.clientX, sy = e.clientY, base = p.classList.contains('open') ? -SW : 0; let dragging = false, dx = base;
  swiped = false;
  const move = ev => {
    const mx = ev.clientX - sx, my = ev.clientY - sy;
    if (!dragging) {
      if (Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) { dragging = true; if (openSwipe && openSwipe !== p) closeSwipe(); p.style.transition = 'none'; try { p.setPointerCapture(e.pointerId); } catch (_) {} } else return;
    }
    dx = Math.max(-SW - 24, Math.min(0, base + mx)); p.style.transform = `translateX(${dx}px)`;
  };
  const up = () => {
    p.removeEventListener('pointermove', move); p.removeEventListener('pointerup', up); p.removeEventListener('pointercancel', up);
    if (!dragging) return; swiped = true; p.style.transition = '';
    if (dx < -SW / 2) { p.style.transform = `translateX(${-SW}px)`; p.classList.add('open'); openSwipe = p; }
    else { p.style.transform = ''; p.classList.remove('open'); if (openSwipe === p) openSwipe = null; }
  };
  p.addEventListener('pointermove', move); p.addEventListener('pointerup', up); p.addEventListener('pointercancel', up);
});
function toast(msg, undo) {
  const el = $('#toast'); el.innerHTML = `<span>${esc(msg)}</span>`;
  if (undo) { const b = document.createElement('button'); b.textContent = 'Deshacer'; b.onclick = () => { undo(); el.hidden = true; }; el.appendChild(b); }
  el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 6000);
}
function deleteTrip(id) {
  const i = trips.findIndex(t => t.id === id); if (i < 0) return;
  const [t] = trips.splice(i, 1); save(); refresh();
  toast('Viaje eliminado', () => { trips.splice(Math.min(i, trips.length), 0, t); save(); refresh(); });
}

$('#add').onclick = () => openDialog(null, null);
$('#list').addEventListener('click', e => {
  const d = e.target.closest('.del-act'); if (d) { deleteTrip(d.dataset.del); return; }
  const b = e.target.closest('.pass,.tile'); if (!b) return;
  if (swiped) { swiped = false; return; }
  if (b.classList.contains('open')) { closeSwipe(); return; }
  if (openSwipe) closeSwipe();
  if (b.dataset.id) openDialog(b.dataset.id); else { setTab('map'); pickCountry(b.dataset.cc); }
});
function setTab(t) {
  tab = t; document.querySelectorAll('.tabbar button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === t));
  const p = $('#panel'); p.hidden = t === 'map';
  if (t !== 'map') { view = t; $('#ptitle').textContent = t === 'trips' ? 'Mis vuelos' : 'Destinos'; renderList(); p.scrollTop = 0; }
}
document.querySelectorAll('.tabbar button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
$('#lv-country').onclick = () => setLevel('country');
$('#lv-region').onclick = () => setLevel('region');

$('#export').onclick = () => {
  const blob = new Blob([JSON.stringify({ app: 'here', version: 2, trips, regions: manualRegions }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = 'mapamundi-' + new Date().toISOString().slice(0, 10) + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('#import').onclick = () => $('#file').click();
$('#file').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text()); const arr = Array.isArray(d) ? d : d.trips;
    if (!Array.isArray(arr)) throw 0;
    const ok = arr.filter(t => t && t.cc && t.name).map(t => ({ id: t.id || uid(), kind: t.kind === 'city' ? 'city' : 'country', name: String(t.name), cc: String(t.cc), lat: t.lat, lon: t.lon, from: t.from || '', to: t.to || '', note: t.note || '', orig: t.orig && t.orig.cc ? t.orig : null, round: !!t.round }));
    const has = new Set(trips.map(t => t.id));
    trips = trips.concat(ok.filter(t => !has.has(t.id)));
    if (Array.isArray(d.regions)) { const hr = new Set(manualRegions.map(r => r.rid)); d.regions.filter(r => r && r.rid && r.cc && !hr.has(r.rid)).forEach(r => manualRegions.push({ rid: String(r.rid), name: String(r.name || ''), cc: String(r.cc) })); saveRegions(); }
    save(); refresh();
    setInfo(`Importados ${ok.length} viajes.`);
  } catch (err) { setInfo('El archivo no es una copia válida.'); }
  e.target.value = '';
};

// ---------- arranque ----------
trips = load(); manualRegions = loadRegions();
Promise.all(['data/countries.json', 'data/cities.json', 'data/iso.json', 'data/countries110.json', 'data/admin1.json'].map(u => fetch(u).then(r => r.json()))).then(([topo, cs, isoMap, topo110, adm]) => {
  iso = isoMap; cities = cs; cityKeys = cs.map(c => norm(c[0]));
  const codes = new Set(Object.values(iso)); codes.add('XK');
  countryList = [...codes].map(cc => ({ cc, name: cname(cc), key: norm(cname(cc)) }));
  buildRegions(adm); buildMap(topo, topo110); refresh();
}).catch(() => { $('#info').textContent = 'No se pudieron cargar los datos del mapa. Abre la app desde un servidor web (no desde un archivo local).'; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
