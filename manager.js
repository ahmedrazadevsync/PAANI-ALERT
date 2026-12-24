// Manager page: login, repairs, dashboard, water points and QR codes.
// The database itself refuses this data to anyone who is not a manager.
let points = [];
let workers = [];
let reports = [];
let filter = 'New';
let timer = null;
let addMap = null;
let addPin = null;
const photoLinks = {};

const pointOf = (report) => points.find((p) => p.id === report.water_point_id) ?? { name: 'Unknown point', area: '', code: '' };
const workerOf = (report) => workers.find((w) => w.id === report.worker_id);
const hoursBetween = (from, to) => (new Date(to) - new Date(from)) / 3600000;
const average = (numbers) => (numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null);

function duration(hours) {
  if (hours === null) return '–';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `${+hours.toFixed(hours < 10 ? 1 : 0)} hours`;
  return `${+(hours / 24).toFixed(1)} days`;
}

// ---------- Login ----------
start();

async function start() {
  if (!configured) return showMessage($('#page-message'), 'This site is not connected to its database yet.');
  const { data } = await db.auth.getSession();
  if (data.session) await openApp(); else $('#login').hidden = false;
}

$('#login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#login button');
  button.disabled = true;
  showMessage($('#login-message'), '');
  const { error } = await db.auth.signInWithPassword({ email: $('#email').value.trim(), password: $('#password').value });
  if (error) showMessage($('#login-message'), error.status === 400 ? 'Wrong email or password.' : 'Could not log in. Check your internet and try again.');
  else await openApp();
  button.disabled = false;
});

async function openApp() {
  const { data: isManager, error } = await db.rpc('is_manager');
  if (error || !isManager) {
    await db.auth.signOut({ scope: 'local' });
    $('#login').hidden = false;
    return showMessage($('#login-message'), error ? 'Could not check your account. Please log in again.' : 'This account is not a manager.');
  }
  $('#login').hidden = true;
  $('#password').value = '';
  $('#app').hidden = $('#logout').hidden = false;
  await refresh();
  timer = setInterval(() => {
    // Do not redraw while the manager is choosing a worker.
    const busy = [...document.querySelectorAll('#repairs select')].some((s) => s === document.activeElement || s.value !== s.dataset.saved);
    if (!busy && !document.hidden) refresh();
  }, 15000);
}

$('#logout').addEventListener('click', async () => {
  clearInterval(timer);
  await db.auth.signOut({ scope: 'local' });
  location.reload();
});

// ---------- Data ----------
// The database returns at most 1000 rows at a time.
async function loadReports() {
  const all = [];
  for (;;) {
    const { data, error } = await db.from('reports').select('*')
      .order('created_at', { ascending: false }).order('id').range(all.length, all.length + 999);
    if (error) throw error;
    all.push(...data);
    if (data.length < 1000) return all;
  }
}

// Plays the entrance animation when the manager opens something, not on every automatic refresh.
function animate(element) {
  element.classList.remove('enter');
  void element.offsetWidth;
  element.classList.add('enter');
  setTimeout(() => element.classList.remove('enter'), 1000);
}

async function refresh() {
  try {
    const [p, w, r] = await Promise.all([
      loadPoints(),
      db.from('workers').select('*').order('name'),
      loadReports(),
    ]);
    if (w.error) throw w.error;
    [points, workers, reports] = [p, w.data, r];
    showMessage($('#page-message'), '');
  } catch {
    return showMessage($('#page-message'), 'Could not load the latest data. Check your internet.');
  }
  drawRepairs();
  drawDashboard();
  drawQrCodes();
}

for (const tab of document.querySelectorAll('.tabs button')) {
  tab.addEventListener('click', () => {
    for (const other of document.querySelectorAll('.tabs button')) {
      other.setAttribute('aria-pressed', other === tab);
      $(`#tab-${other.dataset.tab}`).hidden = other !== tab;
    }
    animate($(`#tab-${tab.dataset.tab}`));
    showMessage($('#page-message'), '');
  });
}

// ---------- Repairs ----------
function drawRepairs() {
  $('#status-filter').innerHTML = ['New', 'Assigned', 'Fixed'].map((status) =>
    `<button class="${status.toLowerCase()}" data-status="${status}" aria-pressed="${status === filter}">${status} (${reports.filter((r) => r.status === status).length})</button>`).join('');

  const shown = reports.filter((r) => r.status === filter);
  $('#repairs').innerHTML = shown.map(repairCard).join('') || '<p class="empty">Nothing here.</p>';
  loadPhotos(shown);
}

function repairCard(report) {
  const place = pointOf(report);
  const worker = workerOf(report);
  const options = workers.map((w) =>
    `<option value="${w.id}" ${w.id === report.worker_id ? 'selected' : ''}>${esc(w.name)}</option>`).join('');
  const picker = `<select aria-label="Worker" data-saved="${report.worker_id ?? ''}"><option value="">Choose a worker</option>${options}</select>`;
  const actions = {
    New: `${picker}<button class="primary" data-action="assign">Assign</button>`,
    Assigned: `${picker}<button data-action="assign">Change</button><button class="primary" data-action="fix">Mark fixed</button>`,
    Fixed: '<button data-action="reopen">Reopen</button>',
  }[report.status];
  const progress = {
    New: `Waiting ${duration(hoursBetween(report.created_at, Date.now()))}`,
    Assigned: `Assigned to ${esc(worker?.name)} · open for ${duration(hoursBetween(report.created_at, Date.now()))}`,
    Fixed: `Fixed by ${esc(worker?.name)} · took ${duration(hoursBetween(report.created_at, report.fixed_at))}`,
  }[report.status];
  const ai = !report.ai_fault ? '' : report.ai_fault === report.fault
    ? '<br><small>AI suggested the same fault</small>'
    : `<br><small>AI suggested ${FAULTS[report.ai_fault].en}; the person corrected it</small>`;

  return `<article class="card ${report.status.toLowerCase()}" data-id="${report.id}">
    <div class="row top">
      <div>
        <h3><span aria-hidden="true">${FAULTS[report.fault].icon}</span> ${FAULTS[report.fault].en}${sampleTag(report)}</h3>
        <p>${esc(place.name)}, ${esc(place.area)} · ${esc(place.code)}${ai}</p>
        ${report.note ? `<p class="note">${esc(report.note)}</p>` : ''}
        <p class="hint">${progress}</p>
      </div>
      ${report.photo_path ? `<button class="thumb" data-photo="${report.photo_path}" aria-label="Open photo"></button>` : ''}
    </div>
    <div class="actions">${actions}</div>
  </article>`;
}

// Photos are private, so managers get links that expire after one hour.
async function loadPhotos(list) {
  const missing = list.map((r) => r.photo_path).filter((path) => path && !(photoLinks[path]?.expires > Date.now()));
  if (missing.length) {
    const { data } = await db.storage.from('photos').createSignedUrls(missing, 3600);
    for (const item of data ?? []) {
      if (item.signedUrl) photoLinks[item.path] = { url: item.signedUrl, expires: Date.now() + 50 * 60000 };
    }
  }
  for (const thumb of document.querySelectorAll('.thumb')) {
    const link = photoLinks[thumb.dataset.photo];
    if (link) thumb.innerHTML = `<img src="${esc(link.url)}" alt="Report photo">`;
    else thumb.textContent = 'No photo';
  }
}

$('#status-filter').addEventListener('click', (event) => {
  const status = event.target.dataset.status;
  if (!status) return;
  filter = status;
  drawRepairs();
  animate($('#repairs'));
});

$('#repairs').addEventListener('click', async (event) => {
  const thumb = event.target.closest('.thumb');
  if (thumb) {
    if (!photoLinks[thumb.dataset.photo]) return;
    $('#photo-box img').src = photoLinks[thumb.dataset.photo].url;
    return $('#photo-box').showModal();
  }
  const action = event.target.dataset.action;
  if (!action) return;
  const card = event.target.closest('.card');
  const worker = card.querySelector('select')?.value;
  if (action === 'assign' && !worker) return showMessage($('#page-message'), 'Choose a worker first.');
  const change = {
    assign: { status: 'Assigned', worker_id: worker },
    fix: { status: 'Fixed' },
    reopen: { status: 'New' },
  }[action];

  event.target.disabled = true;
  const { data, error } = await db.from('reports').update(change).eq('id', card.dataset.id).select('id');
  if (error || !data.length) {
    event.target.disabled = false;
    return showMessage($('#page-message'), 'Not saved. Please try again.');
  }
  filter = { assign: 'Assigned', fix: 'Fixed', reopen: 'New' }[action];
  await refresh();
});

// ---------- Dashboard ----------
$('#with-sample').addEventListener('change', drawDashboard);

function bars(title, color, rows, format) {
  const top = Math.max(...rows.map((r) => r.value));
  return `<div class="card chart ${color}"><h2>${title}</h2>${rows.length ? `<ul class="bars">${rows.map((r) =>
    `<li title="${esc(r.label)}: ${esc(format(r.value))}"><span>${esc(r.label)}</span>
      <span class="track"><i style="width:${(r.value / top) * 100}%"></i></span><b>${esc(format(r.value))}</b></li>`).join('')}</ul>`
    : '<p class="empty">Not enough data yet.</p>'}</div>`;
}

function drawDashboard() {
  const used = reports.filter((r) => $('#with-sample').checked || !r.is_sample);
  const samples = used.filter((r) => r.is_sample).length;
  showMessage($('#dash-note'), samples ? `${samples} of these ${used.length} reports are sample data, invented for the demo.` : '', 'info');

  const fixed = used.filter((r) => r.status === 'Fixed');
  const repairHours = (list) => average(list.map((r) => hoursBetween(r.created_at, r.fixed_at)));
  const assigned = used.filter((r) => r.assigned_at);
  const tiles = [
    ['🚨', 'red', 'Open now', used.length - fixed.length],
    ['✅', 'green', 'Fixed', fixed.length],
    ['⏱️', 'blue', 'Average time to fix', duration(repairHours(fixed))],
    ['👷', 'amber', 'Average wait for a worker', duration(average(assigned.map((r) => hoursBetween(r.created_at, r.assigned_at))))],
  ];
  const descending = (a, b) => b.value - a.value;
  const byFault = Object.entries(FAULTS).map(([id, f]) => {
    const done = fixed.filter((r) => r.fault === id);
    return { label: f.en, value: used.filter((r) => r.fault === id).length, hours: done.length ? repairHours(done) : null };
  });
  const byPoint = points.map((p) => ({ label: `${p.name}, ${p.area}`, value: used.filter((r) => r.water_point_id === p.id).length }));

  $('#dashboard').innerHTML =
    `<div class="tiles">${tiles.map(([icon, color, label, value]) => `<div class="card ${color}"><span><i aria-hidden="true">${icon}</i> ${label}</span><strong>${value}</strong></div>`).join('')}</div>`
    + bars('What breaks most', 'pink', byFault.filter((f) => f.value).sort(descending), (v) => `${v} ${v === 1 ? 'report' : 'reports'}`)
    + bars('Average time from report to fixed', 'orange', byFault.filter((f) => f.hours !== null).map((f) => ({ label: f.label, value: f.hours })).sort(descending), duration)
    + bars('Water points with most faults', 'teal', byPoint.filter((p) => p.value).sort(descending).slice(0, 5), (v) => `${v} ${v === 1 ? 'report' : 'reports'}`);
}

// ---------- Water points and QR codes ----------
function drawQrCodes() {
  $('#qr-note').hidden = !['localhost', '127.0.0.1'].includes(location.hostname);
  $('#qr-list').innerHTML = points.map((p) => {
    const link = new URL(`./?p=${encodeURIComponent(p.code)}`, location.href).href;
    const qr = qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    return `<div class="qr-card" data-code="${esc(p.code)}"><h3>${esc(p.name)}${sampleTag(p)}</h3><p>${esc(p.area)} · ${esc(p.code)}</p>
      <a href="${esc(link)}" target="_blank" aria-label="Open report form for ${esc(p.name)}">${qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true })}</a>
      <p><b>Water point broken? Scan to report.</b></p><p lang="ur" dir="rtl">پانی کا پوائنٹ خراب ہے؟ اسکین کر کے بتائیں۔</p></div>`;
  }).join('');
}

$('#print').addEventListener('click', () => window.print());

function pickPlace(latlng) {
  addPin?.remove();
  addPin = L.circleMarker(latlng, { radius: 10, color: '#1b64be' }).addTo(addMap);
  $('#picked').textContent = `Place chosen: ${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}`;
}

$('#add-point').closest('details').addEventListener('toggle', () => {
  if (!addMap) {
    addMap = makeMap('add-map');
    addMap.on('click', (event) => pickPlace(event.latlng));
  }
  addMap.invalidateSize();
});

$('#here').addEventListener('click', () => {
  if (!navigator.geolocation) return showMessage($('#page-message'), 'This phone cannot share its location. Tap the map instead.');
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      const here = L.latLng(coords.latitude, coords.longitude);
      addMap.setView(here, 17);
      pickPlace(here);
    },
    () => showMessage($('#page-message'), 'Location not available. Tap the map instead.'),
    { enableHighAccuracy: true, timeout: 10000 });
});

$('#add-point').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!addPin) return showMessage($('#page-message'), 'Tap the map to choose the place first.');
  const { lat, lng } = addPin.getLatLng();
  const last = Math.max(0, ...points.map((p) => Number(/^PA-(\d+)$/.exec(p.code)?.[1] ?? 0)));
  const code = `PA-${String(last + 1).padStart(3, '0')}`;
  const { error } = await db.from('water_points').insert({
    code, name: $('#new-name').value.trim(), area: $('#new-area').value.trim(), lat, lng,
  });
  if (error) {
    await refresh(); // picks up a code that another manager has just used
    return showMessage($('#page-message'), 'Water point not saved. Please try again.');
  }
  event.target.reset();
  addPin.remove();
  addPin = null;
  $('#picked').textContent = 'No place chosen yet.';
  await refresh();
  showMessage($('#page-message'), `Water point ${code} added. Its QR code is below.`, 'info');
});

$('#add-worker').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = $('#worker-name').value.trim();
  if (!name) return;
  const { error } = await db.from('workers').insert({ name });
  if (error) return showMessage($('#page-message'), 'Worker not saved. Please try again.');
  event.target.reset();
  await refresh();
  showMessage($('#page-message'), `${name} added.`, 'info');
});
