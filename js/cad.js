// CAD export: the current floor as a DXF file that AutoCAD, LibreCAD and most CAM software open.
//
// Written as AutoCAD 2000 DXF (AC1015), at full size in the drawing's units (inches for ft/in and
// in, millimetres or centimetres for metric), with the units recorded in the file.
//
// Rather than a second copy of every symbol, the plan is drawn by the same code that draws it on
// screen, into a recording stand-in for a canvas: each stroked path becomes a polyline (arcs kept
// as true arcs), each ellipse an ELLIPSE, each piece of text a TEXT. Fills are left out, since
// CAD drawings are outlines. Dimensions are written as real CAD dimensions, so CAD software can
// read and recalculate them.
//
// Each kind of item goes on its own layer (FP-WALLS, FP-OPENINGS, FP-SHAPES ...). Text sizes
// match the PDF export at fit-to-page on letter paper.
(function (root) {
  const FP = (root.FP = root.FP || {});

  const LAYERS = [
    // name, colour (AutoCAD colour index: 7 black/white, 8 grey, 1 red, 4 cyan)
    ['FP-WALLS', 7], ['FP-DIVIDERS', 8], ['FP-OPENINGS', 7], ['FP-STAIRS', 7], ['FP-FIXTURES', 8], ['FP-SHAPES', 7],
    ['FP-ROOMS', 8], ['FP-TEXT', 7], ['FP-LENGTHS', 5], ['FP-DIMENSIONS', 1], ['FP-GUIDES', 4],
  ];
  const TAU = Math.PI * 2;
  const EPS = 1e-9;

  // Drawing units: how many file units in an inch, and the codes that name them.
  function unitsOf(mode) {
    if (mode === 'mm') return { k: 25.4, insunits: 4, measurement: 1, lunits: 2, dimlunit: 2, dimdec: 2 };
    if (mode === 'cm') return { k: 2.54, insunits: 5, measurement: 1, lunits: 2, dimlunit: 2, dimdec: 2 };
    // ft/in shows feet and inches (architectural); in shows fractional inches. Both to 1/16".
    if (mode === 'in') return { k: 1, insunits: 1, measurement: 0, lunits: 5, dimlunit: 5, dimdec: 4 };
    return { k: 1, insunits: 1, measurement: 0, lunits: 4, dimlunit: 4, dimdec: 4 };
  }

  // ---------- Recording what the drawing code draws ----------

  // 2D affine transform [a, b, c, d, e, f], as canvas uses: x' = a*x + c*y + e, y' = b*x + d*y + f.
  const mul = (m, n) => [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
  const apply = (m, x, y) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });

  // A stand-in for a 2D canvas context. Geometry is kept in plan inches (y down, as on screen).
  // out: { paths: [{ layer, color, dashed, closed, pts: [{x, y, bulge}] }], ellipses, texts }
  function recorder(out, palette) {
    let m = [1, 0, 0, 1, 0, 0];
    const stack = [];
    let subs = [];     // subpaths of the current path: { pts: [{x, y, bulge}], closed }
    let cur = null;    // the subpath being added to
    let ellipses = []; // ellipses in the current path
    let dash = [];
    const drawn = new Set(); // outlines written so far, so none is written twice
    const inks = new Set(Object.values(palette).filter((v) => typeof v === 'string').map((v) => v.toLowerCase()));

    const scaleOf = () => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
    const mirrored = () => m[0] * m[3] - m[1] * m[2] < 0;
    const start = (p) => { cur = { pts: [{ x: p.x, y: p.y, bulge: 0 }], closed: false }; subs.push(cur); };
    const lineToW = (p) => {
      if (!cur) { start(p); return; }
      const last = cur.pts[cur.pts.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) < EPS) return;
      cur.pts.push({ x: p.x, y: p.y, bulge: 0 });
    };
    // An arc in local coordinates, added as bulged segments of at most a quarter turn each.
    function arcLocal(cx, cy, r, a0, a1, ccw) {
      let sweep = a1 - a0;
      if (!ccw && sweep < 0) sweep = sweep % TAU + TAU;
      if (ccw && sweep > 0) sweep = sweep % TAU - TAU;
      if (!ccw && a1 - a0 >= TAU) sweep = TAU;
      if (ccw && a0 - a1 >= TAU) sweep = -TAU;
      const p0 = apply(m, cx + r * Math.cos(a0), cy + r * Math.sin(a0));
      const fresh = !cur || cur.pts.length === 1;
      lineToW(p0);
      // A whole circle on its own goes out as a CIRCLE (when the transform keeps it round).
      if (fresh && Math.abs(Math.abs(sweep) - TAU) < 1e-9 && Math.abs(Math.abs(m[0] * m[3] - m[1] * m[2]) - (m[0] * m[0] + m[1] * m[1])) < 1e-9 * Math.max(1, m[0] * m[0] + m[1] * m[1])) {
        cur.circle = { c: apply(m, cx, cy), r: r * scaleOf() };
      }
      if (Math.abs(sweep) < EPS || r < EPS) return;
      const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
      const step = sweep / n;
      // On screen a growing angle turns clockwise; in the file y points up, which reverses it.
      const bulge = -Math.tan(step / 4) * (mirrored() ? -1 : 1);
      for (let i = 1; i <= n; i++) {
        cur.pts[cur.pts.length - 1].bulge = bulge;
        const a = a0 + step * i;
        const p = apply(m, cx + r * Math.cos(a), cy + r * Math.sin(a));
        cur.pts.push({ x: p.x, y: p.y, bulge: 0 });
      }
    }
    const curLocal = () => {
      if (!cur) return null;
      const p = cur.pts[cur.pts.length - 1];
      // Inverse of m for the current point.
      const det = m[0] * m[3] - m[1] * m[2];
      const x = p.x - m[4], y = p.y - m[5];
      return { x: (m[3] * x - m[2] * y) / det, y: (-m[1] * x + m[0] * y) / det };
    };
    const rgbOf = (style) => {
      const v = String(style || '').trim().toLowerCase();
      let m = /^#([0-9a-f]{6})$/.exec(v);
      if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
      m = /^rgba?\(([^)]+)\)$/.exec(v);
      if (!m) return null;
      const parts = m[1].split(',').map((x) => parseFloat(x));
      return parts.length >= 4 && parts[3] < 0.5 ? null : parts.slice(0, 3);
    };
    const colorOf = (style) => {
      const s = String(style || '').toLowerCase();
      return /^#[0-9a-f]{6}$/.test(s) && !inks.has(s) ? s : null;
    };

    const ctx = {
      out,
      layer: 'FP-SHAPES',
      lineWidth: 1, strokeStyle: '#000000', fillStyle: '#000000', globalAlpha: 1, font: '10px sans-serif',
      textAlign: 'start', textBaseline: 'alphabetic', lineJoin: 'miter', lineCap: 'butt', imageSmoothingEnabled: true,
      save() { stack.push({ m: m.slice(), dash: dash.slice(), lineWidth: this.lineWidth, strokeStyle: this.strokeStyle, fillStyle: this.fillStyle, font: this.font, textAlign: this.textAlign, textBaseline: this.textBaseline, globalAlpha: this.globalAlpha }); },
      restore() {
        const s = stack.pop();
        if (!s) return;
        m = s.m; dash = s.dash;
        Object.assign(this, { lineWidth: s.lineWidth, strokeStyle: s.strokeStyle, fillStyle: s.fillStyle, font: s.font, textAlign: s.textAlign, textBaseline: s.textBaseline, globalAlpha: s.globalAlpha });
      },
      setTransform(a, b, c, d, e, f) { m = typeof a === 'object' ? [a.a, a.b, a.c, a.d, a.e, a.f] : [a, b, c, d, e, f]; },
      resetTransform() { m = [1, 0, 0, 1, 0, 0]; },
      transform(a, b, c, d, e, f) { m = mul(m, [a, b, c, d, e, f]); },
      translate(x, y) { m = mul(m, [1, 0, 0, 1, x, y]); },
      rotate(t) { m = mul(m, [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0]); },
      scale(x, y) { m = mul(m, [x, 0, 0, y, 0, 0]); },
      setLineDash(d) { dash = (d || []).slice(); },
      getLineDash() { return dash.slice(); },
      beginPath() { subs = []; cur = null; ellipses = []; },
      moveTo(x, y) { start(apply(m, x, y)); },
      lineTo(x, y) { lineToW(apply(m, x, y)); },
      closePath() {
        if (!cur) return;
        const a = cur.pts[0], b = cur.pts[cur.pts.length - 1];
        if (cur.pts.length > 1 && Math.hypot(a.x - b.x, a.y - b.y) < 1e-7) cur.pts.pop();
        cur.closed = true;
        start({ x: a.x, y: a.y });
      },
      rect(x, y, w, h) { this.moveTo(x, y); this.lineTo(x + w, y); this.lineTo(x + w, y + h); this.lineTo(x, y + h); this.closePath(); },
      roundRect(x, y, w, h, radii) {
        let r = Array.isArray(radii) ? radii[0] : radii;
        r = Math.max(0, Math.min(Number(r) || 0, Math.abs(w) / 2, Math.abs(h) / 2));
        if (r <= 0) { this.rect(x, y, w, h); return; }
        this.moveTo(x + r, y);
        this.lineTo(x + w - r, y); this.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
        this.lineTo(x + w, y + h - r); this.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
        this.lineTo(x + r, y + h); this.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
        this.lineTo(x, y + r); this.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
        this.closePath();
      },
      arc(cx, cy, r, a0, a1, ccw) { arcLocal(cx, cy, r, a0, a1, !!ccw); },
      arcTo(x1, y1, x2, y2, r) {
        const p0 = curLocal();
        if (!p0) { this.moveTo(x1, y1); return; }
        const v1 = { x: p0.x - x1, y: p0.y - y1 }, v2 = { x: x2 - x1, y: y2 - y1 };
        const l1 = Math.hypot(v1.x, v1.y), l2 = Math.hypot(v2.x, v2.y);
        const cross = v1.x * v2.y - v1.y * v2.x;
        if (r <= EPS || l1 < EPS || l2 < EPS || Math.abs(cross) < EPS) { this.lineTo(x1, y1); return; }
        const u1 = { x: v1.x / l1, y: v1.y / l1 }, u2 = { x: v2.x / l2, y: v2.y / l2 };
        const ang = Math.acos(Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y)));
        const t = r / Math.tan(ang / 2);
        const tp1 = { x: x1 + u1.x * t, y: y1 + u1.y * t }, tp2 = { x: x1 + u2.x * t, y: y1 + u2.y * t };
        const bis = { x: u1.x + u2.x, y: u1.y + u2.y }, bl = Math.hypot(bis.x, bis.y);
        const dc = r / Math.sin(ang / 2);
        const c = { x: x1 + (bis.x / bl) * dc, y: y1 + (bis.y / bl) * dc };
        const a0 = Math.atan2(tp1.y - c.y, tp1.x - c.x), a1 = Math.atan2(tp2.y - c.y, tp2.x - c.x);
        this.lineTo(tp1.x, tp1.y);
        arcLocal(c.x, c.y, r, a0, a1, cross > 0);
      },
      ellipse(cx, cy, rx, ry, rot, a0, a1, ccw) {
        if (Math.abs(rx - ry) < 1e-9) {
          this.save(); this.translate(cx, cy); this.rotate(rot || 0); arcLocal(0, 0, rx, a0, a1, !!ccw); this.restore();
          return;
        }
        // Ellipses go out as ELLIPSE entities; the point it starts at doesn't join anything.
        const c = apply(m, cx, cy);
        const major = rx >= ry;
        const ang = (rot || 0) + (major ? 0 : Math.PI / 2);
        const ax = apply(m, cx + Math.cos(ang) * Math.max(rx, ry), cy + Math.sin(ang) * Math.max(rx, ry));
        let s0 = a0 - (major ? 0 : Math.PI / 2), s1 = a1 - (major ? 0 : Math.PI / 2);
        if (!ccw && a1 - a0 >= TAU - 1e-9) { s0 = 0; s1 = TAU; }
        ellipses.push({ c, axis: { x: ax.x - c.x, y: ax.y - c.y }, ratio: Math.min(rx, ry) / Math.max(rx, ry), s0, s1, ccw: !!ccw });
        cur = null;
      },
      stroke() { this.emit(this.strokeStyle, dash); },
      // Dark fills, such as a stair's arrowhead, are kept as outlines; pale ones (the white box
      // behind a door, a fixture's background) only hide what is under them, so they are left out.
      fill() {
        const rgb = rgbOf(this.fillStyle);
        if (!rgb || this.globalAlpha < 0.5 || (rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11) > 140) return;
        this.emit(this.fillStyle, [], true);
      },
      // filled: a filled area's outline is closed, as the fill is.
      emit(style, pattern, filled) {
        const color = colorOf(style);
        const dash = pattern;
        const dashed = dash.length ? (dash.some((v) => v < 1e-6) || dash[0] < dash[1] * 0.3 ? 'DOT' : 'DASHED') : null;
        const once = (kind, sig) => { const k = `${this.layer}|${kind}|${sig}`; if (drawn.has(k)) return false; drawn.add(k); return true; };
        const r4 = (v) => Math.round(v * 1e4);
        for (const s of subs) {
          if (s.pts.length < 2) continue;
          if (s.circle && s.pts.length === 5) {
            if (once('c', [s.circle.c.x, s.circle.c.y, s.circle.r].map(r4).join())) out.circles.push({ layer: this.layer, color, dashed, ...s.circle });
            continue;
          }
          const pts = s.pts.map((p) => ({ ...p }));
          let closed = s.closed || (!!filled && pts.length > 2);
          // A path that ends where it began is closed, whether or not closePath was called.
          const a = pts[0], b = pts[pts.length - 1];
          if (!closed && pts.length > 2 && Math.hypot(a.x - b.x, a.y - b.y) < 1e-7) { pts.pop(); closed = true; }
          // An outline already written (a shape both filled and stroked) is written once.
          const sig = `${closed ? 'closed' : 'open'}:${pts.map((p) => `${r4(p.x)},${r4(p.y)}`).sort().join(';')}`;
          if (once('p', sig)) out.paths.push({ layer: this.layer, color, dashed, closed, pts });
        }
        for (const e of ellipses) {
          if (once('e', [e.c.x, e.c.y, e.axis.x, e.axis.y, e.ratio, e.s0, e.s1].map(r4).join())) out.ellipses.push({ layer: this.layer, color, dashed, ...e });
        }
      },
      strokeRect(x, y, w, h) { this.beginPath(); this.rect(x, y, w, h); this.stroke(); },
      fillRect() {}, clearRect() {}, clip() {}, drawImage() {},
      fillText(text, x, y) {
        const p = apply(m, x, y);
        const px = Number((/([\d.]+)px/.exec(this.font) || [])[1]) || 10;
        const angle = Math.atan2(m[1], m[0]);
        out.texts.push({ layer: this.layer, color: colorOf(this.fillStyle), text: String(text), x: p.x, y: p.y, size: px * scaleOf(), angle, align: this.textAlign, baseline: this.textBaseline });
      },
      strokeText() {},
      measureText(text) {
        const px = Number((/([\d.]+)px/.exec(this.font) || [])[1]) || 10;
        return { width: String(text).length * px * 0.56 };
      },
      createLinearGradient() { return { addColorStop() {} }; },
      createPattern() { return null; },
    };
    return ctx;
  }

  // ---------- Walls ----------

  // On screen, walls are each outlined and then filled, so the fills hide the seams where walls
  // meet and doors and windows are painted over them. A CAD file has no fills, so the outline is
  // worked out here instead: every wall's edges, cut where they cross, keeping only the pieces
  // with wall on one side and none on the other, and leaving gaps where openings are.
  function inside(poly, p) {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
    }
    return hit;
  }
  // Where segment pq crosses segment ab, as a fraction along pq, or null.
  function cross(p, q, a, b) {
    const r = { x: q.x - p.x, y: q.y - p.y }, s = { x: b.x - a.x, y: b.y - a.y };
    const den = r.x * s.y - r.y * s.x;
    if (Math.abs(den) < 1e-12) return null;
    const t = ((a.x - p.x) * s.y - (a.y - p.y) * s.x) / den;
    const u = ((a.x - p.x) * r.y - (a.y - p.y) * r.x) / den;
    return t > 1e-9 && t < 1 - 1e-9 && u > -1e-9 && u < 1 + 1e-9 ? t : null;
  }
  // Where point a lies along pq, as a fraction, if it lies on it.
  function along(p, q, a) {
    const dx = q.x - p.x, dy = q.y - p.y, len2 = dx * dx + dy * dy;
    if (len2 < 1e-18) return null;
    const t = ((a.x - p.x) * dx + (a.y - p.y) * dy) / len2;
    const off = Math.abs((a.x - p.x) * dy - (a.y - p.y) * dx) / Math.sqrt(len2);
    return t > 1e-9 && t < 1 - 1e-9 && off < 1e-6 ? t : null;
  }

  function wallOutline(floor, geo) {
    const polys = [];
    for (const w of floor.walls) { const j = geo.joins.get(w.id); if (j && j.poly && j.poly.length >= 3) polys.push(j.poly); }
    // Each opening clears its stretch of wall, as the white box behind it does on screen.
    const cuts = [];
    for (const op of floor.openings) {
      const wall = geo.idx.walls.get(op.wallId);
      if (!wall) continue;
      const f = FP.geom.wallFrame(wall, geo.idx);
      const at = (d, perp) => ({ x: f.a.x + f.u.x * d + f.ns.x * perp, y: f.a.y + f.u.y * d + f.ns.y * perp });
      const s = op.d - op.width / 2, e = op.d + op.width / 2, pad = 0.1;
      cuts.push([at(s, -pad), at(e, -pad), at(e, f.t + pad), at(s, f.t + pad)]);
    }
    const edgesOf = (poly) => poly.map((p, i) => [p, poly[(i + 1) % poly.length]]);
    const all = [...polys.flatMap(edgesOf), ...cuts.flatMap(edgesOf)];
    const wallAt = (p) => polys.some((poly) => inside(poly, p));
    const cutAt = (p) => cuts.some((poly) => inside(poly, p));
    const pieces = [];
    for (const poly of polys) {
      for (const [p, q] of edgesOf(poly)) {
        const len = Math.hypot(q.x - p.x, q.y - p.y);
        if (len < 1e-9) continue;
        const ts = [0, 1];
        for (const [a, b] of all) {
          const t = cross(p, q, a, b);
          if (t != null) ts.push(t);
          for (const c of [a, b]) { const u = along(p, q, c); if (u != null) ts.push(u); }
        }
        ts.sort((x, y) => x - y);
        const n = { x: -(q.y - p.y) / len, y: (q.x - p.x) / len };
        const eps = 1e-4;
        for (let i = 1; i < ts.length; i++) {
          if (ts[i] - ts[i - 1] < 1e-9) continue;
          const a = { x: p.x + (q.x - p.x) * ts[i - 1], y: p.y + (q.y - p.y) * ts[i - 1] };
          const b = { x: p.x + (q.x - p.x) * ts[i], y: p.y + (q.y - p.y) * ts[i] };
          const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          if (cutAt(m)) continue;
          const left = wallAt({ x: m.x + n.x * eps, y: m.y + n.y * eps });
          const right = wallAt({ x: m.x - n.x * eps, y: m.y - n.y * eps });
          if (left === right) continue; // wall on both sides: a seam, not an edge
          // Each piece is found from both walls that share it; keep one.
          const key = [a, b].map((v) => `${Math.round(v.x * 1e4)},${Math.round(v.y * 1e4)}`).sort().join('|');
          pieces.push({ a, b, key });
        }
      }
    }
    // Drop repeats, then join pieces end to end into polylines.
    const seen = new Set();
    const segs = pieces.filter((s) => (seen.has(s.key) ? false : (seen.add(s.key), true)));
    const keyOf = (v) => `${Math.round(v.x * 1e4)},${Math.round(v.y * 1e4)}`;
    const ends = new Map();
    segs.forEach((s, i) => { for (const v of [s.a, s.b]) { const k = keyOf(v); if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); } });
    const used = new Array(segs.length).fill(false);
    const chains = [];
    const walk = (start) => {
      used[start] = true;
      const pts = [segs[start].a, segs[start].b];
      for (let dir = 0; dir < 2; dir++) {
        for (;;) {
          const tip = pts[pts.length - 1];
          const next = (ends.get(keyOf(tip)) || []).find((i) => !used[i]);
          if (next == null) break;
          used[next] = true;
          const s = segs[next];
          pts.push(keyOf(s.a) === keyOf(tip) ? s.b : s.a);
        }
        pts.reverse();
      }
      const closed = pts.length > 3 && keyOf(pts[0]) === keyOf(pts[pts.length - 1]);
      if (closed) pts.pop();
      chains.push({ pts, closed });
    };
    // Start at loose ends first so open runs come out whole.
    segs.forEach((s, i) => { if (!used[i] && [s.a, s.b].some((v) => ends.get(keyOf(v)).length === 1)) walk(i); });
    segs.forEach((s, i) => { if (!used[i]) walk(i); });
    // Straight runs split by a crossing are merged back into one segment.
    for (const ch of chains) {
      const out = [];
      const n = ch.pts.length;
      for (let i = 0; i < n; i++) {
        const prev = ch.pts[(i - 1 + n) % n], cur = ch.pts[i], next = ch.pts[(i + 1) % n];
        const ends = !ch.closed && (i === 0 || i === n - 1);
        const turn = (cur.x - prev.x) * (next.y - cur.y) - (cur.y - prev.y) * (next.x - cur.x);
        const scale = Math.hypot(cur.x - prev.x, cur.y - prev.y) * Math.hypot(next.x - cur.x, next.y - cur.y);
        if (ends || Math.abs(turn) > 1e-9 * Math.max(scale, 1e-12)) out.push(cur);
      }
      ch.pts = out;
    }
    return chains.filter((ch) => ch.pts.length >= 2);
  }

  // ---------- Collecting the floor ----------

  // o: the Export dialog's choices: { fixtures, dims, labels, guides, rooms, lengths }.
  function collect(floor, o) {
    const app = FP.app, Rn = FP.render, M = FP.model;
    const out = { paths: [], circles: [], ellipses: [], texts: [] };
    const palette = Rn.PALETTES.light;
    const ctx = recorder(out, palette);
    // Text and line sizes come out as on a letter page fitted to the plan.
    const paperPerInch = FP.exporter.resolveScale({ scale: 'fit', paper: 'letter', orientation: 'auto', guides: !!o.guides }, [floor]);
    const R = Rn.makeR(ctx, 1, 0, 0, 1 / (96 * paperPerInch), palette);
    const geo = app.geo(floor);
    const s = app.settings();
    const on = (layer, fn) => { ctx.layer = layer; fn(); };

    for (const ch of wallOutline(floor, geo)) {
      out.paths.push({ layer: 'FP-WALLS', color: null, dashed: null, closed: ch.closed, pts: ch.pts.map((p) => ({ x: p.x, y: p.y, bulge: 0 })) });
    }
    on('FP-OPENINGS', () => {
      for (const op of floor.openings) {
        const wall = geo.idx.walls.get(op.wallId);
        if (wall) { R.world(); Rn.drawOpening(R, FP.geom.wallFrame(wall, geo.idx), op); }
      }
    });
    // This floor's stairs, and those from the floors above and below that arrive here.
    const real = floor.real || floor;
    on('FP-STAIRS', () => { for (const { st, mode } of M.stairsSeen(app.doc, real)) FP.stairs.draw(R, st, { mode }); });
    on('FP-DIVIDERS', () => Rn.drawDividers(R, floor));
    if (o.fixtures !== false) {
      on('FP-FIXTURES', () => { for (const fx of floor.fixtures) Rn.drawFixture(R, fx); });
      on('FP-SHAPES', () => { for (const sh of floor.shapes || []) FP.shapes.draw(R, sh); });
    }
    if (o.rooms) on('FP-ROOMS', () => Rn.drawRoomLabels(R, floor, geo, null, s.units));
    if (o.labels !== false) on('FP-TEXT', () => { for (const l of floor.labels) Rn.drawLabel(R, l); });
    if (o.lengths) on('FP-LENGTHS', () => Rn.drawWallLengths(R, floor, geo, { units: s.units, bothFaces: s.bothFaces }));
    if (o.guides) on('FP-GUIDES', () => Rn.drawGuides(R, floor, { units: s.units }));

    const dims = [];
    if (o.dims !== false) {
      for (const dim of floor.dims) {
        const g = Rn.dimGeometry(floor, dim, geo.idx);
        if (g.len > EPS) dims.push(g);
      }
    }
    return { out, dims, textUnit: R.unit };
  }

  // ---------- Writing the file ----------

  // Text in an AC1015 file is ANSI; anything else is written as \U+XXXX.
  const encodeText = (s) => String(s).replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7e]/gu, (ch) => {
    const cp = ch.codePointAt(0);
    return cp > 0xffff ? '?' : `\\U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
  });
  const num = (v) => {
    if (!Number.isFinite(v)) return '0.0';
    const r = Math.round(v * 1e9) / 1e9;
    const s = String(r === 0 ? 0 : r);
    return /[.e]/.test(s) ? s : `${s}.0`;
  };
  // AutoCAD 2000 files have no true colour, so a colour of its own becomes the nearest of
  // AutoCAD's 256 indexed colours. Near-black and near-white become 7, which CAD software shows
  // black on a white background and white on a dark one.
  const ACI = (() => {
    const hsv = (h, s, v) => {
      const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
      return [f(5), f(3), f(1)].map((c) => Math.round(c * 255));
    };
    const t = [null, [255, 0, 0], [255, 255, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [255, 0, 255], null, [128, 128, 128], [192, 192, 192]];
    for (let i = 10; i < 250; i++) {
      const v = (i - 10) % 10;
      t[i] = hsv(Math.floor((i - 10) / 10) * 15, v % 2 ? 0.5 : 1, [255, 165, 127, 76, 38][v >> 1] / 255);
    }
    [[51, 51, 51], [80, 80, 80], [105, 105, 105], [130, 130, 130], [190, 190, 190]].forEach((c, j) => { t[250 + j] = c; });
    return t;
  })();
  function aciOf(hex) {
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const light = Math.max(...rgb), dark = Math.min(...rgb);
    if (light < 40 || dark > 235) return 7;
    let best = 7, bestD = Infinity;
    ACI.forEach((c, i) => {
      if (!c) return;
      const d = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  // A dimension's text as CAD software writes it from the FP dimension style, so the stored
  // text matches what a program that recalculates it shows: metric to 2 decimal places without
  // trailing zeros and without a unit, imperial to the nearest 1/16" (feet-inches for ft/in).
  function dimLabel(inches, mode, U) {
    if (FP.units.isMetric(mode)) return String(Number((inches * U.k).toFixed(U.dimdec)));
    if (mode === 'in') return FP.units.format(inches, 'in');
    return FP.units.format(inches, mode).replace("' ", "'-");
  }

  function buildDxf(floor, o) {
    o = o || {};
    const U = unitsOf(FP.app.settings().units);
    const k = U.k;
    const X = (p) => p.x * k, Y = (p) => -p.y * k; // the file's y points up
    const { out, dims, textUnit } = collect(floor, o);

    let handle = 0x100;
    const next = () => (handle++).toString(16).toUpperCase();
    const lines = [];
    const g = (code, value) => { lines.push(String(code).padStart(3, ' '), String(value)); };

    // Extents, for opening the file framed on the drawing.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const grow = (x, y) => { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); };
    for (const p of out.paths) for (const q of p.pts) grow(X(q), Y(q));
    for (const c of out.circles) { const r = c.r * k; grow(X(c.c) - r, Y(c.c) - r); grow(X(c.c) + r, Y(c.c) + r); }
    for (const e of out.ellipses) { const r = Math.hypot(e.axis.x, e.axis.y) * k; grow(X(e.c) - r, Y(e.c) - r); grow(X(e.c) + r, Y(e.c) + r); }
    for (const t of out.texts) grow(X(t), Y(t));
    for (const d of dims) for (const q of [d.a, d.b, d.p, d.q]) grow(X(q), Y(q));
    if (!Number.isFinite(minX)) { minX = minY = 0; maxX = maxY = 1; }

    // Sizes that read like the PDF: text and ticks in paper inches, turned into drawing units.
    const paper = (inches) => inches * 96 * textUnit * k; // paper inches -> drawing units
    const dimText = paper(0.09), tick = paper(0.035), extGap = paper(0.02), extOver = paper(0.05);
    const dashLen = paper(0.07), gapLen = paper(0.04), dotGap = paper(0.04);

    // ---- Entities, gathered first so dimension blocks can be listed in the tables.
    const ents = [];   // [layer, writer(ownerHandle)]
    const blocks = []; // { name, recordHandle, entities: [writer] }
    const MS_RECORD = '17';

    // color: '#rrggbb' for a colour of its own, 'block' to follow the dimension it belongs to.
    const common = (type, layer, owner, color, ltype) => {
      g(0, type); g(5, next()); g(330, owner); g(100, 'AcDbEntity'); g(8, layer);
      if (ltype) g(6, ltype);
      if (color === 'block') g(62, 0);
      else if (color) g(62, aciOf(color));
    };
    const ltypeOf = (d) => (d === 'DOT' ? 'DOT' : d === 'DASHED' ? 'DASHED' : null);

    for (const p of out.paths) {
      ents.push((owner) => {
        common('LWPOLYLINE', p.layer, owner, p.color, ltypeOf(p.dashed));
        g(100, 'AcDbPolyline'); g(90, p.pts.length); g(70, p.closed ? 1 : 0); g(43, 0);
        // With the y axis flipped, each segment's bulge keeps the sign worked out when recorded.
        p.pts.forEach((q, i) => {
          g(10, num(X(q))); g(20, num(Y(q)));
          const last = i === p.pts.length - 1;
          if (q.bulge && (!last || p.closed)) g(42, num(q.bulge));
        });
      });
    }
    for (const c of out.circles) {
      ents.push((owner) => {
        common('CIRCLE', c.layer, owner, c.color, ltypeOf(c.dashed));
        g(100, 'AcDbCircle'); g(10, num(X(c.c))); g(20, num(Y(c.c))); g(30, '0.0'); g(40, num(c.r * k));
      });
    }
    for (const e of out.ellipses) {
      ents.push((owner) => {
        common('ELLIPSE', e.layer, owner, e.color, ltypeOf(e.dashed));
        g(100, 'AcDbEllipse');
        g(10, num(X(e.c))); g(20, num(Y(e.c))); g(30, '0.0');
        g(11, num(e.axis.x * k)); g(21, num(-e.axis.y * k)); g(31, '0.0');
        g(210, '0.0'); g(220, '0.0'); g(230, '1.0');
        g(40, num(e.ratio));
        // Parameters run counterclockwise in the file, where on screen they ran clockwise.
        let p0 = -e.s1, p1 = -e.s0;
        if (e.ccw) { p0 = -e.s0; p1 = -e.s1; }
        if (Math.abs(e.s1 - e.s0) >= TAU - 1e-9) { p0 = 0; p1 = TAU; }
        g(41, num(p0)); g(42, num(p1));
      });
    }
    const textEntity = (owner, t) => {
      // Canvas sizes text by its em; CAD by its capital height, about 0.7 of that.
      const h = t.size * 0.7 * k;
      common('TEXT', t.layer, owner, t.color);
      g(100, 'AcDbText');
      g(10, num(X(t))); g(20, num(Y(t))); g(30, '0.0');
      g(40, num(h)); g(1, encodeText(t.text));
      const deg = (-t.angle * 180) / Math.PI;
      if (Math.abs(deg) > 1e-9) g(50, num(deg));
      g(7, 'Standard');
      const hz = t.align === 'center' ? 1 : t.align === 'right' || t.align === 'end' ? 2 : 0;
      const vt = t.baseline === 'middle' ? 2 : t.baseline === 'top' || t.baseline === 'hanging' ? 3 : t.baseline === 'bottom' ? 1 : 0;
      if (hz || vt) { g(72, hz); g(11, num(X(t))); g(21, num(Y(t))); g(31, '0.0'); }
      g(100, 'AcDbText');
      if (vt) g(73, vt);
    };
    for (const t of out.texts) ents.push((owner) => textEntity(owner, t));

    // Dimensions: the DIMENSION entity, and the block holding how it looks.
    dims.forEach((d, i) => {
      const name = `*D${i + 1}`;
      const block = { name, recordHandle: next(), entities: [] };
      blocks.push(block);
      const n = d.n, u = d.u;
      const side = Math.sign((d.p.x - d.a.x) * n.x + (d.p.y - d.a.y) * n.y) || 1;
      const ext = (from, to) => {
        const dir = { x: (to.x - from.x), y: (to.y - from.y) };
        const len = Math.hypot(dir.x, dir.y);
        const un = len > EPS ? { x: dir.x / len, y: dir.y / len } : { x: n.x * side, y: n.y * side };
        return [{ x: from.x + (un.x * extGap) / k, y: from.y + (un.y * extGap) / k }, { x: to.x + (un.x * extOver) / k, y: to.y + (un.y * extOver) / k }];
      };
      const segs = [ext(d.a, d.p), ext(d.b, d.q), [d.p, d.q]];
      const tk = (tick / k) / Math.SQRT2;
      for (const c of [d.p, d.q]) segs.push([{ x: c.x - (u.x + n.x) * tk, y: c.y - (u.y + n.y) * tk }, { x: c.x + (u.x + n.x) * tk, y: c.y + (u.y + n.y) * tk }]);
      for (const [a, b] of segs) {
        block.entities.push((owner) => {
          common('LINE', '0', owner, 'block');
          g(100, 'AcDbLine'); g(10, num(X(a))); g(20, num(Y(a))); g(30, '0.0'); g(11, num(X(b))); g(21, num(Y(b))); g(31, '0.0');
        });
      }
      let ang = Math.atan2(u.y, u.x);
      if (ang > Math.PI / 2 + 1e-9) ang -= Math.PI;
      if (ang < -Math.PI / 2 - 1e-9) ang += Math.PI;
      const mid = { x: (d.p.x + d.q.x) / 2, y: (d.p.y + d.q.y) / 2 };
      // Text above the line, on the side away from what is measured.
      const up = { x: Math.sin(ang), y: -Math.cos(ang) };
      const tpos = { x: mid.x + (up.x * dimText * 0.9) / k, y: mid.y + (up.y * dimText * 0.9) / k };
      const label = dimLabel(d.len, FP.app.settings().units, U);
      block.entities.push((owner) => textEntity(owner, { layer: '0', color: 'block', text: label, x: tpos.x, y: tpos.y, size: dimText / 0.7 / k, angle: ang, align: 'center', baseline: 'middle' }));
      ents.push((owner) => {
        common('DIMENSION', 'FP-DIMENSIONS', owner);
        g(100, 'AcDbDimension'); g(2, name);
        g(10, num(X(d.q))); g(20, num(Y(d.q))); g(30, '0.0');
        g(11, num(X(tpos))); g(21, num(Y(tpos))); g(31, '0.0');
        g(70, 33); g(71, 5); g(42, num(d.len * k)); g(3, 'FP');
        g(100, 'AcDbAlignedDimension');
        g(13, num(X(d.a))); g(23, num(Y(d.a))); g(33, '0.0');
        g(14, num(X(d.b))); g(24, num(Y(d.b))); g(34, '0.0');
      });
    });

    // ---- HEADER
    g(0, 'SECTION'); g(2, 'HEADER');
    const hv = (name, code, value) => { g(9, name); g(code, value); };
    hv('$ACADVER', 1, 'AC1015');
    hv('$DWGCODEPAGE', 3, 'ANSI_1252');
    g(9, '$INSBASE'); g(10, '0.0'); g(20, '0.0'); g(30, '0.0');
    g(9, '$EXTMIN'); g(10, num(minX)); g(20, num(minY)); g(30, '0.0');
    g(9, '$EXTMAX'); g(10, num(maxX)); g(20, num(maxY)); g(30, '0.0');
    hv('$LTSCALE', 40, '1.0');
    hv('$PSLTSCALE', 70, 0);
    hv('$TEXTSTYLE', 7, 'Standard');
    hv('$CLAYER', 8, '0');
    hv('$CELTYPE', 6, 'ByLayer');
    hv('$DIMSTYLE', 2, 'FP');
    // The same settings as the FP dimension style, for programs that read them from here.
    hv('$DIMSCALE', 40, '1.0');
    hv('$DIMLFAC', 40, '1.0'); // measured lengths shown as they are (LibreCAD assumes otherwise)
    hv('$DIMASZ', 40, num(tick));
    hv('$DIMEXO', 40, num(extGap));
    hv('$DIMEXE', 40, num(extOver));
    hv('$DIMTSZ', 40, num(tick));
    hv('$DIMTXT', 40, num(dimText));
    hv('$DIMGAP', 40, num(dimText * 0.4));
    hv('$DIMTIH', 70, 0);
    hv('$DIMTOH', 70, 0);
    hv('$DIMTAD', 70, 1);
    hv('$DIMZIN', 70, 8);
    hv('$DIMDEC', 70, U.dimdec);
    hv('$DIMLUNIT', 70, U.dimlunit);
    hv('$LUNITS', 70, U.lunits);
    hv('$LUPREC', 70, U.dimdec);
    hv('$INSUNITS', 70, U.insunits);
    hv('$MEASUREMENT', 70, U.measurement);
    const seedAt = lines.length;
    hv('$HANDSEED', 5, 'FFFFF'); // replaced once every handle is known
    g(0, 'ENDSEC');
    g(0, 'SECTION'); g(2, 'CLASSES'); g(0, 'ENDSEC');

    // ---- TABLES
    g(0, 'SECTION'); g(2, 'TABLES');
    const table = (name, h, count, extra) => { g(0, 'TABLE'); g(2, name); g(5, h); g(330, 0); g(100, 'AcDbSymbolTable'); g(70, count); if (extra) g(100, extra); };
    const record = (type, owner, sub) => { g(0, type); g(5, next()); g(330, owner); g(100, 'AcDbSymbolTableRecord'); g(100, sub); };

    table('VPORT', '8', 1);
    record('VPORT', '8', 'AcDbViewportTableRecord');
    g(2, '*Active'); g(70, 0);
    g(10, '0.0'); g(20, '0.0'); g(11, '1.0'); g(21, '1.0');
    g(12, num((minX + maxX) / 2)); g(22, num((minY + maxY) / 2));
    g(13, '0.0'); g(23, '0.0'); g(14, '1.0'); g(24, '1.0'); g(15, '1.0'); g(25, '1.0');
    g(16, '0.0'); g(26, '0.0'); g(36, '1.0'); g(17, '0.0'); g(27, '0.0'); g(37, '0.0');
    g(40, num(Math.max(maxY - minY, (maxX - minX) / 1.5) * 1.1 || 1)); g(41, '1.5'); g(42, '50.0');
    g(43, '0.0'); g(44, '0.0'); g(50, '0.0'); g(51, '0.0');
    g(71, 0); g(72, 1000); g(73, 1); g(74, 3); g(75, 0); g(76, 0); g(77, 0); g(78, 0);
    g(0, 'ENDTAB');

    table('LTYPE', '2', 5);
    const ltype = (name, desc, pattern) => {
      record('LTYPE', '2', 'AcDbLinetypeTableRecord');
      g(2, name); g(70, 0); g(3, desc); g(72, 65); g(73, pattern.length);
      g(40, num(pattern.reduce((s, v) => s + Math.abs(v), 0)));
      for (const v of pattern) { g(49, num(v)); g(74, 0); }
    };
    ltype('ByBlock', '', []);
    ltype('ByLayer', '', []);
    ltype('Continuous', 'Solid line', []);
    ltype('DASHED', 'Dashed __ __ __', [dashLen, -gapLen]);
    ltype('DOT', 'Dotted . . . .', [0, -dotGap]);
    g(0, 'ENDTAB');

    table('LAYER', '1', LAYERS.length + 2);
    const layer = (name, color, plot) => {
      record('LAYER', '1', 'AcDbLayerTableRecord');
      g(2, name); g(70, 0); g(62, color); g(6, 'Continuous');
      if (plot === false) g(290, 0);
      g(370, -3); g(390, '13');
    };
    layer('0', 7);
    layer('Defpoints', 7, false);
    for (const [name, color] of LAYERS) layer(name, color);
    g(0, 'ENDTAB');

    table('STYLE', '5', 1);
    record('STYLE', '5', 'AcDbTextStyleTableRecord');
    g(2, 'Standard'); g(70, 0); g(40, '0.0'); g(41, '1.0'); g(50, '0.0'); g(71, 0); g(42, num(dimText)); g(3, 'txt'); g(4, '');
    g(0, 'ENDTAB');

    table('VIEW', '7', 0); g(0, 'ENDTAB');
    table('UCS', '6', 0); g(0, 'ENDTAB');

    table('APPID', '3', 1);
    record('APPID', '3', 'AcDbRegAppTableRecord'); g(2, 'ACAD'); g(70, 0);
    g(0, 'ENDTAB');

    table('DIMSTYLE', '4', 1, 'AcDbDimStyleTable');
    g(0, 'DIMSTYLE'); g(105, next()); g(330, '4'); g(100, 'AcDbSymbolTableRecord'); g(100, 'AcDbDimStyleTableRecord');
    g(2, 'FP'); g(70, 0);
    g(40, '1.0');              // DIMSCALE
    g(144, '1.0');             // DIMLFAC
    g(41, num(tick));          // DIMASZ
    g(42, num(extGap));        // DIMEXO
    g(44, num(extOver));       // DIMEXE
    g(140, num(dimText));      // DIMTXT
    g(142, num(tick));         // DIMTSZ: ticks, not arrows
    g(147, num(dimText * 0.4)); // DIMGAP
    g(73, 0); g(74, 0);        // DIMTIH, DIMTOH: text aligned with the line
    g(77, 1);                  // DIMTAD: text above the line
    g(78, 8);                  // DIMZIN: no trailing zeros
    g(271, U.dimdec);          // DIMDEC
    g(277, U.dimlunit);        // DIMLUNIT
    g(0, 'ENDTAB');

    table('BLOCK_RECORD', '9', 2 + blocks.length);
    const blockRecord = (h, name, layoutHandle) => {
      g(0, 'BLOCK_RECORD'); g(5, h); g(330, '9'); g(100, 'AcDbSymbolTableRecord'); g(100, 'AcDbBlockTableRecord'); g(2, name);
      g(340, layoutHandle || '0');
    };
    blockRecord(MS_RECORD, '*Model_Space', '1A');
    blockRecord('1B', '*Paper_Space', '1E');
    for (const b of blocks) blockRecord(b.recordHandle, b.name);
    g(0, 'ENDTAB');
    g(0, 'ENDSEC');

    // ---- BLOCKS
    g(0, 'SECTION'); g(2, 'BLOCKS');
    const block = (recordHandle, name, flags, writers) => {
      g(0, 'BLOCK'); g(5, next()); g(330, recordHandle); g(100, 'AcDbEntity'); g(8, '0'); g(100, 'AcDbBlockBegin');
      g(2, name); g(70, flags); g(10, '0.0'); g(20, '0.0'); g(30, '0.0'); g(3, name); g(1, '');
      for (const w of writers) w(recordHandle);
      g(0, 'ENDBLK'); g(5, next()); g(330, recordHandle); g(100, 'AcDbEntity'); g(8, '0'); g(100, 'AcDbBlockEnd');
    };
    block(MS_RECORD, '*Model_Space', 0, []);
    block('1B', '*Paper_Space', 0, []);
    for (const b of blocks) block(b.recordHandle, b.name, 1, b.entities);
    g(0, 'ENDSEC');

    // ---- ENTITIES
    g(0, 'SECTION'); g(2, 'ENTITIES');
    for (const w of ents) w(MS_RECORD);
    g(0, 'ENDSEC');

    // ---- OBJECTS: the dictionaries and layouts AutoCAD expects.
    g(0, 'SECTION'); g(2, 'OBJECTS');
    g(0, 'DICTIONARY'); g(5, 'A'); g(330, 0); g(100, 'AcDbDictionary'); g(281, 1);
    g(3, 'ACAD_GROUP'); g(350, 'C'); g(3, 'ACAD_LAYOUT'); g(350, 'D');
    g(0, 'DICTIONARY'); g(5, 'C'); g(330, 'A'); g(100, 'AcDbDictionary'); g(281, 1);
    g(0, 'DICTIONARY'); g(5, 'D'); g(330, 'A'); g(100, 'AcDbDictionary'); g(281, 1);
    g(3, 'Model'); g(350, '1A'); g(3, 'Layout1'); g(350, '1E');
    const layout = (h, name, flags, tab, recordHandle) => {
      g(0, 'LAYOUT'); g(5, h); g(330, 'D'); g(100, 'AcDbPlotSettings');
      g(1, ''); g(4, ''); g(6, ''); g(40, '0.0'); g(41, '0.0'); g(42, '0.0'); g(43, '0.0'); g(44, '0.0'); g(45, '0.0');
      g(46, '0.0'); g(47, '0.0'); g(48, '0.0'); g(49, '0.0'); g(140, '0.0'); g(141, '0.0'); g(142, '1.0'); g(143, '1.0');
      g(70, flags); g(72, U.measurement ? 1 : 0); g(73, 0); g(74, 5); g(7, ''); g(75, 16); g(76, 0); g(77, 2); g(78, 300);
      g(147, '1.0'); g(148, '0.0'); g(149, '0.0');
      g(100, 'AcDbLayout'); g(1, name); g(70, 1); g(71, tab);
      g(10, '0.0'); g(20, '0.0'); g(11, '12.0'); g(21, '9.0'); g(12, '0.0'); g(22, '0.0'); g(32, '0.0');
      g(14, num(minX)); g(24, num(minY)); g(34, '0.0'); g(15, num(maxX)); g(25, num(maxY)); g(35, '0.0');
      g(146, '0.0'); g(13, '0.0'); g(23, '0.0'); g(33, '0.0');
      g(16, '1.0'); g(26, '0.0'); g(36, '0.0'); g(17, '0.0'); g(27, '1.0'); g(37, '0.0');
      g(76, 1); g(330, recordHandle);
    };
    layout('1A', 'Model', 1024, 0, MS_RECORD);
    layout('1E', 'Layout1', 0, 1, '1B');
    g(0, 'ENDSEC');
    g(0, 'EOF');

    lines[seedAt + 3] = handle.toString(16).toUpperCase();
    return `${lines.join('\r\n')}\r\n`;
  }

  // The Export dialog's note for a DXF.
  function describe(floor, o) {
    const mode = FP.app.settings().units;
    const unitName = mode === 'mm' ? 'millimetres' : mode === 'cm' ? 'centimetres' : 'inches';
    const many = FP.app.doc.floors.length > 1 ? ` Only this floor (${floor.name || 'Floor'}) is exported.` : '';
    return `A DXF drawing at full size, in ${unitName}, for AutoCAD, LibreCAD and other CAD software. Outlines only, without wall fills or room colours. Each kind of item is on its own layer, and dimensions are CAD dimensions.${many}`;
  }

  FP.cad = { buildDxf, describe, unitsOf, recorder, wallOutline, LAYERS };
})(globalThis);
