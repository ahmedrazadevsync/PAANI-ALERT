// Shared by the public page and the manager page.
const FAULTS = {
  no_water:    { icon: '🚱', en: 'No water',         ur: 'پانی نہیں آ رہا' },
  leak:        { icon: '💦', en: 'Leak',             ur: 'پانی لیک ہو رہا ہے' },
  broken_tap:  { icon: '🔧', en: 'Broken tap',       ur: 'نل ٹوٹا ہوا ہے' },
  dirty_water: { icon: '🟤', en: 'Dirty water',      ur: 'پانی گندا ہے' },
  electric:    { icon: '⚡', en: 'Electric problem', ur: 'بجلی کا مسئلہ' },
  other:       { icon: '❓', en: 'Other',            ur: 'کوئی اور مسئلہ' },
};

const STATES = {
  new:      { cls: 'new',      mark: '!', label: 'Fault reported' },
  assigned: { cls: 'assigned', mark: '…', label: 'Being repaired' },
  ok:       { cls: 'ok',       mark: '✓', label: 'No open fault' },
};

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const sampleTag = (row) => (row.is_sample ? ' <span class="tag">Sample</span>' : '');

const configured = /^https?:\/\//.test(window.PAANI_CONFIG.url);
const db = configured ? supabase.createClient(window.PAANI_CONFIG.url, window.PAANI_CONFIG.key) : null;

function pointState(point) {
  if (point.new_count > 0) return STATES.new;
  if (point.assigned_count > 0) return STATES.assigned;
  return STATES.ok;
}

async function loadPoints() {
  const { data, error } = await db.from('point_status').select('*').order('code');
  if (error) throw error;
  return data;
}

function makeMap(id) {
  const map = L.map(id).setView([24.89, 67.05], 11);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  return map;
}

function pointMarker(point) {
  const state = pointState(point);
  return L.marker([point.lat, point.lng], {
    title: `${point.name}: ${state.label}`,
    icon: L.divIcon({ className: '', iconSize: [38, 38], iconAnchor: [19, 46], popupAnchor: [0, -42], html: `<span class="drop ${state.cls}"><b>${state.mark}</b></span>` }),
  });
}

// The code opens this water point's report form. Used for printing and on the public page.
function qrCard(point) {
  const link = new URL(`./?p=${encodeURIComponent(point.code)}`, location.href).href;
  const qr = qrcode(0, 'M');
  qr.addData(link);
  qr.make();
  return `<div class="qr-card" data-code="${esc(point.code)}"><h3>${esc(point.name)}${sampleTag(point)}</h3><p>${esc(point.area)} · ${esc(point.code)}</p>
    <a href="${esc(link)}" target="_blank" aria-label="Open report form for ${esc(point.name)}">${qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true })}</a>
    <p><b>Water point broken? Scan to report.</b></p><p lang="ur" dir="rtl">پانی کا پوائنٹ خراب ہے؟ اسکین کر کے بتائیں۔</p></div>`;
}

function showMessage(element, text, kind = 'error') {
  element.textContent = text;
  element.className = `message ${kind}`;
  element.hidden = !text;
}
