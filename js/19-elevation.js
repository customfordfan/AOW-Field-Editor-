// AOG Feldeditor – Höhen in 3D: aufgezeichnete Höhenpunkte, geschätztes Gelände, Feldgrenze und der Traktor live
// Übernommen aus dem Elevation viewer (https://github.com/customfordfan/elevation-viewer). WebGL ohne Bibliothek.
// Alles in einer eigenen Kapsel, nach außen gibt es nur: show(an/aus), refresh() und lang().
//
// Koordinaten: Ost/Nord in Metern im Ursprung der Dateien auf der Platte (diskPlane), so wie AgOpenGPS/AgOpenWeb sie
// aufzeichnen und wie der Traktor sie live meldet. In WebGL: x = Ost, y = Höhe (überhöht), z = −Nord, Mitte der Punkte = 0.
const elevation = (() => {
  const canvas = $('elCanvas'), MAX_CELLS = 400;          // Raster höchstens 400 × 400 Zellen, darüber werden die Zellen größer
  const opt = { ex: 3, cs: 2, reach: 10, points: true, grid: true, bnd: true, follow: true, slide: false, live: false, host: '' };
  try { Object.assign(opt, JSON.parse(localStorage.getItem('aogElev') || '{}')); } catch (e) { }
  const keep = () => { try { localStorage.setItem('aogElev', JSON.stringify(opt)); } catch (e) { } };

  let shown = false, source = '', seen = {};              // source: '' | 'field' | 'file' | 'demo'; seen: zuletzt gelesener Stand des Feldes
  let fileName = '', pts = [], box = null, grid = null, cam = null, topY = 0;
  let tractor = null, trail = [], trailDirty = false, lastY = 0;

  // ---------- Höhendateien lesen ----------
  const num = s => s !== undefined && String(s).trim() !== '' && isFinite(+s) ? +s : NaN;
  // Elevation.txt von AgOpenGPS: Lat,Lon,Höhe,Qualität,Ost,Nord,Heading,Roll – ab 1000 m stehen Tausenderkommas in Ost/Nord
  function agRow(f) {
    if (f.length < 8) return null;
    const en = [], end = f.length - 2;
    let k = 4;
    for (let c = 0; c < 2; c++) {
      let s = '';
      while (k < end) {
        const p = f[k++].trim();
        if (s && !/^\d{3}/.test(p)) return null;
        s += p;
        if (p.includes('.')) break;
      }
      en.push(num(s));
    }
    const p = [en[0], en[1], num(f[2])];
    return k === end && p.every(isFinite) ? p : null;
  }
  // Liefert [Ost, Nord, Höhe] je Zeile (leer, wenn nichts aufgezeichnet ist) oder null, wenn es keine Höhendatei ist
  function parse(text) {
    const lines = String(text).split(/\r?\n/), k = lines.findIndex(l => /^\uFEFF?\s*latitude\s*,/i.test(l));
    if (k < 0) return null;
    const head = lines[k].trim().toLowerCase().split(',').map(s => s.trim());
    const ie = head.indexOf('easting'), iN = head.indexOf('northing'), iz = head.indexOf('elevation'), out = [];
    if (ie < 0 || iN < 0 || iz < 0) return null;
    for (let i = k + 1; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      const c = lines[i].split(',');
      let p = c.length === head.length ? [num(c[ie]), num(c[iN]), num(c[iz])] : null;
      if (!p || !p.every(isFinite)) p = agRow(c);
      if (p) out.push(p);
    }
    return out;
  }

  // ---------- Quelle der Punkte ----------
  const fieldText = () => !plane ? undefined : aow ? files['elevation.csv'] : files['Elevation.txt'];
  function setPoints(list, src, name) {
    source = src; fileName = name || ''; pts = list; trail = []; trailDirty = true; box = null; grid = null;
    for (const [e, n, z] of pts) {
      if (!box) box = { e0: e, e1: e, n0: n, n1: n, z0: z, z1: z };
      if (e < box.e0) box.e0 = e; if (e > box.e1) box.e1 = e;
      if (n < box.n0) box.n0 = n; if (n > box.n1) box.n1 = n;
      if (z < box.z0) box.z0 = z; if (z > box.z1) box.z1 = z;
    }
    resetView(); rebuild(); renderTexts();
  }
  function showField() {
    const txt = fieldText();
    seen = { txt, plane: diskPlane };
    setPoints(txt === undefined ? [] : parse(txt) || [], 'field', '');
  }
  function openText(name, text) {
    const list = parse(text);
    if (!list || !list.length) { setStatus(t(list ? 'elNoRows' : 'elBadFile', name), 'err'); return; }
    setPoints(list, 'file', name);
    setStatus(t('elLoaded', name, list.length), 'ok');
  }
  const openFile = f => f.text().then(txt => openText(f.name, txt)).catch(e => setStatus(t('error', e.message), 'err'));
  function demo() {
    const a = [];
    for (let n = 0; n < 240; n += 8) for (let e = 0; e <= 300; e += 3) a.push([e, n, 100 + 8 * Math.sin(e / 60) + 6 * Math.cos(n / 50) + 0.02 * e]);
    setPoints(a, 'demo', '');
  }
  // Nach jeder Änderung am Feld: anderes Feld oder neue Datei → neu lesen, sonst nur die Grenze nachziehen
  function refresh() {
    if (!shown) return;
    if (!source || seen.txt !== fieldText() || seen.plane !== diskPlane) showField();
    else { buildBoundary(); renderTexts(); need(); }
  }

  // ---------- WebGL ----------
  let gl = null, prog, loc, buf = {}, count = {};
  function initGl() {
    gl = canvas.getContext('webgl', { antialias: true, depth: true });
    if (!gl) return false;
    const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(prog, s); };
    prog = gl.createProgram();
    shader(gl.VERTEX_SHADER, `attribute vec3 p; attribute vec3 col; uniform mat4 m; uniform float sz; uniform float lift; uniform vec2 off; varying vec3 c;
      void main() { gl_Position = m * vec4(p + vec3(0., lift, 0.), 1.); gl_Position.xy += off * gl_Position.w; gl_PointSize = sz; c = col; }`);
    shader(gl.FRAGMENT_SHADER, `precision mediump float; varying vec3 c; uniform float dot_;
      void main() { if (dot_ > .5) { float r = length(gl_PointCoord - .5); if (r > .5) discard; gl_FragColor = vec4(r > .36 && dot_ > .8 ? vec3(0.) : c, 1.); } else gl_FragColor = vec4(c, 1.); }`);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { gl = null; return false; }
    loc = { p: gl.getAttribLocation(prog, 'p'), col: gl.getAttribLocation(prog, 'col') };
    ['m', 'sz', 'lift', 'off', 'dot_'].forEach(u => { loc[u] = gl.getUniformLocation(prog, u); });
    buf = {}; count = {};
    ['floor', 'blocks', 'edges', 'points', 'bnd', 'trail', 'tractor'].forEach(k => { buf[k] = gl.createBuffer(); count[k] = 0; });
    return true;
  }
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); gl = null; });
  canvas.addEventListener('webglcontextrestored', () => { if (initGl()) { trailDirty = true; rebuild(); } });
  // Eckpunkte zu je sechs Zahlen (x, y, z, r, g, b)
  function upload(name, data) { gl.bindBuffer(gl.ARRAY_BUFFER, buf[name]); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); count[name] = data.length / 6; }
  // Wachsendes Float32Array: ein großes Feld hat einige Millionen Zahlen
  function floats(size) {
    let a = new Float32Array(size), n = 0;
    return {
      push(x, y, z, c, k) { if (n + 6 > a.length) { const b = new Float32Array(a.length * 2); b.set(a); a = b; } a[n++] = x; a[n++] = y; a[n++] = z; a[n++] = c[0] * k; a[n++] = c[1] * k; a[n++] = c[2] * k; },
      get data() { return a.subarray(0, n); }
    };
  }

  // Farbe zur Höhe: 0 = tief (blau) … 1 = hoch (rot)
  const RAMP = [[.2, .3, .8], [.1, .7, .8], [.3, .8, .3], [.95, .9, .3], [.8, .3, .2]];
  function ramp(v) {
    const x = Math.max(0, Math.min(1, v)) * 4, i = Math.min(3, Math.floor(x));
    return RAMP[i].map((c, k) => c + (RAMP[i + 1][k] - c) * (x - i));
  }
  $('elRamp').style.background = 'linear-gradient(to right,' + RAMP.map(c => `rgb(${c.map(v => Math.round(v * 255))})`) + ')';

  const mid = () => [(box.e0 + box.e1) / 2, (box.n0 + box.n1) / 2, (box.z0 + box.z1) / 2];
  const zRange = () => Math.max(box.z1 - box.z0, 0.01);

  // ---------- Gelände schätzen: je Zelle das nach Abstand gewichtete Mittel der Punkte in Reichweite ----------
  function guess() {
    const w = box.e1 - box.e0, h = box.n1 - box.n0, cs = Math.max(opt.cs, Math.max(w, h) / (MAX_CELLS - 1));
    const nx = Math.min(MAX_CELLS, Math.ceil(w / cs - 1e-9) + 1), ny = Math.min(MAX_CELLS, Math.ceil(h / cs - 1e-9) + 1), z = new Float64Array(nx * ny).fill(NaN);
    // Punkte in Fächer sortieren, damit jede Zelle nur ihre Nachbarschaft ansieht
    const reach = Math.max(opt.reach, cs * 0.75), H = Math.max(cs, reach / 4, 2), bx = Math.floor(w / H) + 1, by = Math.floor(h / H) + 1;
    const start = new Uint32Array(bx * by + 1), order = new Uint32Array(pts.length), at = p => Math.floor((p[1] - box.n0) / H) * bx + Math.floor((p[0] - box.e0) / H);
    pts.forEach(p => { start[at(p) + 1]++; });
    for (let i = 0; i < bx * by; i++) start[i + 1] += start[i];
    const fill = start.slice();
    pts.forEach((p, i) => { order[fill[at(p)]++] = i; });
    const rr = Math.ceil(reach / H), r2 = reach * reach;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const e = box.e0 + i * cs, n = box.n0 + j * cs, ci = Math.floor(i * cs / H), cj = Math.floor(j * cs / H);
      let sw = 0, sz = 0;
      for (let b = Math.max(0, cj - rr); b <= Math.min(by - 1, cj + rr); b++) for (let a = Math.max(0, ci - rr); a <= Math.min(bx - 1, ci + rr); a++)
        for (let q = start[b * bx + a]; q < start[b * bx + a + 1]; q++) {
          const p = pts[order[q]], d2 = (p[0] - e) ** 2 + (p[1] - n) ** 2;
          if (d2 > r2) continue;
          const g = 1 / (d2 + 0.25); sw += g; sz += g * p[2];
        }
      if (sw) z[j * nx + i] = sz / sw;
    }
    return { nx, ny, cs, z };
  }
  // Höhe des Geländes (überhöht) an einer Stelle: die Zelle selbst, sonst die nächste in vier Zellen Umkreis, sonst null
  function groundAt(e, n) {
    if (!grid) return null;
    const { nx, ny, cs, z } = grid, ci = Math.round((e - box.e0) / cs), cj = Math.round((n - box.n0) / cs), cz = mid()[2];
    for (let r = 0; r <= 4; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
      const i = ci + di, j = cj + dj;
      if (i >= 0 && j >= 0 && i < nx && j < ny && !isNaN(z[j * nx + i])) return (z[j * nx + i] - cz) * opt.ex;
    }
    return null;
  }

  function rebuild() {
    if (!gl || !box) { need(); return; }
    grid = guess();
    const { nx, ny, cs, z } = grid, [ce, cn, cz] = mid(), zr = zRange(), ex = opt.ex;
    topY = (box.z1 - cz) * ex;
    const P = floats(pts.length * 6), white = [1, 1, 1];
    for (const p of pts) P.push(p[0] - ce, (p[2] - cz) * ex, cn - p[1], white, 1);
    upload('points', P.data);
    // ebener Boden unter der ganzen Fläche, darauf jede Zelle als Block bis zu ihrer Höhe
    const floorY = (box.z0 - cz) * ex - Math.max(2, 0.12 * zr * ex), h = cs / 2;
    const F = floats(36), T = floats(1 << 16), O = floats(1 << 16);
    const quad = (B, a, b, c, d, col, k) => { for (const v of [a, b, c, a, c, d]) B.push(v[0], v[1], v[2], col, k); };
    const x0 = box.e0 - ce - cs, x1 = box.e0 - ce + nx * cs, z0 = cn - box.n0 - ny * cs, z1 = cn - box.n0 + cs;
    quad(F, [x0, floorY, z0], [x1, floorY, z0], [x1, floorY, z1], [x0, floorY, z1], [.2, .22, .26], 1);
    upload('floor', F.data);
    const top = (i, j) => i >= 0 && j >= 0 && i < nx && j < ny && !isNaN(z[j * nx + i]) ? (z[j * nx + i] - cz) * ex : floorY;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const v = z[j * nx + i];
      if (isNaN(v)) continue;
      const y = (v - cz) * ex, col = ramp((v - box.z0) / zr), x = box.e0 + i * cs - ce, s = cn - (box.n0 + j * cs);
      const A = [x - h, s - h], B = [x + h, s - h], C = [x + h, s + h], D = [x - h, s + h];
      quad(T, [A[0], y, A[1]], [D[0], y, D[1]], [C[0], y, C[1]], [B[0], y, B[1]], col, 1);
      for (const [p, q] of [[A, B], [B, C], [C, D], [D, A]]) { O.push(p[0], y, p[1], col, .3); O.push(q[0], y, q[1], col, .3); }
      for (const [di, dj, p, q] of [[1, 0, B, C], [-1, 0, D, A], [0, 1, A, B], [0, -1, C, D]]) {      // Seiten nur, wo der Nachbar tiefer liegt
        const yb = top(i + di, j + dj);
        if (yb < y) quad(T, [p[0], yb, p[1]], [q[0], yb, q[1]], [q[0], y, q[1]], [p[0], y, p[1]], col, .5);
      }
    }
    upload('blocks', T.data); upload('edges', O.data);
    trailDirty = true;
    buildBoundary(); need();
  }
  // Linie auf das Gelände legen; über Lücken bleibt die letzte bekannte Höhe
  function onGround(line, B, col) {
    const [ce, cn] = mid(), step = Math.max(1, grid.cs), P = [];
    line.forEach((b, i) => {
      if (!i) { P.push(b); return; }
      const a = line[i - 1], n = Math.min(2000, Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)));
      for (let k = 1; k <= n; k++) P.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
    });
    const Y = P.map(p => groundAt(p[0], p[1]));
    let y = Y.find(v => v !== null) ?? 0;
    Y.forEach((v, i) => { if (v === null) Y[i] = y; else y = v; });
    for (let i = 1; i < P.length; i++) { B.push(P[i - 1][0] - ce, Y[i - 1], cn - P[i - 1][1], col, 1); B.push(P[i][0] - ce, Y[i], cn - P[i][1], col, 1); }
  }
  // Feldgrenzen: nur zu den Punkten des Feldes, eine andere Datei gehört vielleicht zu einem anderen Feld
  function buildBoundary() {
    if (!gl || !box || !grid) return;
    const B = floats(1 << 12);
    if (source === 'field') bnds.forEach((b, i) => {
      if (b.hidden || b.pts.length < 2) return;
      const ring = b.pts.map(p => { const [la, lo] = plane.inv(p.e, p.n), q = diskPlane.fwd(la, lo); return [q.e, q.n]; });
      onGround([...ring, ring[0]], B, i ? [1, .83, 0] : [1, .42, .37]);
    });
    upload('bnd', B.data);
  }

  // ---------- Zeichnen: nur wenn sich etwas geändert hat ----------
  let frame = 0;
  function need() { if (shown && !frame) frame = requestAnimationFrame(() => { frame = 0; draw(); }); }
  function resetView() { cam = { yaw: 0.6, pitch: 0.8, dist: box ? Math.max(box.e1 - box.e0, box.n1 - box.n0, 20) * 1.4 : 200, x: 0, y: 0, z: 0 }; need(); }
  function mul(a, b) {
    const o = new Float32Array(16);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k]; o[i * 4 + j] = s; }
    return o;
  }
  const shift = (x, y, z) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  function draw() {
    if (!shown || !gl) return;
    const dpr = devicePixelRatio || 1, w = Math.max(1, canvas.clientWidth * dpr | 0), h = Math.max(1, canvas.clientHeight * dpr | 0);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h); gl.clearColor(.08, .1, .12, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST);
    if (!box) return;
    const live = tractor && inside(tractor), moving = live && opt.follow && followTractor();
    // Die Kamera bleibt immer über dem höchsten Punkt, von unten sieht man das Gelände nie
    const over = Math.max(0, Math.min(1, (topY - cam.y + 2) / cam.dist));
    cam.pitch = Math.min(1.57, Math.max(cam.pitch, 0.12, Math.asin(over)));
    const f = 1 / Math.tan(0.4), near = Math.max(0.5, cam.dist * 0.02), far = cam.dist * 20 + 1000;
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);   // pitch: Winkel über dem Horizont, 90° = senkrecht von oben
    const persp = new Float32Array([f * h / w, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]);
    const ry = new Float32Array([cy, 0, sy, 0, 0, 1, 0, 0, -sy, 0, cy, 0, 0, 0, 0, 1]), rx = new Float32Array([1, 0, 0, 0, 0, cp, sp, 0, 0, -sp, cp, 0, 0, 0, 0, 1]);
    gl.useProgram(prog);
    gl.uniformMatrix4fv(loc.m, false, mul(persp, mul(shift(0, 0, -cam.dist), mul(rx, mul(ry, shift(-cam.x, -cam.y, -cam.z))))));
    const paint = (name, type, lift = 0, dot = 0) => {
      if (!count[name]) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf[name]);
      gl.enableVertexAttribArray(loc.p); gl.enableVertexAttribArray(loc.col);
      gl.vertexAttribPointer(loc.p, 3, gl.FLOAT, false, 24, 0); gl.vertexAttribPointer(loc.col, 3, gl.FLOAT, false, 24, 12);
      gl.uniform1f(loc.lift, lift); gl.uniform1f(loc.dot_, dot);
      gl.drawArrays(type, 0, count[name]);
    };
    // WebGL-Linien sind immer 1 Pixel breit: für dickere mehrmals leicht versetzt zeichnen
    const thick = (name, lift) => {
      for (const [a, b] of [[-1, 0], [1, 0], [0, -1], [0, 1], [0, 0]]) { gl.uniform2f(loc.off, a * 1.5 * dpr / w, b * 1.5 * dpr / h); paint(name, gl.LINES, lift); }
    };
    const lift = Math.max(0.4, cam.dist * 0.004);
    gl.uniform2f(loc.off, 0, 0);
    if (opt.grid) {
      paint('floor', gl.TRIANGLES);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1); paint('blocks', gl.TRIANGLES); gl.disable(gl.POLYGON_OFFSET_FILL);
      paint('edges', gl.LINES);
    }
    if (opt.points) {                                      // weit weg: kleiner und ohne schwarzen Rand, sonst verdecken sie das Gelände
      const size = Math.max(1.5, Math.min(7, 2250 / cam.dist)) * dpr;
      gl.uniform1f(loc.sz, size); paint('points', gl.POINTS, lift, size < 4 * dpr ? 0.6 : 1);
    }
    if (opt.bnd) thick('bnd', lift);
    if (live) {
      if (trailDirty) { const B = floats(1 << 12); if (trail.length > 1) onGround(trail, B, [1, 1, .2]); upload('trail', B.data); trailDirty = false; }
      thick('trail', lift);
      buildTractor(); paint('tractor', gl.TRIANGLES, lift * 0.6);
    }
    if (moving) need();
  }

  // ---------- Bedienen: drehen, schieben, zoomen ----------
  const fingers = new Map();
  let drag = null, pinch = null;
  function pan(dx, dy) {
    const k = cam.dist / canvas.clientHeight * 1.1, kp = k * Math.max(0.15, Math.sin(cam.pitch)), cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    cam.x -= dx * k * cy + dy * kp * sy; cam.z += dx * k * sy - dy * kp * cy;
  }
  const zoom = k => { cam.dist = Math.max(5, Math.min(1e6, cam.dist * k)); };
  canvas.onpointerdown = e => {
    try { canvas.setPointerCapture(e.pointerId); } catch (x) { }
    fingers.set(e.pointerId, [e.clientX, e.clientY]); pinch = null;
    drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.button === 1 || e.shiftKey };
  };
  canvas.onpointerup = canvas.onpointercancel = e => { fingers.delete(e.pointerId); drag = pinch = null; };
  canvas.onpointermove = e => {
    if (!fingers.has(e.pointerId)) return;
    fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (fingers.size === 2) {
      const [a, b] = [...fingers.values()], now = { d: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])), x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 };
      if (pinch) { zoom(pinch.d / now.d); pan(now.x - pinch.x, now.y - pinch.y); }
      pinch = now; need(); return;
    }
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    if (drag.pan || opt.slide) pan(dx, dy);
    else { cam.yaw -= dx * 0.006; cam.pitch = Math.max(0.12, Math.min(1.57, cam.pitch + dy * 0.006)); }
    need();
  };
  canvas.oncontextmenu = e => e.preventDefault();
  canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.0012)); need(); }, { passive: false });
  canvas.ondblclick = resetView;
  new ResizeObserver(need).observe(canvas);

  // ---------- Traktor live aus AgOpenWeb (nur zusehen) ----------
  // Nachricht Typ 2 (Tick): i64 Szene, f64 Ost, f64 Nord, f32 Richtung (rad, 0 = Nord), f32 Geschwindigkeit (m/s)
  const PORT = 5174;
  let sock = null, retry = null, timer = null, found = null, waitS = 2, liveMsg = ['elLiveOff'];
  const inside = p => box && p.e > box.e0 - 100 && p.e < box.e1 + 100 && p.n > box.n0 - 100 && p.n < box.n1 + 100;
  function liveStatus(...m) { liveMsg = m; $('elLiveSt').textContent = t(...m); }
  function onTick(data) {
    const dv = new DataView(data);
    if (dv.byteLength < 33 || dv.getUint8(0) !== 2) return;
    const e = dv.getFloat64(9, true), n = dv.getFloat64(17, true), hd = dv.getFloat32(25, true), v = dv.getFloat32(29, true);
    if (![e, n, hd].every(isFinite)) return;
    tractor = { e, n, hd };
    const last = trail[trail.length - 1];
    if (!last || Math.hypot(e - last[0], n - last[1]) > 0.5) { trail.push([e, n]); if (trail.length > 1500) trail.shift(); trailDirty = true; }
    liveStatus(box && !inside(tractor) ? 'elLiveOutside' : 'elLive', fmtNum(e, 1), fmtNum(n, 1), fmtNum(v * 3.6, 1));
    need();
  }
  // AgOpenWeb auf diesem Rechner suchen: eine Adresse nach der anderen, genommen wird sie erst, wenn AgOpenWeb antwortet
  function addresses() {
    const typed = opt.host.trim().replace(/^\w+:\/\//, '').replace(/\/.*$/, ''), here = location.protocol === 'http:' && location.hostname ? location.hostname + ':' + PORT : '';
    let last = '';
    try { last = localStorage.getItem('agopenweb') || ''; } catch (e) { }
    return [...new Set([typed && (/:\d+$/.test(typed) ? typed : typed + ':' + PORT), last, 'localhost:' + PORT, '127.0.0.1:' + PORT, here].filter(Boolean))];
  }
  function hangUp() {
    clearTimeout(retry); clearTimeout(timer); found = null; tractor = null; need();
    if (sock) { sock.onopen = sock.onmessage = sock.onerror = sock.onclose = null; sock.close(); sock = null; }
  }
  function connect() { hangUp(); liveStatus('elLiveSearch'); tryNext(addresses()); }
  function tryNext(list) {
    if (!list.length) {
      liveStatus('elLiveNone');
      retry = setTimeout(connect, waitS * 1000); waitS = Math.min(15, waitS * 2);
      return;
    }
    const host = list[0], next = () => { hangUp(); tryNext(list.slice(1)); };
    let s;
    try { s = sock = new WebSocket('ws://' + host + '/ws'); } catch (e) { next(); return; }       // Adresse, die der Browser ablehnt
    s.binaryType = 'arraybuffer';
    timer = setTimeout(next, 30000);                       // lang, weil der Browser vielleicht gerade um Erlaubnis fragt
    // AgOpenWeb gibt die Bedienung dem Ersten, der sich verbindet. Hier wird nur zugesehen, also gleich zurückgeben.
    s.onopen = () => { s.send('control.release'); clearTimeout(timer); timer = setTimeout(next, 5000); };
    s.onmessage = e => {
      if (!(e.data instanceof ArrayBuffer) || !e.data.byteLength) return;
      if (!found) {
        const type = new Uint8Array(e.data)[0];
        if (type !== 7 && type !== 2) return;              // 7: Begrüßung von AgOpenWeb, 2: Ort des Traktors
        found = host; waitS = 2; clearTimeout(timer);
        try { localStorage.setItem('agopenweb', host); } catch (x) { }
        liveStatus('elLiveWait');
      }
      onTick(e.data);
    };
    s.onclose = () => { if (found) { hangUp(); liveStatus('elLiveLost'); retry = setTimeout(connect, 2000); } else next(); };
  }
  function setLive(on) {
    opt.live = on; waitS = 2; keep();
    if (on && shown) connect(); else { hangUp(); liveStatus('elLiveOff'); }
    renderButtons();
  }
  const tractorY = () => { const y = groundAt(tractor.e, tractor.n); if (y !== null) lastY = y; return lastY; };
  // Kamera sanft nachführen; true, solange sie noch nicht angekommen ist
  function followTractor() {
    const [ce, cn] = mid(), d = [tractor.e - ce - cam.x, tractorY() - cam.y, cn - tractor.n - cam.z];
    cam.x += d[0] * 0.15; cam.y += d[1] * 0.15; cam.z += d[2] * 0.15;
    return Math.hypot(...d) > cam.dist * 0.0005;
  }
  function buildTractor() {
    const [ce, cn] = mid(), s = Math.max(1, cam.dist / 140), y0 = tractorY(), x = tractor.e - ce, z = cn - tractor.n, B = floats(300);
    const fx = Math.sin(tractor.hd), fz = -Math.cos(tractor.hd), W = 1.3 * s, front = 2.6 * s, back = -1.6 * s, H = 2.2 * s, orange = [1, .55, .1], red = [1, .1, .1];
    const P = (f, r, u) => [x + fx * f - fz * r, y0 + u, z + fz * f + fx * r];     // vor, rechts, hoch
    const c = [P(back, -W, 0), P(back, W, 0), P(front, W, 0), P(front, -W, 0), P(back, -W, H), P(back, W, H), P(front, W, H), P(front, -W, H)];
    for (const [i, j, k, l, m] of [[4, 5, 6, 7, 1], [0, 1, 5, 4, .8], [3, 2, 6, 7, .8], [1, 2, 6, 5, .7], [0, 3, 7, 4, .7]])
      for (const v of [i, j, k, i, k, l]) B.push(...c[v], orange, m);
    const tip = P(front + 3 * s, 0, H * .5), a = P(front, -W * .8, H * .5), b = P(front, W * .8, H * .5), u = P(front, 0, H * 1.1);
    for (const v of [a, b, tip, a, tip, u, b, tip, u]) B.push(...v, red, 1);
    upload('tractor', B.data);
  }

  // ---------- Bedienelemente ----------
  const TOGGLES = { elPoints: 'points', elGrid: 'grid', elBnd: 'bnd', elFollow: 'follow' };
  const SLIDERS = { elEx: 'ex', elCs: 'cs', elReach: 'reach' };
  function renderButtons() {
    for (const id in TOGGLES) { $(id).classList.toggle('on', opt[TOGGLES[id]]); $(id).querySelector('use').setAttribute('href', opt[TOGGLES[id]] ? '#i-eye' : '#i-eyeoff'); }
    $('elSlide').classList.toggle('on', opt.slide);
    $('elLiveBtn').classList.toggle('on', opt.live);
    $('elLiveTxt').textContent = t(opt.live ? 'elDisconnect' : 'elConnect');
  }
  function renderTexts() {
    const d = x => fmtNum(x, x % 1 ? 1 : 0);
    $('elExV').textContent = d(opt.ex) + ' ×'; $('elCsV').textContent = d(opt.cs) + ' m'; $('elReachV').textContent = d(opt.reach) + ' m';
    $('elField').disabled = !plane; $('elField').classList.toggle('sel', source === 'field' && !!plane); $('elDemo').classList.toggle('sel', source === 'demo');
    const info = $('elInfo'), msg = $('elMsg');
    msg.textContent = !gl && shown ? t('elNoGl') : box ? '' : t(plane ? 'elNoPoints' : 'elNoField');
    msg.style.display = msg.textContent ? '' : 'none';
    $('elLegend').style.display = box && gl ? '' : 'none';
    if (!box) { info.textContent = '–'; return; }
    $('elLow').textContent = fmtNum(box.z0, 1) + ' m'; $('elHigh').textContent = fmtNum(box.z1, 1) + ' m';
    info.textContent = '';
    const lines = [source === 'demo' ? t('elDemo') : source === 'file' ? fileName : t('elFromField'), t('elInfo', pts.length, fmtNum(box.e1 - box.e0, 0), fmtNum(box.n1 - box.n0, 0)),
      t('elHeights', fmtNum(box.z0, 1), fmtNum(box.z1, 1), fmtNum(box.z1 - box.z0, 1))];
    if (grid && grid.cs > opt.cs + 1e-9) lines.push(t('elCoarse', fmtNum(grid.cs, 1)));
    lines.forEach(s => { const div = document.createElement('div'); div.textContent = s; info.append(div); });
  }
  for (const id in TOGGLES) $(id).onclick = () => { opt[TOGGLES[id]] = !opt[TOGGLES[id]]; keep(); renderButtons(); need(); };
  let later = 0;
  for (const id in SLIDERS) {
    $(id).value = opt[SLIDERS[id]];
    $(id).oninput = e => { opt[SLIDERS[id]] = +e.target.value; keep(); renderTexts(); clearTimeout(later); later = setTimeout(() => { rebuild(); renderTexts(); }, 30); };
  }
  $('elSlide').onclick = () => { opt.slide = !opt.slide; keep(); renderButtons(); };
  $('elReset').onclick = resetView;
  $('elField').onclick = showField;
  $('elDemo').onclick = demo;
  $('elOpen').onclick = () => $('elFile').click();
  $('elFile').onchange = e => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ''; };
  $('elLiveBtn').onclick = () => setLive(!opt.live);
  $('elHost').value = opt.host;
  $('elHost').onchange = e => { opt.host = e.target.value; setLive(true); };
  // Höhendatei auf die 3D-Ansicht ziehen (sonst nimmt die Karte darunter die Datei als Import)
  $('elev').addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); });
  $('elev').addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); if (e.dataTransfer.files[0]) openFile(e.dataTransfer.files[0]); });

  function show(on) {
    if (on === shown) return;
    shown = on;
    $('elev').style.display = on ? '' : 'none';
    if (!on) { hangUp(); cancelAnimationFrame(frame); frame = 0; return; }      // verdeckt: nicht zeichnen, nicht verbunden bleiben
    if (!gl && initGl() && box) rebuild();
    refresh(); need();
    if (opt.live) connect();
  }
  function applyTexts() { renderButtons(); renderTexts(); liveStatus(...liveMsg); }
  applyTexts();
  return { show, refresh, lang: applyTexts };
})();
applyUi();                                                // war das Register „Höhen“ zuletzt offen, geht es jetzt auf
