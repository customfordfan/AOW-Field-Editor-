// AOG Feldeditor – Alte Linien: die Konturstreifen eines Feldes in der Reihenfolge, in der sie gefahren wurden.
// Linien vorn und hinten dazu- oder wegnehmen, bis eine Ernte allein auf der Karte liegt, dann mit Reihen und
// Reihenabstand als Auftrag speichern (jobs/<Name>/strips.geojsonl), so wie SureTrack in AgOpenWeb sie liest.
// contours.geojson bzw. Contour.txt werden nur gelesen, nie geändert.
// Alles in einer eigenen Kapsel, nach außen: show(an/aus), refresh(), lang() und rowsOf() (zum Prüfen).
const oldLines = (() => {
  const MIN_SAVE = 5;                 // kürzere Linien nimmt SureTrack nicht (SureTrackPassLines.MinLengthM)
  const GAP = 10;                     // Sprung in einer Linie (GPS weg): dort in zwei Durchgänge teilen, nicht quer verbinden
  const SMOOTH = 5, THIN = 0.001;     // glätten und ausdünnen wie der Schreiber von AgOpenWeb (SureTrackRecorderService)
  const RAMP = [[79, 123, 255], [34, 211, 238], [163, 230, 53], [255, 176, 32]];   // alt → neu
  const IN = 0.0254;
  const opt = { age: true, rest: false, width: false, min: MIN_SAVE, rows: 16, spacing: 0.762, speed: 8 };
  try { Object.assign(opt, JSON.parse(localStorage.getItem('aogOldLines') || '{}')); } catch (e) { }
  const keep = () => { try { localStorage.setItem('aogOldLines', JSON.stringify(opt)); } catch (e) { } };

  let shown = false, src = null, sig = '', lines = [];    // lines: {ll:[L.LatLng], xy:[[e,n]], len, box}
  let a = 0, b = -1, out = new Set(), pick = -1, splits = null, timer = 0, busy = false;
  const layer = L.layerGroup();

  // ---------- Linien des Feldes ----------
  const lenOf = xy => { let s = 0; for (let i = 1; i < xy.length; i++) s += Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]); return s; };
  function read() {
    const list = plane ? ex.contour : [];
    if (src === list) return false;
    src = list; stop();
    const ends = list.length ? [list[0][0], list[list.length - 1][0]].join('|') : '';
    const s = [currentField, list.length, ends].join('|');
    lines = list.map(ll => {
      const xy = ll.map(p => { const q = plane.fwd(p[0], p[1]); return [q.e, q.n]; });
      return { ll: ll.map(p => L.latLng(p[0], p[1])), xy, len: lenOf(xy) };
    });
    splits = null;
    if (s !== sig) {                                       // anderes Feld: mit allen Linien anfangen, oder wo man war
      sig = s; a = 0; b = lines.length - 1; out = new Set(); pick = -1;
      try {
        const m = JSON.parse(localStorage.getItem('aogOldLinesAt') || '{}')[sig];
        if (m && m.a >= 0 && m.b < lines.length && m.a <= m.b) { a = m.a; b = m.b; out = new Set(m.out); }
      } catch (e) { }
    }
    return true;
  }
  function remember() {
    if (!lines.length) return;
    try {
      const all = JSON.parse(localStorage.getItem('aogOldLinesAt') || '{}'); delete all[sig];
      all[sig] = { a, b, out: [...out] };
      const k = Object.keys(all); while (k.length > 20) delete all[k.shift()];
      localStorage.setItem('aogOldLinesAt', JSON.stringify(all));
    } catch (e) { }
  }
  const long = i => lines[i].len >= opt.min;               // zu kurze Schnipsel sind ausgeblendet
  const used = i => i >= a && i <= b && long(i) && !out.has(i);
  const chosen = () => lines.map((_, i) => i).filter(used);

  // ---------- Karte ----------
  function color(f) {
    const x = Math.max(0, Math.min(1, f)) * (RAMP.length - 1), k = Math.min(RAMP.length - 2, Math.floor(x)), r = x - k;
    return `rgb(${RAMP[k].map((c, j) => Math.round(c + (RAMP[k + 1][j] - c) * r))})`;
  }
  const width = () => opt.rows * opt.spacing;
  const pxPerM = () => { const c = map.getCenter(), p = map.latLngToContainerPoint(c); return 100 / c.distanceTo(map.containerPointToLatLng(p.add([100, 0]))); };
  const tag = (i, cls) => L.marker(lines[i].ll[0], { interactive: false, icon: L.divIcon({ className: 'olTag ' + cls, html: `<span>${i + 1}</span>`, iconSize: [0, 0] }) }).addTo(layer);
  function draw() {
    layer.clearLayers();
    if (!shown || !lines.length) return;
    const add = (i, style) => L.polyline(lines[i].ll, { renderer: cv, pane: 'extras', interactive: false, ...style }).addTo(layer);
    const col = i => opt.age ? color(b > a ? (i - a) / (b - a) : 1) : '#a3e635';
    if (opt.rest) lines.forEach((l, i) => { if ((i < a || i > b) && long(i)) add(i, { color: '#cfd3d8', weight: 1, opacity: .45 }); });
    if (opt.width) { const w = Math.max(1, width() * pxPerM()); chosen().forEach(i => add(i, { color: col(i), weight: w, opacity: .28, lineCap: 'butt' })); }
    for (let i = a; i <= b; i++) {
      if (!long(i)) continue;
      if (out.has(i)) add(i, { color: '#ff5a4f', weight: 1.5, opacity: .8, dashArray: '4 5' });
      else add(i, { color: col(i), weight: 2.2 });
    }
    const first = step(a - 1, 1), last = step(b + 1, -1);
    if (last >= a && last <= b) { add(last, { color: '#fff', weight: 4.5 }); tag(last, 'new'); }
    if (first >= a && first <= b && first !== last) tag(first, 'old');
    if (pick >= 0 && pick !== last) { add(pick, { color: '#ff4fd8', weight: 5 }); tag(pick, 'pick'); }
  }
  // Nächste sichtbare Linie von i aus in Richtung d (−1/+1), i selbst nicht; am Ende −1 bzw. N
  function step(i, d) { do i += d; while (i >= 0 && i < lines.length && !long(i)); return i; }

  // ---------- Auswahl ändern ----------
  function set(na, nb) {
    const N = lines.length; if (!N) return;
    a = Math.max(0, Math.min(N - 1, na)); b = Math.max(0, Math.min(N - 1, nb));
    if (a > b) { if (na !== a || nb === b) a = b; else b = a; }
    remember(); update();
  }
  // Um n sichtbare Linien weiter: am neuen Ende (end = 'b') oder am alten (end = 'a')
  function move(end, n) {
    if (!lines.length) return;
    let i = end === 'a' ? a : b; const d = Math.sign(n);
    for (let k = Math.abs(n); k > 0; k--) { const j = step(i, d); if (j < 0 || j >= lines.length) { if (n && k === Math.abs(n)) i = d < 0 ? 0 : lines.length - 1; break; } i = j; }
    if (end === 'a') set(Math.min(i, b), b); else set(a, Math.max(i, a));
  }
  function stop() { if (timer) { clearInterval(timer); timer = 0; } const p = $('olPlay'); if (p) p.classList.remove('on'); }
  function play() {
    if (timer) return stop();
    if (!lines.length) return;
    if (step(b, 1) >= lines.length) set(a, step(a - 1, 1));       // am Ende: von vorn
    $('olPlay').classList.add('on');
    timer = setInterval(() => { if (step(b, 1) >= lines.length) return stop(); move('b', 1); }, 1000 / opt.speed);
  }

  // ---------- Wo könnte eine neue Ernte anfangen? ----------
  // Eine Ernte legt ihre Linien nebeneinander. Laufen die nächsten Linien auf Dauer wieder über Grund, der schon belegt ist, hat
  // eine neue angefangen. Je Linie: wie viel ihrer Länge neben einer früheren gleichlaufenden Linie der Gruppe liegt, aufsummiert.
  function findSplits() {
    const near = Math.min(4, Math.max(1, width() * .35)), cells = new Map(), key = (x, y) => Math.floor(x / near) + ',' + Math.floor(y / near), res = [];
    const total = lines.reduce((s, l) => s + l.len, 0), need = Math.min(1000, total * .05);
    let g = 0, sum = 0, low = 0, at = 0;
    const samples = lines.map(({ xy }) => {
      const r = []; let left = 0;
      for (let i = 1; i < xy.length; i++) {
        const [x, y] = xy[i - 1], dx = xy[i][0] - x, dy = xy[i][1] - y, q = Math.hypot(dx, dy), h = Math.atan2(dx, dy); let s = left;
        for (; s < q; s += 3) r.push([x + dx * s / q, y + dy * s / q, h]);
        left = s - q;
      }
      return r;
    });
    const newest = samples.map((list, i) => {                      // je Punkt die jüngste frühere Linie daneben
      const hits = list.map(([x, y, h]) => {
        let best = -1;
        for (let p = -1; p < 2; p++) for (let q = -1; q < 2; q++) for (const c of cells.get(key(x + p * near, y + q * near)) || [])
          if (c[3] > best && Math.hypot(c[0] - x, c[1] - y) < near && Math.abs(Math.sin(c[2] - h)) < .35) best = c[3];
        return best;
      });
      list.forEach(([x, y, h]) => { const k = key(x, y); if (!cells.has(k)) cells.set(k, []); cells.get(k).push([x, y, h, i]); });
      return hits;
    });
    for (let j = 0; j < lines.length; j++) {
      const n = newest[j].length;
      if (n) sum += (newest[j].filter(k => k >= g).length / n - .5) * lines[j].len;
      if (sum < low || j === g) { low = sum; at = j + 1; }
      if (sum - low >= need && at > g) { res.push(at); g = at; j = at - 1; sum = low = 0; }
    }
    return res;                                                    // Nummern (ab 0) der jeweils ersten Linie einer neuen Gruppe
  }

  // ---------- Reihen aus der Mittellinie ----------
  // Glätten wie CurveProcessing.SmoothAsDriven in AgOpenWeb: jeder Punkt auf die Parabel durch die Punkte bis reach m davor und dahinter
  function smooth(p, reach) {
    const n = p.length; if (n < 5) return p.slice();
    const way = [0], res = []; for (let i = 1; i < n; i++) way.push(way[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
    let from = 0, to = 0;
    for (let i = 0; i < n; i++) {
      const half = Math.min(reach, way[i], way[n - 1] - way[i]) + 1e-9;
      while (way[i] - way[from] > half) from++;
      while (from > 0 && way[i] - way[from - 1] <= half) from--;
      to = Math.max(to, i);
      while (to > i && way[to] - way[i] > half) to--;
      while (to + 1 < n && way[to + 1] - way[i] <= half) to++;
      if (to - from < 4) { res.push(p[i]); continue; }
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, e0 = 0, e1 = 0, e2 = 0, n0 = 0, n1 = 0, n2 = 0;
      for (let j = from; j <= to; j++) {
        const s = (way[j] - way[i]) / half, q = s * s, e = p[j][0] - p[i][0], m = p[j][1] - p[i][1];
        s0++; s1 += s; s2 += q; s3 += q * s; s4 += q * q; e0 += e; e1 += s * e; e2 += q * e; n0 += m; n1 += s * m; n2 += q * m;
      }
      const u = s2 * s4 - s3 * s3, v = s1 * s4 - s2 * s3, w = s1 * s3 - s2 * s2, det = s0 * u - s1 * v + s2 * w;
      if (!(det > 1e-6 * s0 * s0 * s0)) { res.push(p[i]); continue; }
      res.push([p[i][0] + (e0 * u - e1 * v + e2 * w) / det, p[i][1] + (n0 * u - n1 * v + n2 * w) / det]);
    }
    return res;
  }
  // Fahrtrichtung an jedem Punkt: Sehne von 1,5 m davor bis 1,5 m dahinter, an den Enden so weit es geht
  function headings(p) {
    const way = [0]; for (let i = 1; i < p.length; i++) way.push(way[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
    const end = way[way.length - 1];
    let k = 1;
    const at = s => {
      while (k < p.length - 1 && way[k] < s) k++; while (k > 1 && way[k - 1] > s) k--;
      const f = (s - way[k - 1]) / (way[k] - way[k - 1] || 1); return [p[k - 1][0] + (p[k][0] - p[k - 1][0]) * f, p[k - 1][1] + (p[k][1] - p[k - 1][1]) * f];
    };
    return p.map((_, i) => { const q = at(Math.max(0, way[i] - 1.5)), r = at(Math.min(end, way[i] + 1.5)); return Math.atan2(r[0] - q[0], r[1] - q[1]); });
  }
  function thin(p, tol) {                                          // Douglas-Peucker, ohne Rekursion
    const keepIt = new Uint8Array(p.length), todo = [[0, p.length - 1]]; keepIt[0] = keepIt[p.length - 1] = 1;
    while (todo.length) {
      const [i, j] = todo.pop(), [x, y] = p[i], dx = p[j][0] - x, dy = p[j][1] - y, q = dx * dx + dy * dy; let m = tol, at = -1;
      for (let k = i + 1; k < j; k++) {
        const f = q ? Math.max(0, Math.min(1, ((p[k][0] - x) * dx + (p[k][1] - y) * dy) / q)) : 0, d = Math.hypot(p[k][0] - x - f * dx, p[k][1] - y - f * dy);
        if (d > m) { m = d; at = k; }
      }
      if (at > 0) { keepIt[at] = 1; todo.push([i, at], [at, j]); }
    }
    return p.filter((_, i) => keepIt[i]);
  }
  // Eine alte Linie als Durchgänge zu je `rows` Reihen, Reihe 0 links in Fahrtrichtung. Zu kurze Stücke fallen weg.
  function rowsOf(xy, rows, spacing) {
    const clean = xy.filter((p, i) => !i || Math.hypot(p[0] - xy[i - 1][0], p[1] - xy[i - 1][1]) > 1e-3), parts = [[]];
    clean.forEach((p, i) => { if (i && Math.hypot(p[0] - clean[i - 1][0], p[1] - clean[i - 1][1]) > GAP) parts.push([]); parts[parts.length - 1].push(p); });
    return parts.filter(p => p.length > 1 && lenOf(p) >= MIN_SAVE).map(p => {
      const s = smooth(p, SMOOTH), h = headings(s);
      return Array.from({ length: rows }, (_, r) => { const o = (r - (rows - 1) / 2) * spacing; return thin(s.map((q, i) => [q[0] + o * Math.cos(h[i]), q[1] - o * Math.sin(h[i])]), THIN); });
    });
  }
  function build(idx, run) {
    const text = []; let pass = 0, km = 0;
    for (const i of idx) for (const rows of rowsOf(lines[i].xy, opt.rows, opt.spacing)) {
      pass++; km += lenOf(rows[0]) / 1000;
      rows.forEach((p, row) => {
        const coordinates = p.map(([e, n]) => { const [lat, lon] = plane.inv(e, n); return [+lon.toFixed(9), +lat.toFixed(9)]; });
        text.push(JSON.stringify({ type: 'Feature', properties: { run, pass, row, rows: opt.rows, spacing: opt.spacing, rowsPerSection: 1, right: 0, ahead: 0 }, geometry: { type: 'LineString', coordinates } }) + '\n');
      });
    }
    return { parts: text, pass, km };
  }

  // ---------- Speichern ----------
  // Ordnername wie in AgOpenWeb (JobJsonService): keine Zeichen, die Windows nicht kann
  function folderName(s) {
    s = s.trim().replace(/[<>:"\/\\|?*\x00-\x1f]/g, '-').slice(0, 100).replace(/[ .]+$/, '');
    return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? '_' + s : s;
  }
  const guid = () => crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => (Math.random() * 16 | 0).toString(16));
  async function save() {
    const name = folderName($('olName').value), idx = chosen(), day = $('olDate').value;
    if (!idx.length) return setStatus(t('olNone'), 'warn');
    if (!name) { setStatus(t('olNoName'), 'warn'); $('olName').focus(); return; }
    if (!day) { setStatus(t('olNoDate'), 'warn'); $('olDate').focus(); return; }
    if (!(opt.rows >= 1 && opt.spacing > 0)) return setStatus(t('olNoRows'), 'warn');
    if (aow && aow.readOnly) return setStatus(t('aowNewer'), 'err');
    const canWrite = !!(aow && dirHandle);
    let old;
    try {
      if (canWrite) { try { old = await aowDiskText(await (await dirHandle.getDirectoryHandle('jobs')).getDirectoryHandle(name), 'strips.geojsonl'); } catch (e) { if (e.name !== 'NotFoundError') throw e; } }
    } catch (e) { return setStatus(t('saveError', e.message), 'err'); }
    if (old !== undefined && old.trim()) askPanel('olReplaceT', t('olReplace', name, old.trim().split('\n').length), () => write(name, day, idx, canWrite, old), 'olReplaceYes');
    else write(name, day, idx, canWrite, undefined);
  }
  async function write(name, day, idx, canWrite, old) {
    if (busy) return; busy = true; closeTool(); setStatus(t('olSaving'), ''); $('olSave').disabled = true;
    await new Promise(r => setTimeout(r, 30));                    // erst die Meldung zeigen, dann rechnen
    const dir = dirHandle;
    try {
      const now = new Date(), p = (x, n = 2) => String(x).padStart(n, '0');
      const run = `ap-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}-${p(now.getMilliseconds(), 3)}`;
      const r = build(idx, run), blob = new Blob(r.parts, { type: 'application/geo+json' }), done = [r.pass, opt.rows, fmtNum(opt.spacing, 3)];
      if (!r.pass) { setStatus(t('olNone'), 'warn'); return; }
      if (!canWrite) { download(blob, 'strips.geojsonl'); setStatus(t('olDownloaded', name, ...done), 'ok'); return; }
      const job = await (await dir.getDirectoryHandle('jobs', { create: true })).getDirectoryHandle(name, { create: true });
      if (old !== undefined) await writeText(await dir.getDirectoryHandle('Backup_' + stamp(), { create: true }), `jobs_${name}_strips.geojsonl`, old);
      await writeText(job, 'strips.geojsonl', blob);
      if (await aowDiskText(job, 'job.json') === undefined) {     // ohne job.json steht der Auftrag nicht in der Liste; ein vorhandener bleibt, wie er ist
        const at = new Date(day + 'T12:00:00').toISOString();
        await writeText(job, 'job.json', JSON.stringify({
          schemaVersion: 1, id: guid(), fieldName: currentField, taskName: name, workType: $('olWork').value.trim(), notes: t('olNote', idx.length, a + 1, b + 1),
          startedAt: at, endedAt: at, lastOpenedAt: at, status: 'Done', distanceTraveledMeters: 0, areaWorkedHectares: 0, uTurnCount: 0
        }, null, 2) + '\n');
      }
      setStatus(t('olSaved', name, ...done), 'ok');
    } catch (e) { setStatus(t('saveError', e.message), 'err'); }
    finally { busy = false; update(); }
  }

  // ---------- Seitenleiste ----------
  const val = (id, v) => { const el = $(id); if (document.activeElement !== el) el.value = v; };
  let frame = 0;
  function update() {                                              // Zahlen sofort, die Karte einmal je Bild
    if (!shown) return;
    const N = lines.length, has = N > 0;
    document.querySelectorAll('.rpanel[data-tab="alte"] button.big, .rpanel[data-tab="alte"] button.olb, #olBox input, #olBox button').forEach(el => { el.disabled = !has || busy; });
    $('olEmpty').style.display = has ? 'none' : ''; $('olBox').style.display = has ? '' : 'none';
    $('olEmpty').textContent = plane ? t('olNoLines') : t('noField');
    for (const k of ['Age', 'Rest', 'Width']) { const on = opt[k.toLowerCase()], el = $('ol' + k); el.classList.toggle('on', on); el.querySelector('use').setAttribute('href', on ? '#i-eye' : '#i-eyeoff'); }
    if (has) {
      const c = chosen(), km = c.reduce((s, i) => s + lines[i].len, 0) / 1000;
      for (const [id, v] of [['olA', a], ['olB', b]]) { $(id).max = N; val(id, v + 1); $(id + 'n').max = N; val(id + 'n', v + 1); }
      $('olInfo').innerHTML = `<b>${esc(t('olShown', c.length, a + 1, b + 1, N))}</b><br>${esc(t('olKm', fmtNum(km, 1), fmtNum(km * width() / 10, 1)))}${out.size ? '<br>' + esc(t('olLeftOut', [...out].filter(i => i >= a && i <= b).length)) : ''}`;
      $('olMinV').textContent = fmtNum(opt.min, 0) + ' m'; val('olMin', opt.min);
      $('olSpeedV').textContent = t('olPerS', opt.speed); val('olSpeed', opt.speed);
      val('olRows', opt.rows); val('olSp', +opt.spacing.toFixed(4)); val('olSpIn', +(opt.spacing / IN).toFixed(2));
      $('olW').textContent = t('olWide', fmtNum(width(), 2), fmtNum(width() / IN / 12, 1));
      $('olPick').style.display = pick >= 0 ? '' : 'none';
      if (pick >= 0) { $('olPickT').textContent = t('olPicked', pick + 1, fmtNum(lines[pick].len, 0)); $('olDrop').textContent = t(out.has(pick) ? 'olPutBack' : 'olDropIt'); }
      listSplits();
      $('olSaveInfo').textContent = t(aow ? dirHandle ? 'olWhere' : 'olWhereDl' : 'olWhereAog', folderName($('olName').value) || '…');
    }
    cancelAnimationFrame(frame); frame = requestAnimationFrame(draw);
  }
  function listSplits() {
    if (!splits) splits = findSplits();
    const box = $('olSplits'); box.innerHTML = '';
    $('olSplitT').textContent = t(splits.length ? 'olSplitsYes' : 'olSplitsNo');
    if (!splits.length) return;
    [0, ...splits].forEach((s, k, all) => {
      const e = (k + 1 < all.length ? all[k + 1] : lines.length) - 1, btn = document.createElement('button');
      btn.className = 'tgl' + (a === s && b === e ? ' on' : ''); btn.textContent = t('olGroup', s + 1, e + 1, e - s + 1);
      btn.onclick = () => { stop(); set(s, e); }; box.append(btn);
    });
  }

  // ---------- Bedienung ----------
  document.querySelectorAll('[data-ol]').forEach(el => { const [end, n] = el.dataset.ol.split(','); el.onclick = () => { stop(); move(end, +n); }; });
  $('olPlay').onclick = play;
  $('olAll').onclick = () => { stop(); out.clear(); pick = -1; set(0, lines.length - 1); };
  $('olNext').onclick = () => { stop(); if (b + 1 < lines.length) set(b + 1, lines.length - 1); else setStatus(t('olNoMore'), 'warn'); };
  $('olPrev').onclick = () => { stop(); if (a > 0) set(0, a - 1); else setStatus(t('olNoMore'), 'warn'); };
  $('olFit').onclick = () => { const c = chosen(); if (c.length) map.fitBounds(L.latLngBounds(c.flatMap(i => lines[i].ll)), { padding: [30, 30] }); };
  for (const k of ['Age', 'Rest', 'Width']) $('ol' + k).onclick = () => { opt[k.toLowerCase()] = !opt[k.toLowerCase()]; keep(); update(); };
  $('olA').oninput = e => { stop(); set(Math.min(+e.target.value - 1, b), b); if (+e.target.value - 1 > b) e.target.value = b + 1; };
  $('olB').oninput = e => { stop(); set(a, Math.max(+e.target.value - 1, a)); if (+e.target.value - 1 < a) e.target.value = a + 1; };
  const typed = (id, fn) => { $(id).onchange = e => { stop(); const v = Math.round(+e.target.value) - 1; if (e.target.value !== '' && isFinite(v)) fn(Math.max(0, Math.min(lines.length - 1, v))); e.target.value = (id === 'olAn' ? a : b) + 1; }; $(id).onkeydown = e => { if (e.key === 'Enter') e.target.blur(); }; };
  typed('olAn', v => set(v, Math.max(v, b))); typed('olBn', v => set(Math.min(v, a), v));
  $('olMin').oninput = e => { opt.min = +e.target.value; keep(); update(); };
  $('olSpeed').oninput = e => { opt.speed = +e.target.value; keep(); if (timer) { stop(); play(); } update(); };
  const machine = (id, ok, fn) => { $(id).onchange = e => { const v = +String(e.target.value).replace(',', '.'); if (ok(v)) { fn(v); splits = null; keep(); } else setStatus(t('olNoRows'), 'warn'); e.target.blur(); update(); val(id, id === 'olRows' ? opt.rows : id === 'olSp' ? +opt.spacing.toFixed(4) : +(opt.spacing / IN).toFixed(2)); }; };
  machine('olRows', v => Number.isInteger(v) && v >= 1 && v <= 200, v => { opt.rows = v; });
  machine('olSp', v => v >= .05 && v <= 10, v => { opt.spacing = v; });
  machine('olSpIn', v => v * IN >= .05 && v * IN <= 10, v => { opt.spacing = +(v * IN).toFixed(5); });
  $('olName').oninput = update;
  $('olDate').value = (d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)(new Date());
  $('olFrom').onclick = () => { stop(); if (pick >= 0) set(pick, Math.max(pick, b)); };
  $('olTo').onclick = () => { stop(); if (pick >= 0) set(Math.min(pick, a), pick); };
  $('olDrop').onclick = () => { if (pick < 0) return; if (out.has(pick)) out.delete(pick); else out.add(pick); remember(); update(); };
  $('olSave').onclick = () => { stop(); save(); };

  // Klick auf eine gezeigte Linie: Nummer und Länge, und als erste oder letzte nehmen oder weglassen
  map.on('click', ev => {
    if (!shown || tool || mode || !lines.length) return;
    const c = map.latLngToContainerPoint(ev.latlng), q = plane.fwd(ev.latlng.lat, ev.latlng.lng), m = pxPerM(); let best = 12 / m, at = -1;
    const show = i => long(i) && (i >= a && i <= b || opt.rest);
    lines.forEach((l, i) => {
      if (!show(i)) return;
      for (let k = 1; k < l.xy.length; k++) {
        const [x, y] = l.xy[k - 1], dx = l.xy[k][0] - x, dy = l.xy[k][1] - y, d2 = dx * dx + dy * dy, f = d2 ? Math.max(0, Math.min(1, ((q.e - x) * dx + (q.n - y) * dy) / d2)) : 0;
        const d = Math.hypot(q.e - x - f * dx, q.n - y - f * dy); if (d < best || d === best && i > at) { best = d; at = i; }
      }
    });
    pick = at; update();
  });
  map.on('zoomend', () => { if (shown && opt.width) draw(); });
  // Pfeiltasten: rechts/links am neuen Ende, mit Umschalt am alten Ende; Bild auf/ab zehn auf einmal. Vor der Karte, die sonst schwenkt.
  document.addEventListener('keydown', e => {
    if (!shown || tool || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.ctrlKey || e.altKey || e.metaKey) return;
    const n = { ArrowRight: 1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
    if (n) { e.preventDefault(); e.stopPropagation(); stop(); move(e.shiftKey ? 'a' : 'b', n); }
    else if (e.key === 'Escape' && pick >= 0) { pick = -1; update(); }
  }, true);

  // die eigene Ebene der Kontur und die Spuren samt Namen würden die alten Linien verdecken
  const COVERING = ['contour', 'tracks'], uncover = () => COVERING.forEach(id => map.removeLayer(exLayers[id]));

  return {
    rowsOf,
    show(on) {
      if (on === shown) return;
      shown = on;
      if (on) { read(); layer.addTo(map); uncover(); update(); }
      else { stop(); layer.remove(); COVERING.forEach(showLayer); }
    },
    refresh() { if (!shown) return; uncover(); if (read()) update(); },
    lang() { if (shown) uncover(); update(); }
  };
})();
applyUi();                                                         // das gemerkte Register kann schon „Alte Linien umwandeln“ sein
