// AOG Feldeditor – Felder von AgOpenWeb (field.geojson und Beidateien) lesen und schreiben

// ---------- AgOpenWeb ----------
// AgOpenWeb speichert ein Feld in einer Datei, field.geojson; jedes Teil ist ein Feature mit „role“. Grundsatz beim
// Speichern: Was hier nicht geändert wurde, bleibt Zeichen für Zeichen, wie es war – auch alles, was der Editor nicht kennt.
// Jedes Element (Grenze, Spur, Fahne …) merkt sich dazu sein Feature in „src“ und wird beim Speichern damit verglichen.
const AOW_FILE = 'field.geojson', AOW_FORMAT = 1;
const AOW_TEXTS = ['HeadlandSegments.json', 'PerImplement.json', 'ActiveTrack.txt', 'TramSystems.json', 'contours.geojson',
  'recorded-paths.geojson', 'field.origin', 'agshare.txt', 'elevation.csv'];
// Fahnenfarben von AgOpenWeb (FlagColor): Rot, Grün, Gelb, Blau, Orange, Lila, Cyan, Rosa, Weiß, Schwarz
const AOW_FLAG_COLORS = ['#ff3b30', '#34c759', '#ffd60a', '#0a84ff', '#ff9500', '#af52de', '#32d7ef', '#ff7ab8', '#ffffff', '#000000'];
const AOW_FLAG_NAMES = ['red', 'green', 'yellow', 'blue', 'orange', 'purple', 'cyan', 'pink', 'white', 'black'];
const flagColors = () => aow ? AOW_FLAG_COLORS : FLAG_COLORS;
const flagColorNames = () => aow ? AOW_FLAG_NAMES : ['red', 'green', 'purple'];

const aowProps = f => f && f.properties || {};
const aowRole = f => aowProps(f).role || '';
const aowJson = s => JSON.parse(String(s).replace(/^\uFEFF/, ''));
const aowText = o => JSON.stringify(o, null, 2);
const aowIsPos = c => Array.isArray(c) && isFinite(c[0]) && isFinite(c[1]) && c[0] !== null && c[1] !== null;
const aowCoords = f => {
  const g = f && f.geometry || {}, c = g.type === 'Polygon' ? (g.coordinates || [])[0] : g.coordinates;
  return Array.isArray(c) ? c.filter(aowIsPos) : [];
};
// Ring ohne den wiederholten ersten Punkt am Ende
function aowOpenRing(c) {
  const a = c[0], z = c[c.length - 1];
  return c.length > 1 && Math.abs(a[0] - z[0]) < 1e-9 && Math.abs(a[1] - z[1]) < 1e-9 ? c.slice(0, -1) : c;
}
const aowDrive = p => p.atObstacle ? p.atObstacle === 'driveThrough' : p.isDriveThrough === true;
const aowBndFlag = b => /^true$/i.test(b.flagLines[0] || '');
const aowTrackKey = tr => JSON.stringify([tr.mode, tr.a, tr.b, tr.pts]);
const aowSamePts = (a, b) => !!a && a.length === b.length && a.every((p, i) => Math.abs(p.e - b[i].e) < 1e-6 && Math.abs(p.n - b[i].n) < 1e-6);
const aowBroken = f => t('aowBad', f);

// Liest field.geojson; wirft, wenn die Datei kein Feld von AgOpenWeb ist
function parseAow(found) {
  let fc;
  try { fc = aowJson(found[AOW_FILE]); } catch (e) { throw new Error(aowBroken(AOW_FILE)); }
  const meta = fc && Array.isArray(fc.features) && fc.features.find(f => aowRole(f) === 'metadata'), m = aowProps(meta);
  const la = Number(m.originLatitude), lo = Number(m.originLongitude);
  if (!meta || m.originLatitude == null || m.originLongitude == null || !isFinite(la) || !isFinite(lo)) throw new Error(aowBroken(AOW_FILE));
  const A = { fc, text: found[AOW_FILE], side: {}, linked: new Set(), readOnly: (Number(m.formatVersion) || 1) > AOW_FORMAT, isNew: false, cov: null };
  AOW_TEXTS.forEach(n => { if (found[n] !== undefined) A.side[n] = found[n]; });
  A.plane = Plane(la, lo);
  aowLinkFeatures(A);
  return A;
}
// Grenzen und Fahnen aus den Features; die Innengrenzen zählen erst, wenn es eine Außengrenze gibt (sonst bleiben sie unverändert in der Datei)
function aowLinkFeatures(A) {
  const ring = f => aowOpenRing(aowCoords(f)), pts = f => ring(f).map(c => A.plane.fwd(c[1], c[0]));
  const outer = A.fc.features.find(f => aowRole(f) === 'outer-boundary' && ring(f).length > 2);
  const inner = outer ? A.fc.features.filter(f => aowRole(f) === 'inner-boundary' && ring(f).length > 2) : [];
  A.outer = outer || null;
  A.bnds = (outer ? [outer, ...inner] : []).map(f => {
    const p = pts(f);
    return { flagLines: [f !== outer && aowDrive(aowProps(f)) ? 'True' : 'False'], pts: p, orig: [], dirty: false, src: f, srcPts: p.map(q => ({ ...q })) };
  });
  A.flags = A.fc.features.filter(f => aowRole(f) === 'flag' && aowIsPos((f.geometry || {}).coordinates)).map(f => {
    const p = aowProps(f), c = f.geometry.coordinates, id = Number(p.id) || 0, col = Number(p.color);
    // die Notiz ist im Editor der Name der Fahne: ohne Notiz gilt der Name, außer es ist nur „Flag 3“
    const fl = { lat: c[1], lon: c[0], heading: 0, color: AOW_FLAG_COLORS[col] ? col : 0, id, notes: p.notes || (p.name && p.name !== 'Flag ' + id ? p.name : '') };
    return Object.assign(fl, { src: f, was: { ...fl } });
  });
  A.linked = new Set([...A.bnds, ...A.flags].map(x => x.src));
}

// Spuren, Vorgewende, Kontur … (Gegenstück zu parseExtras)
function aowExtras() {
  const F = aow.fc.features, bad = [], latlng = c => [c[1], c[0]], loc = c => { const p = diskPlane.fwd(c[1], c[0]); return [p.e, p.n]; };
  const side = (n, role) => {
    if (aow.side[n] === undefined) return [];
    try { return aowJson(aow.side[n]).features.filter(f => aowRole(f) === role && aowCoords(f).length > 1); } catch (e) { bad.push(n); return []; }
  };
  const tracks = [];
  F.filter(f => aowRole(f) === 'track').forEach(f => {
    const c = aowCoords(f), p = aowProps(f), type = Number(p.trackType) || 0;
    if (c.length < 2) return;                                // unbrauchbar: bleibt unverändert in der Datei
    const tr = { name: String(p.name || ''), nudge: String(p.nudgeDistance || 0), visible: p.isVisible === false ? 'False' : 'True', a: [0, 0], b: [0, 0], pts: [], heading: 0 };
    if (c.length === 2) {
      const a = tr.a = loc(c[0]), b = tr.b = loc(c[1]);
      Object.assign(tr, { mode: 2, heading: normH(Math.atan2(b[0] - a[0], b[1] - a[1])) });
    } else {
      const ends = [loc(c[0]), loc(c[c.length - 1])], closed = p.isClosed === true || Math.hypot(ends[0][0] - ends[1][0], ends[0][1] - ends[1][1]) < 1;
      tr.mode = type === 64 ? 64 : closed ? 32 : 4;
      tr.pts = (tr.mode === 32 ? aowOpenRing(c) : c).map(latlng);
      if (tr.mode === 64) { const q = centroid(aowOpenRing(c).map(v => diskPlane.fwd(v[1], v[0]))); tr.a = [q.e, q.n]; }
      let x = 0, y = 0; headingsOf(tr.pts.map(v => diskPlane.fwd(v[0], v[1]))).forEach(h => { x += Math.cos(h); y += Math.sin(h); });
      tr.heading = normH(Math.atan2(y, x));
    }
    tr.src = f; tr.srcKey = aowTrackKey(tr); tr.srcMode = tr.mode;
    tracks.push(tr);
  });
  // Vorgewende: AgOpenWeb arbeitet mit der ersten „headland-line“; die Fläche „headland“ gilt nur, solange es keine gibt
  const lines = F.filter(f => aowRole(f) === 'headland-line' && aowCoords(f).length > 1);
  const hd = lines.find(f => aowOpenRing(aowCoords(f)).length > 2) || F.find(f => aowRole(f) === 'headland' && aowCoords(f).length > 2);
  const img = F.find(f => aowRole(f) === 'background-image' && aowCoords(f).length > 3), rec = side('recorded-paths.geojson', 'recorded-path');
  const cur = rec.find(f => aowProps(f).current === true) || rec[rec.length - 1];
  const c = img ? aowCoords(img) : [], la = c.map(v => v[1]), lo = c.map(v => v[0]);
  aow.hd = hd || null;
  ex = {
    sections: aow.cov, tracks,
    headland: hd ? [aowOpenRing(aowCoords(hd)).map(latlng)] : [],
    headlines: lines.filter(f => f !== hd).map(f => ({ name: String(aowProps(f).name || ''), pts: aowCoords(f).map(latlng), show: true, src: f })),
    tram: null,
    contour: side('contours.geojson', 'contour').map(f => aowCoords(f).map(latlng)),
    recpath: cur ? aowCoords(cur).map(latlng) : [], recMore: rec.filter(f => f !== cur).map(f => aowCoords(f).map(latlng)),
    backpic: img ? [[Math.min(...la), Math.min(...lo)], [Math.max(...la), Math.max(...lo)]] : null
  };
  tracks.concat(ex.headlines).forEach(x => aow.linked.add(x.src));
  return bad;
}

// ---------- Ordner lesen ----------
const aowIsImage = n => /\.(png|jpe?g|webp)$/i.test(n);
// all: Dateiname → File. Liefert die Texte und setzt das Hintergrundbild, das field.geojson nennt
async function aowPickFiles(all) {
  const by = n => { const k = Object.keys(all).find(x => x.toLowerCase() === n.toLowerCase()); return k && all[k]; }, found = {};
  for (const n of [AOW_FILE, ...AOW_TEXTS]) { const f = by(n); if (f) found[n] = await f.text(); }
  let pic = null;
  try { const m = aowJson(found[AOW_FILE]).features.find(f => aowRole(f) === 'background-image'); if (m) pic = by(String(aowProps(m).image || 'background.png')); } catch (e) { /* meldet parseAow */ }
  setBackPic(pic || null);
  return found;
}
async function aowReadDir(dir) {
  const all = {};
  for await (const [name, h] of dir.entries())
    if (h.kind === 'file' && (aowIsImage(name) || [AOW_FILE, ...AOW_TEXTS].some(n => n.toLowerCase() === name.toLowerCase()))) all[name] = await h.getFile();
  return aowPickFiles(all);
}
// Liegen noch Dateien von AgOpenGPS im Ordner, gelten die: AgOpenWeb liest sie beim nächsten Öffnen ein und ersetzt damit field.geojson
async function aowIsField(dir) {
  const has = async n => { try { await dir.getFileHandle(n); return true; } catch (e) { return false; } };
  return !(await has('Field.txt')) && has(AOW_FILE);
}

// ---------- Features bauen ----------
// Punkte {e,n} im aktuellen Ursprung → [Länge, Breite, Richtung zum nächsten Punkt]; der letzte wiederholt die Richtung davor
function aowLine(P, closed) {
  const Q = closed ? P.concat([P[0]]) : P, h = [];
  for (let i = 0; i + 1 < Q.length; i++) h.push(normH(Math.atan2(Q[i + 1].e - Q[i].e, Q[i + 1].n - Q[i].n)));
  h.push(closed ? h[0] : h[h.length - 1]);
  return Q.map((p, i) => { const [la, lo] = plane.inv(p.e, p.n); return [lo, la, h[i]]; });
}
const aowFeature = (type, coordinates, properties) => ({ type: 'Feature', geometry: { type, coordinates }, properties });
const aowHa = P => area(P) / 10000;

function aowBndFeature(b, i) {
  const same = b.src && aowSamePts(b.srcPts, b.pts), old = b.src ? aowProps(b.src) : b.carry, drive = i > 0 && aowBndFlag(b);
  if (same && (i === 0 || drive === aowDrive(old))) return b.src;
  // eine neu gezeichnete Außengrenze bleibt hart oder weich, wie die alte war
  const p = i === 0 ? { ...(old || (aow.outer ? aowProps(aow.outer) : { isHard: false })), role: 'outer-boundary', isDriveThrough: false }
    : { ...(old || { isHard: true, atObstacle: 'turn', isLow: false }), role: 'inner-boundary' };
  if (i > 0 && (!old || drive !== aowDrive(old))) { p.isDriveThrough = drive; p.atObstacle = drive ? 'driveThrough' : 'turn'; }
  if (same) return { ...b.src, properties: p };
  p.areaHectares = aowHa(b.pts);
  if (b.src) { delete p.circleCenter; delete p.circleDiameter; }        // von Hand geändert: kein Kreis mehr
  const g = aowFeature('Polygon', [aowLine(b.pts, true)], p);
  return b.src ? { ...b.src, geometry: g.geometry, properties: p } : g;
}
function aowTrackFeature(tr) {
  const p0 = tr.src ? aowProps(tr.src) : null, sameGeo = tr.src && aowTrackKey(tr) === tr.srcKey;
  if (sameGeo && String(p0.name || '') === tr.name) return tr.src;
  if (sameGeo) return { ...tr.src, properties: { ...p0, name: tr.name } };
  const P = (tr.mode === 2 ? [wgs(...tr.a), wgs(...tr.b)] : tr.pts).map(v => plane.fwd(v[0], v[1])), closed = tr.mode === 32;
  const p = p0 ? { ...p0, name: tr.name } : { role: 'track', name: tr.name, trackType: tr.mode, isClosed: closed, noPassOffset: false, nudgeDistance: 0, isVisible: true };
  if (p0 && tr.mode !== tr.srcMode) { p.trackType = tr.mode; p.isClosed = closed; }
  const g = aowFeature('LineString', aowLine(P, closed), p);
  return tr.src ? { ...tr.src, geometry: g.geometry, properties: p } : g;
}
function aowFlagFeature(f) {
  const w = f.was, moved = !f.src || f.lat !== w.lat || f.lon !== w.lon, noted = !f.src || f.notes !== w.notes, col = !f.src || f.color !== w.color, renum = !!f.src && f.id !== w.id;
  if (f.src && !moved && !noted && !col && !renum) return f.src;
  const p = f.src ? { ...aowProps(f.src) } : { role: 'flag', name: '', color: 0, id: f.id };
  if (col) p.color = f.color;
  if (renum) { p.id = f.id; if (p.name === 'Flag ' + w.id) p.name = 'Flag ' + f.id; }
  if (noted) {
    const both = p.notes && p.name && p.name !== p.notes;      // Name und Notiz getrennt geführt: nur die Notiz ändern
    if (!both) p.name = f.notes || 'Flag ' + f.id;
    if (f.notes) p.notes = f.notes; else delete p.notes;
  }
  const geometry = moved ? { ...(f.src ? f.src.geometry : { type: 'Point' }), coordinates: [f.lon, f.lat] } : f.src.geometry;
  return { ...(f.src || { type: 'Feature' }), geometry, properties: p };
}

// ---------- Speichern ----------
// Vorgewende-Abschnitte (HeadlandSegments.json): daraus rechnet AgOpenWeb das Vorgewende beim Öffnen neu. Nach einer neuen
// Außengrenze wie dort: Abschnitte um die ganze Grenze und entlang der Spuren bekommen den neuen Ring, einzelne Kanten
// gehörten zu alten Grenzpunkten und fallen weg.
function aowSegments(ring) {
  let list;
  try { list = aowJson(aow.side['HeadlandSegments.json'] || '[]'); } catch (e) { return null; }
  if (!Array.isArray(list) || !list.length) return null;
  const all = s => s.Type === 'Boundary' || s.Type === 'AlongPasses', n = ring.length;
  const h = ring.map((p, i) => { const q = ring[(i + 1) % n]; return normH(Math.atan2(q.e - p.e, q.n - p.n)); });
  const pts = ring.concat([ring[0]]).map((p, i) => [p.e, p.n, h[i % n]]);
  return { dropped: list.filter(s => !all(s)).length,
    list: list.filter(all).map(s => ({ ...s, BoundaryPoints: pts, BoundaryStartIndex: 0, BoundaryEndIndex: pts.length - 1 })) };
}

// Was zu schreiben ist: { files: {Name: Text}, fc, note } – ohne Änderung bleibt files leer
function aowOutputs() {
  const files = {}, F = aow.fc.features, notes = [], role = r => f => aowRole(f) === r;
  const B = bnds.map(aowBndFeature), outerChanged = (B[0] || null) !== aow.outer && !(bnds[0] && bnds[0].src && aowSamePts(bnds[0].srcPts, bnds[0].pts));

  // Vorgewende: neu gesetzt, gelöscht oder unverändert
  let hdSet = !!generated['Headland.txt'] && ex.headland.length > 0, hdClear = !hdSet && !!clearedFiles['Headland.txt'];
  if (outerChanged && !hdSet && !hdClear) {
    if (!bnds.length) hdClear = !!aow.hd;
    else {
      const s = aowSegments(bnds[0].pts);
      if (s && s.list.length) files['HeadlandSegments.json'] = aowText(s.list);
      if (s && !s.list.length) hdClear = true;                 // wie in AgOpenWeb: ohne Abschnitte kein Vorgewende
      if (s && s.dropped) notes.push(t(s.list.length ? 'aowSegsDropped' : 'aowHdDropped'));
      if (!s && aow.hd) notes.push(t('aowHdStays'));
    }
  }
  if ((hdSet || hdClear) && aow.side['HeadlandSegments.json'] !== undefined && aow.side['HeadlandSegments.json'].trim() !== '[]') files['HeadlandSegments.json'] = '[]';
  const linesGone = !!clearedFiles['Headlines.txt'], isHd = f => aowRole(f) === 'headland-line' || aowRole(f) === 'headland';
  const headland = [];
  if (hdSet) {
    const o = aow.hd && aowRole(aow.hd) === 'headland-line' ? aow.hd : null, P = ex.headland[0].map(v => plane.fwd(v[0], v[1]));
    headland.push(aowFeature('LineString', aowLine(P, true), { ...(o ? aowProps(o) : { role: 'headland-line', name: 'Headland', mode: 0 }), moveDistance: cfg.hdDist, aPointIndex: 0 }));
  }
  const keepHd = f => {                                        // vorhandene Vorgewende-Features: null = weg
    if (hdSet || hdClear) return null;
    const h = ex.headlines.find(x => x.src === f);
    if (!h) return f;
    if (h.deleted || linesGone) return null;
    return h.name === String(aowProps(f).name || '') ? f : { ...f, properties: { ...aowProps(f), name: h.name } };
  };

  const groups = {
    'outer-boundary': B.slice(0, 1), 'inner-boundary': B.slice(1), 'headland-line': headland,
    track: ex.tracks.filter(x => !x.deleted).map(aowTrackFeature), flag: flags.map(aowFlagFeature)
  }, done = new Set(), out = [];
  const emit = r => { if (!done.has(r)) { done.add(r); out.push(...groups[r]); } };
  F.forEach(f => {
    const r = aowRole(f);
    if (r === 'metadata' && f === F.find(role('metadata'))) return;
    if (isHd(f)) { if (hdSet) emit('headland-line'); const k = keepHd(f); if (k) out.push(k); return; }
    if (r === 'background-image' && clearedFiles['BackPic.txt']) return;
    if (aow.linked.has(f)) { emit(r); return; }                 // gehört zu einem Element des Editors
    out.push(f);
  });
  Object.keys(groups).forEach(emit);

  // Kopf: nur neu, wenn sich etwas geändert hat
  const rest = F.filter(f => f !== F.find(role('metadata')));
  if (aow.isNew || out.length !== rest.length || out.some((f, i) => f !== rest[i])) {
    const m = F.find(role('metadata')), now = new Date().toISOString(), p = { ...aowProps(m), lastModifiedDate: now };
    p.areaHectares = bnds.length ? Math.max(0, aowHa(bnds[0].pts) - bnds.slice(1).reduce((s, b) => s + aowHa(b.pts), 0)) : 0;
    let geometry = m.geometry;
    if (aow.isNew) {
      Object.assign(p, { name: newFieldName, originLatitude: plane.lat0, originLongitude: plane.lon0, createdDate: now });
      geometry = { type: 'Point', coordinates: [plane.lon0, plane.lat0] };
      files['field.origin'] = plane.lat0.toFixed(8) + ',' + plane.lon0.toFixed(8);
    }
    files[AOW_FILE] = aowText({ ...aow.fc, features: [{ ...m, geometry, properties: p }, ...out] });
  }

  // Beidateien
  const drop = (n, r) => { if (aow.side[n] !== undefined) { try { const g = aowJson(aow.side[n]); files[n] = aowText({ ...g, features: g.features.filter(f => aowRole(f) !== r) }); } catch (e) { throw new Error(aowBroken(n)); } } };
  if (clearedFiles['Contour.txt']) drop('contours.geojson', 'contour');
  if (clearedFiles['RecPath.txt']) drop('recorded-paths.geojson', 'recorded-path');
  // umbenannte Spuren: die gewählte Spur und die Fahrgassen verweisen über den Namen darauf
  const ren = new Map(ex.tracks.filter(x => x.src && !x.deleted && x.name !== String(aowProps(x.src).name || '')).map(x => [String(aowProps(x.src).name || ''), x.name]));
  if (ren.size) {
    const S = aow.side, a = S['ActiveTrack.txt'];
    if (a !== undefined && ren.has(a.trim())) files['ActiveTrack.txt'] = a.replace(a.trim(), () => ren.get(a.trim()));
    [['PerImplement.json', 'chosenLine'], ['TramSystems.json', 'ReferenceTrackName']].forEach(([n, key]) => {
      if (S[n] === undefined) return;
      let hit = false;
      try {
        const o = JSON.parse(S[n].replace(/^\uFEFF/, ''), (k, v) => k === key && ren.has(v) ? (hit = true, ren.get(v)) : v);
        if (hit) files[n] = aowText(o);
      } catch (e) { /* unlesbar: nicht anfassen */ }
    });
  }
  return { files, notes };
}

async function aowDiskText(dir, name) {
  try { return await (await (await dir.getFileHandle(name)).getFile()).text(); } catch (e) { if (e.name === 'NotFoundError') return undefined; throw e; }
}
async function saveAow() {
  try {
    if (aow.readOnly) { setStatus(t('aowNewer'), 'err'); return false; }
    const { files: outs, notes } = aowOutputs();
    // field.geojson zuletzt: bricht das Schreiben vorher ab, ist das Feld selbst noch das alte
    const names = Object.keys(outs).sort((a, b) => (a === AOW_FILE) - (b === AOW_FILE));
    if (!names.length) { unsaved = false; updateTitle(); setStatus(t('nothingToSave'), ''); return true; }
    if (newFieldName && rootHandle) dirHandle = await rootHandle.getDirectoryHandle(newFieldName, { create: true });
    if (dirHandle) {
      const disk = {};
      for (const n of new Set([AOW_FILE, ...names])) disk[n] = await aowDiskText(dirHandle, n);
      // AgOpenWeb schreibt dieselben Dateien: hat es seit dem Öffnen gespeichert, wird nichts überschrieben
      const known = n => n === AOW_FILE ? (aow.isNew ? undefined : aow.text) : aow.side[n];
      const changedOnDisk = Object.keys(disk).filter(n => disk[n] !== known(n));
      if (changedOnDisk.length) {
        setStatus(t('aowChanged', changedOnDisk.join(', ')), 'err');
        if (!aow.isNew && currentField) askPanel('aowReload', t('aowChangedAsk', currentField), () => openField(currentField), 'aowReload');
        return false;
      }
      const old = names.filter(n => disk[n] !== undefined);
      const bdir = old.length ? await dirHandle.getDirectoryHandle('Backup_' + stamp(), { create: true }) : null;
      for (const n of old) await writeText(bdir, n, disk[n]);
      for (const n of names) { await writeText(dirHandle, n, outs[n]); if (n !== AOW_FILE) aow.side[n] = outs[n]; }
      setStatus([t('saved', names.join(', ')), ...notes].join(' '), notes.length ? 'warn' : 'ok');
    } else {
      for (const n of names) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([outs[n]], { type: 'application/json' }));
        a.download = n; a.click();
        await new Promise(r => setTimeout(r, 300));
      }
      setStatus([t('downloaded', names.join(', ')), ...notes].join(' '), 'ok');
    }
    aowAfterSave(outs);
    if (newFieldName) {
      if (!fieldNames.includes(newFieldName)) { fieldNames.push(newFieldName); fieldNames.sort((a, b) => a.localeCompare(b, 'de')); }
      currentField = newFieldName;
      setStatus(t('fieldCreated', newFieldName), 'ok');
      newFieldName = null;
      renderFieldList();
    }
    updateInfo(); updateTitle();
    return true;
  } catch (e) { setStatus(t('saveError', e.message), 'err'); return false; }
}
// Der gespeicherte Stand ist der neue Ausgangspunkt: Verweise neu knüpfen, Auswahl und Rückgängig-Liste bleiben
function aowAfterSave(outs) {
  for (const n in outs) if (n !== AOW_FILE) aow.side[n] = outs[n];
  diskPlane = plane;
  if (outs[AOW_FILE] !== undefined) {
    aow.text = outs[AOW_FILE]; aow.fc = aowJson(aow.text); aow.plane = plane; aow.isNew = false;
    aowLinkFeatures(aow);
    if (bnds.length === aow.bnds.length) bnds.forEach((b, i) => { b.src = aow.bnds[i].src; b.srcPts = b.pts.map(p => ({ ...p })); b.flagLines = aow.bnds[i].flagLines; b.dirty = false; delete b.carry; });
    else { bnds = aow.bnds; active = 0; sel = -1; undo = []; }
    flags = aow.flags;
  }
  flagsDirty = false; unsaved = false; bndListDirty = false; clearedFiles = {};
  for (const k in generated) delete generated[k];
  initExtras();
  drawAll();
}

// Anfang eines neuen Feldes; Name, Ursprung und Datum kommen beim Speichern hinein
function newAowText(lat, lon) {
  return aowText({ type: 'FeatureCollection', features: [aowFeature('Point', [lon, lat], {
    role: 'metadata', formatVersion: AOW_FORMAT, name: '', originLatitude: lat, originLongitude: lon, convergence: 0, areaHectares: 0, createdDate: '', lastModifiedDate: '' })] });
}
// Feld umbenannt: der Name steht auch in field.geojson und in den Aufträgen. Der Ordnername entscheidet, deshalb ist ein Fehler hier nur ein Hinweis
async function aowRenamed(dir, name) {
  const put = async (d, file, change) => {
    const txt = await aowDiskText(d, file); if (txt === undefined) return null;
    const o = aowJson(txt); if (!change(o)) return null;
    const neu = aowText(o); await writeText(d, file, neu); return { txt, neu };
  };
  const setMeta = fc => { const m = (fc.features || []).find(f => aowRole(f) === 'metadata'); if (!m || (Number(aowProps(m).formatVersion) || 1) > AOW_FORMAT || aowProps(m).name === name) return false; m.properties.name = name; return true; };
  const r = await put(dir, AOW_FILE, setMeta);
  if (r && aow && r.txt === aow.text) { aow.text = r.neu; setMeta(aow.fc); }
  let jobs; try { jobs = await dir.getDirectoryHandle('jobs'); } catch (e) { return; }
  for await (const [, h] of jobs.entries()) if (h.kind === 'directory')
    await put(h, 'job.json', j => { if (!j.fieldName || j.fieldName === name || (Number(j.schemaVersion) || 1) > 1) return false; j.fieldName = name; return true; });
}

// ---------- Teilen, Kombinieren, Überlagern ----------
// Ring einer Grenze für einen Feld-Bauplan: die Eigenschaften (hart, umfahren, Kreis …) reisen mit
function specRing(b, i) {
  const r = b.pts.slice();
  if (aow) r.props = { ...aowProps(aowBndFeature(b, i)) };
  return r;
}
async function readOtherAow(d, name) {
  const keepEx = ex, keepAow = aow, keepPlane = diskPlane, text = await aowDiskText(d, AOW_FILE);
  const A = parseAow({ [AOW_FILE]: text });
  try {                                                        // nur lesen, das offene Feld bleibt unberührt
    aow = A; diskPlane = A.plane; aowExtras();
    return {
      name, rings: A.bnds.map(b => Object.assign(b.pts.map(p => A.plane.inv(p.e, p.n)), { props: { ...aowProps(b.src) } })),
      tracks: tracksLL(ex.tracks, v => A.plane.inv(v[0], v[1])), flags: A.flags, tram: []
    };
  } finally { ex = keepEx; aow = keepAow; diskPlane = keepPlane; }
}

// ---------- Bearbeitete Fläche ----------
// Kacheln des zuletzt geöffneten Auftrags (jobs/<Auftrag>/coverage/d), 0,1 m je Zelle, nur zur Ansicht und für „Aus bearbeiteter Fläche“
const AOW_CRC = (() => { const T = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; T[i] = c; } return T; })();
function aowTile(buf, tx, ty) {                                 // 1024 × 1024 Bit oder null (beschädigt)
  if (buf.byteLength < 32) return null;
  const v = new DataView(buf), len = v.getUint32(24, true), SIZE = 131072;
  if (v.getUint32(0, true) !== 0x54564F43 || v.getUint8(4) !== 1 || v.getUint8(5) !== 0 || v.getInt32(8, true) !== tx || v.getInt32(12, true) !== ty || len !== buf.byteLength - 32) return null;
  const p = new Uint8Array(buf, 32, len); let c = 0xFFFFFFFF;
  for (let i = 0; i < len; i++) c = AOW_CRC[(c ^ p[i]) & 255] ^ (c >>> 8);
  if (((c ^ 0xFFFFFFFF) >>> 0) !== v.getUint32(28, true)) return null;
  if (v.getUint8(6) === 0) return len === SIZE ? p : null;
  if (v.getUint8(6) !== 1 || len % 3) return null;
  const o = new Uint8Array(SIZE); let at = 0;
  for (let i = 0; i < len; i += 3) { const run = p[i] | p[i + 1] << 8; if (at + run > SIZE) return null; o.fill(p[i + 2], at, at + run); at += run; }
  return at === SIZE ? o : null;
}
async function aowLatestJob(dir) {
  let jobs, best = null; try { jobs = await dir.getDirectoryHandle('jobs'); } catch (e) { return null; }
  for await (const [name, h] of jobs.entries()) {
    if (h.kind !== 'directory') continue;
    try {
      const j = aowJson(await aowDiskText(h, 'job.json')); if ((Number(j.schemaVersion) || 1) > 1) continue;
      const d = await (await h.getDirectoryHandle('coverage')).getDirectoryHandle('d'), at = Date.parse(j.lastOpenedAt || j.startedAt) || 0;
      if (!best || at > best.at) best = { name, d, at };
    } catch (e) { /* ohne job.json oder ohne bearbeitete Fläche */ }
  }
  return best;
}
async function aowReadCoverage(dir, pl) {
  const job = await aowLatestJob(dir), tiles = []; if (!job) return null;
  for await (const [n, h] of job.d.entries()) {
    const m = /^(-?\d+)_(-?\d+)\.tile$/.exec(n); if (!m || h.kind !== 'file') continue;
    const bits = aowTile(await (await h.getFile()).arrayBuffer(), +m[1], +m[2]);
    if (bits) tiles.push({ tx: +m[1], ty: +m[2], bits });
  }
  if (!tiles.length) return null;
  const lim = (k, f) => f(...tiles.map(q => q[k])), x0 = lim('tx', Math.min) * 1024, y0 = lim('ty', Math.min) * 1024;
  const WW = (lim('tx', Math.max) + 1) * 1024 - x0, HH = (lim('ty', Math.max) + 1) * 1024 - y0;
  let k = 5; while (WW / k > 6000 || HH / k > 6000) k *= 2;      // Zellen zu 0,5 m, bei sehr großen Feldern gröber
  const W = Math.ceil(WW / k), H = Math.ceil(HH / k), cnt = new Uint16Array(W * H); let bitsOn = 0;
  for (const { tx, ty, bits } of tiles) {
    const ox = tx * 1024 - x0, oy = ty * 1024 - y0;
    for (let y = 0; y < 1024; y++) {
      const row = ((oy + y) / k | 0) * W;
      for (let b = 0; b < 128; b++) { const v = bits[y * 128 + b]; if (v) for (let i = 0; i < 8; i++) if (v >> i & 1) { cnt[row + ((ox + b * 8 + i) / k | 0)]++; bitsOn++; } }
    }
  }
  const half = k * k / 2, cvs = document.createElement('canvas'); cvs.width = W; cvs.height = H;
  const cx = cvs.getContext('2d'), img = cx.createImageData(W, H), col = [27, 151, 160], open = new Map(), rects = [];
  for (let y = 0; y < H; y++) {
    const now = new Map();
    for (let x = 0; x < W;) {
      if (cnt[y * W + x] < half) { x++; continue; }
      const s = x; while (x < W && cnt[y * W + x] >= half) { const q = ((H - 1 - y) * W + x) * 4; img.data[q] = col[0]; img.data[q + 1] = col[1]; img.data[q + 2] = col[2]; img.data[q + 3] = 255; x++; }
      const key = s + ',' + x, r = open.get(key) || { s, x, y0: y };   // gleiche Breite wie in der Zeile davor: dasselbe Rechteck
      r.y1 = y + 1; if (!open.has(key)) rects.push(r); now.set(key, r);
    }
    open.clear(); now.forEach((r, key) => open.set(key, r));
  }
  cx.putImageData(img, 0, 0);
  const at = (x, y) => pl.inv((x0 + x * k) / 10, (y0 + y * k) / 10);
  return { job: job.name, area: bitsOn / 100, patches: rects.map(r => ({ color: col, ring: [at(r.s, r.y0), at(r.x, r.y0), at(r.x, r.y1), at(r.s, r.y1)] })),
    img: cvs.toDataURL(), bounds: [at(0, 0), at(W, H)] };
}
async function aowLoadCoverage(dir) {
  const A = aow; if (!A) return;
  try {
    const c = await aowReadCoverage(dir, A.plane);
    if (aow !== A || !c) return;                               // inzwischen ist ein anderes Feld offen
    A.cov = ex.sections = c;
    drawLayer('sections'); renderLayerList(); updateInfo();
  } catch (e) { console.warn('coverage', e); }
}

// ---------- Fahrzeug- und Geräteprofile ----------
// JSON-Profile von AgOpenWeb mit den Namen, die der Editor von AgOpenGPS kennt
async function readAowProfile(fh, key) {
  const o = aowJson(await (await fh.getFile()).text());
  if (key === 'vehicles') return o.vehicle ? { setVehicle_trackWidth: o.vehicle.trackWidth } : null;
  if (!o.tool) return null;
  const w = o.sections && Array.isArray(o.sections.widths) ? o.sections.widths.slice(0, o.sections.count || undefined).reduce((s, x) => s + (Number(x) || 0), 0) / 100 : 0;
  return { setVehicle_toolWidth: Math.round((w > 0 ? w : Number(o.tool.width) || 0) * 1000) / 1000, setVehicle_toolOverlap: o.tool.overlap };
}
