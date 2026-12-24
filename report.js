// Public page: map of water points, and the report form that each QR code opens (?p=CODE).
let point = null;
let photo = null;          // compressed JPEG
let photoPath = null;      // set once uploaded, so a retry does not upload twice
let aiFault = null;
let aiPicked = false;      // true while the selected fault is the AI's choice, not the person's
let photoTurn = 0;         // ignores late answers about a photo that was replaced

// ---------- Menu and welcome message ----------
function setMenu(open) {
  $('#nav').classList.toggle('open', open);
  $('#menu').setAttribute('aria-expanded', open);
}
$('#menu').addEventListener('click', () => setMenu(!$('#nav').classList.contains('open')));
$('#nav').addEventListener('click', () => setMenu(false));

// Shown once per visit, and never to someone who scanned a QR code to report a fault.
function welcome() {
  try {
    if (sessionStorage.getItem('welcomed')) return;
    sessionStorage.setItem('welcomed', 'yes');
  } catch { /* private browsing: just show it */ }
  const text = 'Is a water point broken? Scan its QR code, add a photo, and AI will help you report the fault.';
  const box = $('#welcome-text');
  box.setAttribute('aria-label', text);
  $('#welcome').showModal();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    box.textContent = text;
    return;
  }
  let shown = 0;
  const typing = setInterval(() => {
    box.textContent = text.slice(0, ++shown);
    if (shown === text.length || !$('#welcome').open) clearInterval(typing);
  }, 28);
}

start();

async function start() {
  const code = new URLSearchParams(location.search).get('p');
  const loading = code ? $('#page-message') : $('#home-message');
  if (!code) {
    $('#home-view').hidden = false; // the introduction does not wait for the database
    welcome();
  }
  if (!configured) return showMessage($('#page-message'), 'This site is not connected to its database yet.');
  showMessage(loading, 'Loading…', 'info');
  let points;
  try {
    points = await loadPoints();
  } catch {
    showMessage(loading, '');
    return showMessage($('#page-message'), 'Could not load water points. Check your internet and reload the page.');
  }
  showMessage(loading, '');

  point = points.find((p) => p.code === code?.trim().toUpperCase());
  if (point) return showForm();
  if (code) showMessage($('#page-message'), `No water point has the code "${code}". Please choose it below.`);
  showMap(points);
}

function showMap(points) {
  $('#home-view').hidden = $('#map-view').hidden = false;
  $('#sample-note').hidden = !points.some((p) => p.is_sample);

  const map = makeMap('map');
  map.scrollWheelZoom.disable(); // so the mouse wheel scrolls the page, not the map
  const link = (p) => `?p=${encodeURIComponent(p.code)}`;
  const markers = new Map(points.map((p) => [p.code, pointMarker(p).bindPopup(
    `<span class="status ${pointState(p).cls}">${pointState(p).mark} ${pointState(p).label}</span>
     <b class="popup-name">${esc(p.name)}${sampleTag(p)}</b>${esc(p.area)} &middot; ${esc(p.code)}<br>
     <a class="button primary" href="${esc(link(p))}">Report a fault</a>`)]));
  if (points.length) map.fitBounds(points.map((p) => [p.lat, p.lng]), { paddingTopLeft: [40, 60], paddingBottomRight: [40, 30], maxZoom: 15 });

  let filter = 'all';
  let distances = null; // kilometres by code, once the person shares their location
  const filters = [{ cls: 'all', label: 'All' }, STATES.new, STATES.assigned, STATES.ok];

  // The buttons, the map and the list always show the same water points.
  const draw = () => {
    $('#map-filter').innerHTML = filters.map((f) => {
      const count = f.cls === 'all' ? points.length : points.filter((p) => pointState(p) === f).length;
      return `<button type="button" class="${f.cls}" data-filter="${f.cls}" aria-pressed="${f.cls === filter}">
        ${f.mark ? `<i class="pin ${f.cls}" aria-hidden="true">${f.mark}</i>` : ''}${f.label} <b>${count}</b></button>`;
    }).join('');

    const query = $('#search').value.trim().toLowerCase();
    const found = points.filter((p) => (filter === 'all' || pointState(p).cls === filter)
      && `${p.name} ${p.area} ${p.code}`.toLowerCase().includes(query));
    if (distances) found.sort((a, b) => distances[a.code] - distances[b.code]);
    for (const p of points) {
      if (found.includes(p)) markers.get(p.code).addTo(map); else markers.get(p.code).remove();
    }
    $('#point-list').innerHTML = found.map((p) => {
      const state = pointState(p);
      const away = distances ? ` &middot; ${distances[p.code].toFixed(1)} km away` : '';
      return `<li data-code="${esc(p.code)}"><a href="${esc(link(p))}">
        <span><b>${esc(p.name)}</b>${sampleTag(p)}<br><small>${esc(p.area)} &middot; ${esc(p.code)}${away}</small></span>
        <span class="status ${state.cls}">${state.mark} ${state.label}</span></a>
        <button class="qr-button" data-qr="${esc(p.code)}" aria-label="Show QR code for ${esc(p.name)}">QR</button></li>`;
    }).join('') || '<li class="empty">No water point found.</li>';
  };

  $('#map-filter').addEventListener('click', (event) => {
    const chosen = event.target.closest('button')?.dataset.filter;
    if (!chosen) return;
    filter = chosen;
    draw();
    $(`#map-filter [data-filter=${chosen}]`).focus();
  });

  // Pointing at a row in the list lifts its drop on the map.
  let lifted = null;
  const lift = (event) => {
    lifted?.classList.remove('lift');
    const code = event.type === 'mouseover' && event.target.closest('li')?.dataset.code;
    lifted = code ? markers.get(code).getElement()?.querySelector('.drop') : null;
    lifted?.classList.add('lift');
  };
  $('#point-list').addEventListener('mouseover', lift);
  $('#point-list').addEventListener('mouseleave', lift);

  // The location is used only inside this page. It is never sent or saved.
  let youAreHere = null;
  $('#near').hidden = !points.length;
  $('#near').addEventListener('click', () => {
    const failed = () => {
      $('#near').disabled = false;
      showMessage($('#map-message'), 'Location not available. Please choose a water point from the list.');
    };
    if (!navigator.geolocation) return failed();
    $('#near').disabled = true;
    showMessage($('#map-message'), 'Finding your location…', 'info');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      $('#near').disabled = false;
      const here = L.latLng(coords.latitude, coords.longitude);
      distances = Object.fromEntries(points.map((p) => [p.code, map.distance(here, [p.lat, p.lng]) / 1000]));
      const nearest = points.reduce((a, b) => (distances[b.code] < distances[a.code] ? b : a));
      filter = 'all';
      $('#search').value = '';
      draw();
      youAreHere?.remove();
      youAreHere = L.circleMarker(here, { radius: 9, color: '#fff', weight: 3, fillColor: '#0277bd', fillOpacity: 1 })
        .bindTooltip('You are here').addTo(map);
      map.setView([nearest.lat, nearest.lng], 14);
      markers.get(nearest.code).openPopup();
      showMessage($('#map-message'), `Nearest: ${nearest.name}, ${nearest.area} (${distances[nearest.code].toFixed(1)} km away).`, 'info');
    }, failed, { enableHighAccuracy: true, timeout: 10000 });
  });
  const drawCodes = (list) => { $('#public-qr').innerHTML = list.map(qrCard).join(''); };
  drawCodes(points.slice(0, 6));
  $('#all-qr').hidden = points.length <= 6;
  $('#all-qr').textContent = `Show all ${points.length} QR codes`;
  $('#all-qr').addEventListener('click', () => {
    drawCodes(points);
    $('#all-qr').hidden = true;
  });
  draw();
  // The map was hidden until now, so go to the section named in the link again.
  if (location.hash.length > 1) document.getElementById(location.hash.slice(1))?.scrollIntoView();

  $('#search').addEventListener('input', draw);
  $('#point-list').addEventListener('click', (event) => {
    const chosen = points.find((p) => p.code === event.target.dataset.qr);
    if (!chosen) return;
    $('#qr-show').innerHTML = qrCard(chosen);
    $('#qr-box').showModal();
  });
}

function showForm() {
  $('#report-view').hidden = false;
  $('#point-name').innerHTML = esc(point.name) + sampleTag(point);
  $('#point-info').textContent = `${point.area} · ${point.code}`;
  const state = pointState(point);
  if (state !== STATES.ok) {
    $('#open-note').textContent = state === STATES.assigned
      ? 'A worker is already repairing a fault here. Report only if you see a new problem.'
      : 'A fault is already reported here. You can still send a report with a photo.';
    $('#open-note').hidden = false;
  }
  $('#faults').innerHTML = Object.entries(FAULTS).map(([id, f]) =>
    `<label class="choice ${id}"><input type="radio" name="fault" value="${id}">
      <span class="icon" aria-hidden="true">${f.icon}</span><span>${f.en}<br><span lang="ur" dir="rtl">${f.ur}</span></span></label>`).join('');
  $('#faults').addEventListener('change', () => { aiPicked = false; });
  $('#photo').addEventListener('change', choosePhoto);
  $('#report-form').addEventListener('submit', sendReport);
}

// Shrinks the photo for slow mobile data. Redrawing it also removes hidden GPS details.
async function compress(file) {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('compress'))), 'image/jpeg', 0.8));
}

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function choosePhoto() {
  const turn = ++photoTurn;
  photo = photoPath = aiFault = null;
  if (aiPicked) $('input[name=fault]:checked').checked = false; // that suggestion was about the old photo
  aiPicked = false;
  $('#preview').hidden = true;
  showMessage($('#ai-note'), '');
  showMessage($('#form-message'), '');
  const file = $('#photo').files[0];
  if (!file) {
    $('#send').disabled = false;
    return;
  }

  let small;
  $('#send').disabled = true; // never send before the photo is ready
  try {
    small = await compress(file);
  } catch {
    if (turn !== photoTurn) return;
    $('#send').disabled = false;
    $('#photo').value = '';
    return showMessage($('#form-message'), 'This photo could not be opened. Please try another one.');
  }
  if (turn !== photoTurn) return;
  $('#send').disabled = false;
  photo = small;
  $('#preview').src = URL.createObjectURL(photo);
  $('#preview').hidden = false;
  suggestFault(turn);
}

// Bonus feature. If it fails, the person simply chooses the fault.
async function suggestFault(turn) {
  showMessage($('#ai-note'), 'AI is reading the photo…', 'info');
  let result = null;
  try {
    const { data, error } = await db.functions.invoke('hyper-handler', { body: { image: await toBase64(photo) } });
    if (!error) result = data;
  } catch { /* handled below */ }
  if (turn !== photoTurn) return;

  if (!result || !(result.fault in FAULTS)) {
    return showMessage($('#ai-note'), result ? 'AI is not sure about this photo. Please choose the fault below.'
      : 'AI suggestion is not available right now. Please choose the fault below.', 'info');
  }
  aiFault = result.fault;
  const name = FAULTS[aiFault].en;
  const chosen = $('input[name=fault]:checked');
  if (!chosen) {
    $(`input[name=fault][value=${aiFault}]`).checked = true;
    aiPicked = true;
  }
  showMessage($('#ai-note'), chosen
    ? `AI suggestion: ${name}. Your own choice is kept.`
    : `AI suggestion: ${name}. If this is wrong, choose the right one below.`, 'info');
}

async function sendReport(event) {
  event.preventDefault();
  const fault = $('input[name=fault]:checked')?.value;
  if (!fault) return showMessage($('#form-message'), 'Please choose what is wrong.');

  const button = $('#send');
  button.disabled = true;
  showMessage($('#form-message'), 'Sending…', 'info');
  try {
    if (photo && !photoPath) {
      const path = `${crypto.randomUUID()}.jpg`;
      const { error } = await db.storage.from('photos').upload(path, photo, { contentType: 'image/jpeg' });
      if (error) throw error;
      photoPath = path;
    }
    const { error } = await db.from('reports').insert({
      water_point_id: point.id, fault, ai_fault: aiFault, note: $('#note').value.trim(), photo_path: photoPath,
    });
    if (error) throw error;
    $('#report-view').hidden = true;
    $('#done-view').hidden = false;
    $('#done-view h1').focus();
  } catch {
    showMessage($('#form-message'), 'Not sent. Check your internet and press Send again.');
    button.disabled = false;
  }
}
