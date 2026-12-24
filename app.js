const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
const cfg = Object.assign({ model: 'merone-eye/indian-potholes-a5ywf-2-rfdetr-small-t1', version: '2', key: '', conf: 30 }, store.get('ce_cfg', {}));
if (cfg.demo === undefined) cfg.demo = !cfg.key;
let logs = store.get('ce_logs', []), source = null, scanning = false, busy = false, muted = false, lastSpoke = 0, timer, seq = 0, photoGps = null, lastPoint = null;
const seen = {};

const map = L.map('map').setView([12.8452, 77.6602], 16);
L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', { attribution: '© OpenStreetMap © CARTO', maxZoom: 19 }).addTo(map);
const pins = L.layerGroup().addTo(map);

// Coordinates come only from the photo's EXIF or the device. Never invented.
const point = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
const liveGps = () => new Promise(done => {
  const none = () => done({ at: null, status: 'GPS unavailable' });
  if (!navigator.geolocation) return none();
  navigator.geolocation.getCurrentPosition(
    p => done({ at: point(p.coords.latitude, p.coords.longitude), status: 'Live GPS' }),
    none, { enableHighAccuracy: true, maximumAge: 5000, timeout: 8000 });
});
async function exifGps(file) {
  try {
    const g = await exifr.gps(file);
    const at = g && point(g.latitude, g.longitude);
    if (at) return { at, status: 'Photo EXIF GPS' };
  } catch (e) { console.warn('EXIF read failed:', e.message); }
  return { at: null, status: 'No GPS metadata' };
}
// Entries saved by the old version may hold made-up or wrong coordinates
logs.forEach(l => { if (!l.locationStatus) { l.lat = l.lng = null; l.locationStatus = 'Location unverified (old entry)'; } });
store.set('ce_logs', logs);
const name = l => l.cls || l.class || l.label || l.type || 'hazard';
const banner = t => { $('banner').textContent = t; $('banner').hidden = !t; };

const color = s => s >= 8 ? '#ff4d5e' : s >= 5 ? '#ff9a2e' : '#ffd60a';
const esc = t => String(t).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const status = t => $('status').textContent = t;

function render() {
  pins.clearLayers();
  logs.filter(l => !l.demo && point(l.lat, l.lng)).forEach(l => L.circleMarker([l.lat, l.lng], { radius: 9, color: color(l.sev), fillOpacity: .8 })
    .bindPopup(`${esc(name(l))} · ${l.sev}/10`).addTo(pins));
  $('feed').innerHTML = logs.slice().reverse().slice(0, 20).map(l =>
    `<li><img src="${l.thumb}" alt=""><span>${esc(name(l))} · ${l.conf}%${l.demo ? ' (demo)' : ''}<br><small>${new Date(l.time).toLocaleString()} · ${esc(l.locationStatus)}</small></span><b style="background:${color(l.sev)}">${l.sev}/10</b></li>`).join('') || '<li>No detections yet.</li>';
  $('count').textContent = logs.length;
  $('crit').textContent = logs.filter(l => l.sev >= 8).length;
}

// Estimate from box size, confidence and hazard type
const severity = (p, w, h) => Math.max(1, Math.min(10, Math.round(2 + Math.sqrt(p.width * p.height / (w * h)) * 8 + p.confidence * 2 + (/pothole/i.test(p.class) ? 1 : 0))));

function grab() {
  const el = source === 'video' ? $('video') : $('photo');
  const w = el.videoWidth || el.naturalWidth, h = el.videoHeight || el.naturalHeight;
  if (!w) return null;
  const k = Math.min(1, 1024 / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(el, 0, 0, c.width, c.height);
  return c;
}

async function infer() {
  if (busy) return;
  const shot = source && grab();
  if (!shot) return status('Upload a photo or start the camera first.');
  if (!cfg.demo && !cfg.key) return status('Add your API key in Settings.');
  busy = true; $('state').textContent = 'Analysing';
  const job = seq;
  // Read the position when the frame is taken, not after analysis
  const where = source === 'video' ? liveGps() : photoGps;
  try {
    let data;
    if (cfg.demo) {
      data = { predictions: [{ x: shot.width * .5, y: shot.height * .7, width: shot.width * .3, height: shot.height * .2, class: 'Potholes', confidence: .91 }] };
    } else {
      const r = await fetch('/api/infer', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: cfg.model, version: cfg.version, api_key: cfg.key, image: shot.toDataURL('image/jpeg', .8).split(',')[1] })
      });
      data = await r.json().catch(() => ({ error: `Server returned ${r.status}. Check that api/infer.js is deployed.` }));
      if (!r.ok) {
        if (data.tried) console.warn(data.tried.join('\n'));
        throw new Error(data.error || 'Request failed: ' + r.status);
      }
    }
    const loc = await where;
    if (job === seq) show(shot, data.predictions || [], loc);
  } catch (err) {
    status(err.message);
    stop();
  } finally {
    busy = false; $('state').textContent = scanning ? 'Scanning' : 'Idle';
    if (job !== seq && source === 'photo') infer(); // a newer photo arrived meanwhile
  }
}

function show(shot, all, loc) {
  const found = all.filter(p => p.confidence * 100 >= cfg.conf);
  found.forEach(p => p.class = p.class || p.label || p.type || 'hazard');
  const c = $('overlay'), g = c.getContext('2d'), W = c.width = shot.width, H = c.height = shot.height;
  g.lineWidth = Math.max(2, W / 250);
  g.font = `${Math.max(14, W / 40)}px monospace`;
  if (!found.length) {
    $('alertText').textContent = 'No hazard detected. Stay alert.';
    return status(`No hazards detected above ${cfg.conf}% confidence — try lowering threshold in Settings`);
  }
  found.forEach(p => {
    const sev = severity(p, W, H), x = p.x - p.width / 2, y = p.y - p.height / 2;
    const text = `${p.class} ${Math.round(p.confidence * 100)}% S${sev}`;
    g.strokeStyle = g.fillStyle = color(sev);
    g.strokeRect(x, y, p.width, p.height);
    const ty = Math.max(y - 6, 24);
    g.fillRect(x, ty - 20, g.measureText(text).width + 8, 26);
    g.fillStyle = '#000'; g.fillText(text, x + 4, ty);
  });
  status(`${found.length} hazard(s) detected${cfg.demo ? ' (DEMO, not real)' : ''}.`);
  const top = found.reduce((a, b) => severity(b, W, H) > severity(a, W, H) ? b : a);
  const msg = `Caution. ${top.class} ahead.`;
  $('alertText').textContent = msg;
  speak(msg);
  const thumb = document.createElement('canvas');
  thumb.width = 96; thumb.height = 72;
  thumb.getContext('2d').drawImage(shot, 0, 0, 96, 72);
  let added = 0;
  found.forEach(p => {
    if (source === 'video' && Date.now() - (seen[p.class] || 0) < 8000) return;
    if (source === 'video') seen[p.class] = Date.now();
    added++;
    logs.push({ time: Date.now(), cls: p.class, conf: Math.round(p.confidence * 100), sev: severity(p, W, H), lat: loc.at?.[0] ?? null, lng: loc.at?.[1] ?? null, locationStatus: loc.status, demo: cfg.demo, thumb: thumb.toDataURL('image/jpeg', .6) });
  });
  logs = logs.slice(-100);
  store.set('ce_logs', logs);
  render();
  if (!added) return;
  if (cfg.demo) return banner('Demo detection: logged to catalogue, omitted from map');
  if (!loc.at) return banner(`Logged to catalogue (${loc.status === 'No GPS metadata' ? 'no GPS metadata' : loc.status} — omitted from map)`);
  banner('');
  lastPoint = loc.at;
  map.setView(lastPoint, 17);
}

function speak(t) {
  const s = window.speechSynthesis;
  if (!s || muted || document.body.dataset.view !== 'assist' || s.speaking || Date.now() - lastSpoke < 5000) return;
  lastSpoke = Date.now();
  s.speak(new SpeechSynthesisUtterance(t));
}

function stop() {
  scanning = false; clearInterval(timer);
  $('scan').textContent = 'Start scanning';
}
function reset(kind) {
  stop();
  seq++;
  banner('');
  $('video').srcObject?.getTracks().forEach(t => t.stop());
  $('video').srcObject = null;
  source = kind;
  $('video').hidden = kind !== 'video';
  $('photo').hidden = kind !== 'photo';
  $('overlay').width = $('overlay').width;
}

$('useCam').onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    reset('video');
    liveGps(); // ask for location permission now
    $('video').srcObject = stream;
    await $('video').play();
    status('Camera ready. Press Start scanning.');
  } catch (e) { status('Camera unavailable: ' + e.message); }
};
$('file').onchange = e => {
  const f = e.target.files[0];
  if (!f) return;
  reset('photo');
  photoGps = exifGps(f);
  $('photo').onload = infer;
  $('photo').onerror = () => status('That image format could not be opened. Try JPG or PNG.');
  $('photo').src = URL.createObjectURL(f);
  e.target.value = '';
};
$('scan').onclick = () => {
  if (scanning) { stop(); $('state').textContent = 'Idle'; return; }
  if (source !== 'video') return infer();
  scanning = true; $('scan').textContent = 'Stop scanning';
  infer(); timer = setInterval(infer, 2500);
};

document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  document.body.dataset.view = b.dataset.v;
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('on', x === b));
  $('title').textContent = b.textContent.slice(3);
  setTimeout(() => { map.invalidateSize(); if (lastPoint) map.setView(lastPoint, 17); }, 50);
});
const theme = light => {
  document.documentElement.classList.toggle('light', light);
  $('theme').textContent = light ? 'Dark theme' : 'Light theme';
  store.set('ce_light', light);
};
$('theme').onclick = () => theme(!document.documentElement.classList.contains('light'));
$('mute').onclick = () => {
  muted = !muted;
  if (muted) window.speechSynthesis?.cancel();
  $('mute').textContent = muted ? 'Unmute voice' : 'Mute voice';
};

const tag = () => $('tag').textContent = cfg.demo ? 'DEMO MODE' : cfg.model.split('/').pop();
$('openSet').onclick = () => {
  ['model', 'version', 'key', 'conf'].forEach(k => $(k).value = cfg[k]);
  $('demo').checked = cfg.demo;
  $('confOut').textContent = cfg.conf;
  $('set').showModal();
};
$('conf').oninput = e => $('confOut').textContent = e.target.value;
$('key').oninput = e => { if (e.target.value) $('demo').checked = false; };
$('save').onclick = () => {
  ['model', 'version', 'key'].forEach(k => cfg[k] = $(k).value.trim());
  cfg.conf = +$('conf').value;
  cfg.demo = $('demo').checked;
  store.set('ce_cfg', cfg);
  tag(); $('set').close();
};

$('csv').onclick = () => {
  const cell = v => `"${(typeof v === 'string' ? v.replace(/^[=+\-@]/, "'$&") : String(v ?? '')).replace(/"/g, '""')}"`;
  const rows = [['time', 'class', 'confidence', 'severity', 'lat', 'lng', 'location_status', 'demo'],
    ...logs.map(l => [new Date(l.time).toISOString(), name(l), l.conf, l.sev, l.lat, l.lng, l.locationStatus, l.demo])];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rows.map(r => r.map(cell).join(',')).join('\n')], { type: 'text/csv' }));
  a.download = 'civiceye-detections.csv';
  a.click();
};
$('clear').onclick = () => { if (confirm('Delete all detections?')) { logs = []; store.set('ce_logs', logs); render(); } };

theme(store.get('ce_light', false));
tag(); render();
