'use strict';
const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { say('Browser storage is full or blocked; changes will not be saved.'); } }
};
const CENTER = [12.8456, 77.6603];
const ROUTE = [CENTER, [12.8466, 77.6611], [12.8474, 77.6625], [12.8466, 77.6641], [12.8451, 77.6638], [12.8442, 77.6620], CENTER];
let cfg = store.get('ce_cfg', { demo: true, model: '', version: '1', key: '' });
let logs = store.get('ce_logs', null);
let km = store.get('ce_km', 0);
let mode = 'fleet', running = false, busy = false, source = null, boxes = [], stream = null;
let timer, watch, gps = null, step = 0, epoch = 0, lastSpoken = {}, lastLogged = {}, lastPulse = 0, audio;
const video = document.createElement('video');
video.muted = true; video.playsInline = true;
const canvas = $('view'), ctx = canvas.getContext('2d');
const demoScene = document.createElement('canvas');
demoScene.width = 640; demoScene.height = 480;

const say = t => { $('msg').textContent = t; };
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const isSafe = c => /safe/i.test(c);
function severity(cls, conf) {
  if (isSafe(cls)) return 0;
  const base = /manhole|drain/i.test(cls) ? 10 : /pothole/i.test(cls) ? 9 : /broken|tile/i.test(cls) ? 7 : /crack/i.test(cls) ? 4 : 6;
  return Math.max(1, Math.round(base * (0.7 + 0.3 * conf)));
}
const color = s => s === 0 ? '#10b981' : s >= 8 ? '#ff4d5e' : s >= 5 ? '#ff9a2e' : '#ffd21f';

/* Demo scenes: a drawn pavement with a matching simulated detection */
const DEMO = [
  { class: 'Safe Walkway', confidence: .98, x: 330, y: 365, width: 260, height: 180 },
  { class: 'Broken Tile', confidence: .92, x: 330, y: 330, width: 190, height: 130 },
  { class: 'Minor Crack', confidence: .81, x: 270, y: 310, width: 160, height: 190 },
  { class: 'Open Manhole', confidence: .96, x: 340, y: 340, width: 180, height: 110 },
  { class: 'Pothole', confidence: .89, x: 300, y: 350, width: 220, height: 120 }
];
const grain = document.createElement('canvas');
grain.width = 640; grain.height = 480;
for (let i = 0, g = grain.getContext('2d'); i < 14000; i++) { g.fillStyle = Math.random() < .5 ? '#0003' : '#fff2'; g.fillRect(Math.random() * 640, 150 + Math.random() * 330, 2, 1); }
function poly(g, fill, pts) { g.fillStyle = fill; g.beginPath(); pts.forEach(([x, y]) => g.lineTo(x, y)); g.closePath(); g.fill(); }
function grad(g, y0, y1, a, b) { const f = g.createLinearGradient(0, y0, 0, y1); f.addColorStop(0, a); f.addColorStop(1, b); return f; }
function drawScene(c, p, t = 0) {
  const g = c.getContext('2d'), H = 150;
  const at = (u, d) => [320 + u * 460 * d, H + 330 * d];
  g.fillStyle = grad(g, 0, H, '#35485f', '#c3a58c'); g.fillRect(0, 0, 640, H);
  [90, 60, 105, 40, 30, 55, 95, 70].forEach((h, i) => { g.fillStyle = i % 2 ? '#2b3240' : '#353c49'; g.fillRect(i * 82, H - h, 76, h); });
  g.fillStyle = grad(g, H, 480, '#77746c', '#48463f'); g.fillRect(0, H, 640, 330);
  poly(g, grad(g, H, 480, '#565a61', '#2a2c31'), [[320, H], at(-.36, 1), [0, 480], [0, H + 45]]);
  poly(g, grad(g, H, 480, '#b8b2a6', '#8d877c'), [[320, H], at(.8, 1), at(-.36, 1)]);
  poly(g, '#ddd8ca', [[320, H], at(-.36, 1), at(-.42, 1)]);
  poly(g, '#d2a32f', [[320, H], at(.6, 1), at(.46, 1)]);
  g.strokeStyle = '#4a453c80'; g.lineWidth = 1.5;
  const line = (a, b) => { g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); };
  for (let u = -.36; u <= .8; u += .165) line([320, H], at(u, 1));
  for (let d = .06; d <= 1; d *= 1.3) line(at(-.36, d), at(.8, d));
  for (let i = 0; i < 6; i++) { const d = ((i / 6 + t / 2400) % 1) ** 2, e = d * 1.18 + .006; poly(g, '#e8e4d6', [at(-.7, d), at(-.66, d), at(-.66, e), at(-.7, e)]); }
  g.drawImage(grain, 0, 0);
  if (isSafe(p.class)) return;
  const { x, y, width: w, height: h } = p;
  const jag = [1, .8, .95, .7, 1, .85, .72, .92, .78, .98, .7, .9];
  const blob = (k, fill, dy = 0) => poly(g, fill, jag.map((r, i) => [x + Math.cos(i * .524) * r * w * k, y + dy + Math.sin(i * .524) * r * h * k]));
  if (/Manhole|Pothole/.test(p.class)) { blob(.48, '#bdb6a8'); blob(.43, '#4a433a'); blob(.36, '#0b0a09', 6); }
  else {
    if (/Broken/.test(p.class)) { blob(.44, '#5d574d'); blob(.2, '#3a362f', 8); }
    g.strokeStyle = '#1c1a17';
    for (const [dx, dy] of [[-.48, -.45], [.46, .47], [.45, -.3], [-.3, .4]]) {
      g.lineWidth = 3; g.beginPath(); g.moveTo(x, y);
      for (let i = 1; i <= 5; i++) g.lineTo(x + dx * w * i / 5 + (i % 2 ? 7 : -5), y + dy * h * i / 5);
      g.stroke();
    }
  }
}

function draw(t = 0) {
  if (!source) drawScene(demoScene, DEMO[step % DEMO.length], t);
  const img = source === 'video' ? video : source || demoScene;
  const w = img.videoWidth || img.width, h = img.videoHeight || img.height;
  if (!w) return;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  canvas.style.objectFit = source ? 'contain' : 'cover';
  ctx.drawImage(img, 0, 0, w, h);
  const u = w / 640;
  ctx.font = `600 ${13 * u}px 'JetBrains Mono', monospace`;
  for (const p of boxes) {
    const x = p.x - p.width / 2, y = p.y - p.height / 2, col = color(severity(p.class, p.confidence));
    ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = 12;
    ctx.lineWidth = u; ctx.globalAlpha = .4; ctx.strokeRect(x, y, p.width, p.height); ctx.globalAlpha = 1;
    ctx.lineWidth = 3 * u; ctx.beginPath();
    const L = Math.min(p.width, p.height) * .22;
    for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + p.width, y, -1, 1], [x, y + p.height, 1, -1], [x + p.width, y + p.height, -1, -1]]) { ctx.moveTo(cx + sx * L, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + sy * L); }
    ctx.stroke();
    ctx.lineWidth = u; ctx.beginPath(); ctx.arc(p.x, p.y, 9 * u, 0, 7);
    ctx.moveTo(p.x - 16 * u, p.y); ctx.lineTo(p.x + 16 * u, p.y); ctx.moveTo(p.x, p.y - 16 * u); ctx.lineTo(p.x, p.y + 16 * u); ctx.stroke();
    ctx.shadowBlur = 0;
    const text = `${p.class.toUpperCase()} ${Math.round(p.confidence * 100)}%${p.sim ? ' SIM' : ''}`;
    const ty = Math.max(0, y - 22 * u);
    ctx.fillStyle = col; ctx.fillRect(x, ty, ctx.measureText(text).width + 12 * u, 20 * u);
    ctx.fillStyle = '#060911'; ctx.fillText(text, x + 6 * u, ty + 14 * u);
  }
}
let frames = 0, since = 0;
function loop(t = 0) {
  if (!source || source === 'video') draw(matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : t);
  frames++;
  if (t - since > 500) {
    const top = Math.max(0, ...boxes.map(p => p.confidence));
    const pos = cfg.demo ? ROUTE[step % ROUTE.length] : gps;
    $('hudModel').textContent = cfg.demo ? 'MODEL: DEMO SIMULATION' : `MODEL: ${cfg.model || 'NOT SET'} v${cfg.version}`;
    $('hudFps').textContent = `VIEW ${Math.round(frames * 1000 / (t - since))} FPS`;
    $('hudConf').textContent = `CONFIDENCE: ${top ? (top * 100).toFixed(1) + '%' : '—'}`;
    $('hudGps').textContent = pos ? `GPS: ${pos[0].toFixed(4)}° N, ${pos[1].toFixed(4)}° E${cfg.demo ? ' (SIM)' : ''}` : 'GPS: NO FIX';
    $('vp').classList.toggle('on', running);
    frames = 0; since = t;
  }
  requestAnimationFrame(loop);
}

async function infer() {
  if (cfg.demo) {
    const p = DEMO[step % DEMO.length];
    if (!source) drawScene(demoScene, p);
    const sx = canvas.width / 640, sy = canvas.height / 480;
    return [{ ...p, x: p.x * sx, y: p.y * sy, width: p.width * sx, height: p.height * sy, sim: true }];
  }
  if (!cfg.model || !cfg.key) throw new Error('Add your model ID and API key in Settings.');
  if (!source) throw new Error('Start the camera or upload a photo first.');
  const img = source === 'video' ? video : source;
  const w = img.videoWidth || img.width, h = img.videoHeight || img.height;
  if (!w) throw new Error('Camera is not ready yet.');
  const shot = document.createElement('canvas');
  shot.width = w; shot.height = h;
  shot.getContext('2d').drawImage(img, 0, 0);
  // Paste inside your existing async infer(), replacing the direct Roboflow fetch() call.
// If your code names the response something other than `response`, keep your name.
const res = await fetch('/api/infer', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    model: cfg.model,
    version: cfg.version,
    api_key: cfg.key,
    image: shot.toDataURL('image/jpeg', 0.8).split(',')[1]
  })
});

  if (!res.ok) throw new Error(`Roboflow returned ${res.status}. Check model ID, version and key.`);
  return (await res.json()).predictions || [];
}

async function scanOnce() {
  if (busy) return;
  busy = true;
  const run = epoch;
  try {
    const found = await infer();
    if (run !== epoch) return;
    boxes = found.filter(p => p.confidence >= .4);
    draw();
    const hazards = boxes.filter(p => !isSafe(p.class)).sort((a, b) => severity(b.class, b.confidence) - severity(a.class, a.confidence));
    if (mode === 'fleet') hazards.forEach(logHazard);
    else assist(hazards[0], boxes.some(p => isSafe(p.class)));
    say(cfg.demo ? 'Demo mode: these detections are simulated, not real.' : `${boxes.length} detection(s).`);
  } catch (e) {
    if (run !== epoch) return;
    boxes = []; draw();
    say(e.name === 'TimeoutError' ? 'Roboflow took too long. Check your connection.' : e.message);
    if (mode === 'assist') { banner('danger', 'CANNOT CHECK PATH — STOP'); speak('Stop. I cannot check the path.', 'error'); }
  } finally { busy = false; }
}

/* Assist mode */
function banner(cls, text) { $('banner').className = cls; $('banner').textContent = text; }
function speak(text, key) {
  if (Date.now() - (lastSpoken[key] || 0) < 7000 || !window.speechSynthesis) return false;
  lastSpoken[key] = Date.now();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance((cfg.demo ? 'Demo. ' : '') + text);
  u.onstart = () => $('voice').classList.add('talking');
  u.onend = u.onerror = () => $('voice').classList.remove('talking');
  $('said').textContent = u.text;
  speechSynthesis.speak(u);
  return true;
}
function assist(p, seenSafe) {
  if (p) {
    banner('danger', 'HAZARD AHEAD — STOP');
    const where = p.x < canvas.width / 3 ? 'to your left' : p.x > canvas.width * 2 / 3 ? 'to your right' : 'directly ahead';
    const serious = severity(p.class, p.confidence) >= 8;
    if (speak(`${serious ? 'Danger' : 'Caution'}: ${p.class} detected ${where}. ${serious ? 'Stop.' : 'Step carefully.'}`, p.class)) navigator.vibrate?.(serious ? [400, 100, 400] : [200, 100, 200]);
  } else if (seenSafe) {
    banner('safe', 'SAFE PATH CLEAR');
    pulse();
  } else {
    banner('idle', 'PATH UNCONFIRMED — GO SLOWLY');
    speak('Path not confirmed. Go slowly.', 'unknown');
  }
}
function pulse() {
  if (!audio || Date.now() - lastPulse < 4000) return;
  lastPulse = Date.now();
  const o = audio.createOscillator(), g = audio.createGain();
  o.frequency.value = 660; g.gain.value = .04;
  o.connect(g).connect(audio.destination);
  o.start(); o.stop(audio.currentTime + .12);
}

/* Logging */
function thumb(p) {
  const c = document.createElement('canvas'); c.width = 128; c.height = 96;
  const img = source === 'video' ? video : source || demoScene;
  const x = Math.max(0, p.x - p.width / 2), y = Math.max(0, p.y - p.height / 2);
  c.getContext('2d').drawImage(img, x, y, p.width, p.height, 0, 0, 128, 96);
  return c.toDataURL('image/jpeg', .6);
}
function logHazard(p) {
  // One entry per hazard class every 15 s while patrolling
  if (running && Date.now() - (lastLogged[p.class] || 0) < 15000) return;
  lastLogged[p.class] = Date.now();
  const still = source && source !== 'video';
  const pos = cfg.demo ? ROUTE[step % ROUTE.length] : still ? null : gps;
  logs.unshift({ type: p.class, conf: p.confidence, sev: severity(p.class, p.confidence), lat: pos?.[0] ?? null, lng: pos?.[1] ?? null, time: new Date().toISOString(), status: 'Pending Dispatch', src: cfg.demo ? 'Simulated' : 'Roboflow', img: thumb(p) });
  logs = logs.slice(0, 100);
  render();
}
function samples() {
  return [['Broken Tile', .92, 12.8461, 77.6607], ['Open Manhole', .96, 12.8473, 77.6623], ['Minor Crack', .81, 12.8465, 77.6640], ['Pothole', .89, 12.8445, 77.6627]].map(([type, conf, lat, lng], i) => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 480;
    const d = DEMO.find(x => x.class === type); drawScene(c, d);
    const t = document.createElement('canvas'); t.width = 128; t.height = 96;
    t.getContext('2d').drawImage(c, d.x - d.width / 2, d.y - d.height / 2, d.width, d.height, 0, 0, 128, 96);
    return { type, conf, sev: severity(type, conf), lat, lng, time: new Date(Date.now() - (i + 1) * 9e5).toISOString(), status: 'Pending Dispatch', src: 'Sample', img: t.toDataURL('image/jpeg', .6) };
  });
}

let theme = store.get('ce_theme', 'dark') === 'light' ? 'light' : 'dark';
function applyTheme() {
  document.documentElement.dataset.theme = theme;
  $('theme').textContent = theme === 'light' ? 'Dark theme' : 'Light theme';
}
$('theme').onclick = () => { theme = theme === 'light' ? 'dark' : 'light'; store.set('ce_theme', theme); applyTheme(); basemap(); };
applyTheme();
let map, pins, chart, base;
function basemap() {
  if (!map) return;
  base?.remove(); base = null;
  if (cfg.carto) base = L.tileLayer(`https://{s}.basemaps.cartocdn.com/${theme}_all/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(cfg.carto)}`, { attribution: '© OpenStreetMap contributors © CARTO' }).addTo(map);
  else try { base = L.maplibreGL({ style: `https://tiles.openfreemap.org/styles/${theme === 'light' ? 'positron' : 'dark'}`, attribution: 'OpenFreeMap © OpenMapTiles © OpenStreetMap contributors' }).addTo(map); }
  catch { say('Dark basemap could not load. Pins and route still work.'); }
}
if (window.L) {
  map = L.map('map', { zoomControl: false, zoomSnap: .25 }).fitBounds(ROUTE, { padding: [36, 36] });
  L.control.zoom({ position: 'bottomleft' }).addTo(map);
  map.attributionControl.setPrefix(false);
  basemap();
  L.polyline(ROUTE, { color: '#5b9dff', weight: 2, dashArray: '6 8' }).addTo(map).bindTooltip('Demo patrol route');
  pins = L.layerGroup().addTo(map);
} else $('map').textContent = 'Map could not load. Check your connection.';
let van, trail, follow = true;
function focusHazard(e) {
  const l = logs[e.target.closest('li[data-i]')?.dataset.i];
  if (!map || l?.lat == null) return;
  follow = false;
  map.setView([l.lat, l.lng], 18);
  L.popup().setLatLng([l.lat, l.lng]).setContent(`${esc(l.type)}, severity ${l.sev}/10`).openOn(map);
}
$('recent').onclick = focusHazard;
$('recent').onkeydown = e => { if (e.key === 'Enter') focusHazard(e); };
$('fit').onclick = () => {
  const pts = logs.filter(l => l.lat != null).map(l => [l.lat, l.lng]);
  if (!map || !pts.length) return say('No located hazards to show.');
  follow = false; map.fitBounds(pts, { padding: [32, 32], maxZoom: 17 });
};
$('recenter').onclick = () => { follow = true; if (van) map.setView(van.getLatLng(), 17); else map?.fitBounds(ROUTE, { padding: [36, 36] }); };
if (map) new ResizeObserver(() => { map.invalidateSize(); if (!van) map.fitBounds(ROUTE, { padding: [36, 36] }); }).observe($('mapwrap'));

function render() {
  store.set('ce_logs', logs);
  $('sDist').textContent = km.toFixed(2);
  $('sDef').textContent = logs.length;
  $('sCrit').textContent = logs.filter(l => l.sev >= 8).length;
  $('sHrs').textContent = (km / 2 + logs.length * 5 / 60).toFixed(1);
  $('rows').innerHTML = logs.map(l => `<tr><td><img src="${esc(l.img)}" alt="${esc(l.type)}"></td><td>${esc(l.type)}<br>${Math.round(l.conf * 100)}%</td><td><span class="pill" style="color:${color(l.sev)}">${l.sev}/10</span></td><td class="mono">${l.lat == null ? 'No GPS' : `${l.lat.toFixed(5)}, ${l.lng.toFixed(5)}`}</td><td>${new Date(l.time).toLocaleString()}</td><td><span class="pill ${l.status === 'Pending Dispatch' ? 'wait' : 'done'}">${esc(l.status)}</span></td><td>${esc(l.src)}</td></tr>`).join('') || '<tr><td colspan="7">No hazards logged. Start scanning or load the sample patrol.</td></tr>';
  $('recent').innerHTML = logs.slice(0, 3).map((l, i) => `<li tabindex="0" data-i="${i}"><img src="${esc(l.img)}" alt=""><span>${esc(l.type)}<small>${new Date(l.time).toLocaleTimeString()} · ${esc(l.src)}</small></span><b style="color:${color(l.sev)}">${l.sev}/10</b></li>`).join('') || '<li>No detections yet.</li>';
  $('pageNote').textContent = logs.some(l => l.src !== 'Roboflow') ? 'Figures include sample or simulated data. Hours saved is an estimate.' : 'Hours saved is an estimate.';
  $('mDist').textContent = km.toFixed(2);
  $('mDef').textContent = logs.length;
  $('mCrit').textContent = logs.filter(l => l.sev >= 8).length;
  pins?.clearLayers();
  if (pins) logs.filter(l => l.lat != null).forEach(l => L.circleMarker([l.lat, l.lng], { radius: l.sev >= 8 ? 11 : 8, color: color(l.sev), weight: 2, fillOpacity: .75 }).bindPopup(`${esc(l.type)}, severity ${l.sev}/10 (${esc(l.src)})`).addTo(pins));
  if (window.Chart) {
    const types = [...new Set(logs.map(l => l.type))];
    const data = { labels: types, datasets: [['Minor (1–4)', 1, 4], ['Moderate (5–7)', 5, 7], ['Critical (8–10)', 8, 10]].map(([label, lo, hi]) => ({ label, backgroundColor: color(lo === 1 ? 1 : lo), data: types.map(t => logs.filter(l => l.type === t && l.sev >= lo && l.sev <= hi).length) })) };
    if (chart) { chart.data = data; chart.update(); }
    else chart = new Chart($('chart'), { type: 'bar', data, options: { maintainAspectRatio: false, color: '#808a9d', scales: { x: { stacked: true, ticks: { color: '#808a9d' } }, y: { stacked: true, ticks: { color: '#808a9d', precision: 0 } } } } });
  }
}

/* Movement */
function metres(a, b) { return Math.hypot(a[0] - b[0], (a[1] - b[1]) * .975) * 111320; }
function moved(pos) {
  if (!map) return;
  if (van) van.setLatLng(pos); else van = L.marker(pos, { icon: L.divIcon({ html: '', className: 'van', iconSize: [18, 18] }) }).addTo(map);
  if (follow) map.panTo(pos);
}
function tick() {
  if (cfg.demo) {
    step++;
    if (mode === 'fleet') { const a = ROUTE[(step - 1) % ROUTE.length], b = ROUTE[step % ROUTE.length]; km += metres(a, b) / 1000; store.set('ce_km', km); moved(b); render(); }
  }
  scanOnce();
}
function start() {
  if (!cfg.demo && source !== 'video') return source ? scanOnce() : say('Start the camera or upload a photo first.');
  running = true; follow = true; $('state').textContent = 'Scanning'; $('state').className = 'live'; $('scan').textContent = 'Stop scanning';
  audio = audio || (window.AudioContext && new AudioContext());
  audio?.resume();
  if (mode === 'assist') { lastSpoken = {}; speak('Scanning started. Keep using your cane or guide.', 'start'); }
  if (!cfg.demo && navigator.geolocation) watch = navigator.geolocation.watchPosition(({ coords }) => {
    if (coords.accuracy > 50) return;
    const pos = [coords.latitude, coords.longitude];
    if (gps && mode === 'fleet' && metres(gps, pos) > 5) { km += metres(gps, pos) / 1000; store.set('ce_km', km); trail?.addLatLng(pos); render(); }
    gps = pos;
    if (map && !trail) trail = L.polyline([pos], { color: '#10b981' }).addTo(map);
    moved(pos);
  }, () => say('Location unavailable. Hazards will be logged without GPS.'), { enableHighAccuracy: true });
  timer = setInterval(tick, 3000);
  setTimeout(() => running && scanOnce(), 300);
}
function stop() {
  running = false; epoch++; clearInterval(timer);
  if (watch != null) navigator.geolocation.clearWatch(watch);
  watch = null; gps = null;
  window.speechSynthesis?.cancel();
  $('voice').classList.remove('talking');
  $('scan').textContent = 'Start scanning';
  banner('idle', 'NOT SCANNING');
  $('state').textContent = 'Idle'; $('state').className = '';
}
function stopCamera() { stream?.getTracks().forEach(t => t.stop()); stream = null; }

$('scan').onclick = () => running ? stop() : start();
$('cam').onclick = async () => {
  try {
    stop(); stopCamera();
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    video.srcObject = stream; await video.play();
    source = 'video'; boxes = [];
    say('Camera on. Press Start scanning.');
  } catch { stopCamera(); say('Camera unavailable or permission denied. Use Upload photo instead.'); }
};
$('file').onchange = e => {
  const f = e.target.files[0];
  if (!f) return;
  stop(); stopCamera();
  const img = new Image(), url = URL.createObjectURL(f);
  img.onload = () => {
    URL.revokeObjectURL(url);
    const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = img.width * scale; c.height = img.height * scale;
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    source = c; boxes = []; draw(); lastLogged = {};
    if (cfg.demo) step = 1;
    scanOnce();
  };
  img.onerror = () => { URL.revokeObjectURL(url); say('That file is not a readable image. Try a JPG or PNG.'); };
  img.src = url;
  e.target.value = '';
};
document.querySelector('label.btn').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } };

const SUBS = { patrol: 'Live footpath inspection', reports: 'Review, export and dispatch logged hazards', insights: 'Patrol performance and defect trends' };
function showTab(name) {
  $('pageTitle').textContent = name[0].toUpperCase() + name.slice(1);
  $('pageSub').textContent = SUBS[name];
  document.querySelectorAll('[data-view]').forEach(v => v.hidden = v.dataset.view !== name);
  document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === name));
  if (name === 'patrol') map?.invalidateSize();
}
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => showTab(b.dataset.tab));
function setMode(m) {
  showTab('patrol');
  stop(); mode = m;
  const a = m === 'assist';
  document.body.classList.toggle('assist', a);
  $('banner').hidden = $('safety').hidden = $('voice').hidden = !a;
  $('mFleet').setAttribute('aria-pressed', !a);
  $('mAssist').setAttribute('aria-pressed', a);
  if (!a) map?.invalidateSize();
}
$('mFleet').onclick = () => setMode('fleet');
$('mAssist').onclick = () => { setMode('assist'); speak('Pedestrian assist mode. Press start scanning.', 'mode'); };

$('openSettings').onclick = () => {
  stop();
  $('demo').checked = cfg.demo; $('model').value = cfg.model; $('version').value = cfg.version; $('key').value = cfg.key; $('carto').value = cfg.carto || '';
  $('settings').returnValue = ''; $('settings').showModal();
};
$('settings').onclose = () => {
  if ($('settings').returnValue !== 'save') return;
  cfg = { demo: $('demo').checked, model: $('model').value.trim(), version: $('version').value.trim() || '1', key: $('key').value.trim(), carto: $('carto').value.trim() };
  basemap();
  store.set('ce_cfg', cfg); boxes = []; draw();
  say(cfg.demo ? 'Demo mode on.' : 'Live detection on. Start the camera or upload a photo.');
};
$('dispatch').onclick = () => {
  const n = logs.filter(l => l.status === 'Pending Dispatch').length;
  if (!n) return say('There are no pending hazards to dispatch.');
  $('confirmText').textContent = `Mark ${n} pending hazard(s) as dispatched? This is a simulation: nothing is sent to any authority. Export the CSV to file a real complaint.`;
  $('confirm').returnValue = ''; $('confirm').showModal();
};
$('confirm').onclose = () => {
  if ($('confirm').returnValue !== 'ok') return;
  logs.forEach(l => l.status = 'Dispatched (simulated)'); render();
};
$('csv').onclick = () => {
  const cell = v => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
  const rows = [['Hazard', 'Confidence', 'Severity', 'Latitude', 'Longitude', 'Timestamp', 'Ward status', 'Source'], ...logs.map(l => [l.type, l.conf, l.sev, l.lat, l.lng, l.time, l.status, l.src])];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rows.map(r => r.map(cell).join(',')).join('\n')], { type: 'text/csv' }));
  a.download = 'civiceye-report.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('sample').onclick = () => { logs = [...samples(), ...logs.filter(l => l.src !== 'Sample')]; render(); };
$('clear').onclick = () => { logs = []; km = 0; store.set('ce_km', 0); render(); };

if (!logs) logs = samples();
drawScene(demoScene, DEMO[1]); draw(); render(); loop();
say(cfg.demo ? 'Demo mode: press Start scanning to see simulated detections.' : 'Start the camera or upload a photo.');
