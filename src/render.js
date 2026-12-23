// render.js
// Everything that touches a canvas 2D context lives here. optics.js knows
// nothing about pixels; this file knows nothing about ray-tracing rules
// beyond the geometry and values it's handed.
//
// Scene drawing happens in world units (mm) under a pan/zoom transform, but
// line widths, markers and text are sized in *screen* pixels via `px`, so the
// bench stays legible at any zoom.

(function () {
  const COLORS = {
    bg: '#0b0f14',
    grid: '#16202a',
    hole: '#2a3b4d',
    lens: '#8ecbff',
    mirror: '#e7ecf2',
    prism: '#c9a6ff',
    selected: '#39ff88',
    axis: 'rgba(255, 210, 63, 0.4)',
    imageReal: '#39ff88',
    imageVirtual: 'rgba(57, 255, 136, 0.65)',
    text: '#d5dee7',
    dim: '#93a3b3',
    amber: '#ffd23f',
  };
  const MONO = '"IBM Plex Mono", ui-monospace, monospace';
  const HOLE_SPACING = 25; // mm, the standard metric optical-breadboard pitch

  let view = { zoom: 1, pan: { x: 0, y: 0 }, width: 0, height: 0 };
  let labels = [];
  const px = (n) => n / view.zoom;

  function strokePolyline(ctx, points, closed) {
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    if (closed) ctx.closePath();
  }

  // ---------- frame setup ----------

  // Starts a frame: clears, draws the breadboard, and leaves the context in
  // world coordinates until endFrame().
  function beginFrame(ctx, nextView) {
    view = nextView;
    labels = [];
    ctx.save();
    drawBreadboard(ctx);
    ctx.translate(view.pan.x, view.pan.y);
    ctx.scale(view.zoom, view.zoom);
    ctx.lineJoin = 'round';
  }

  function endFrame(ctx) {
    ctx.restore();
    drawRuler(ctx);
    drawLabels(ctx);
  }

  function drawBreadboard(ctx) {
    const { width, height, pan, zoom } = view;
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, width, height);

    let spacing = HOLE_SPACING * zoom;
    while (spacing < 14) spacing *= 4;
    const startX = ((pan.x % spacing) + spacing) % spacing;
    const startY = ((pan.y % spacing) + spacing) % spacing;

    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = startX; x < width; x += spacing) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
    for (let y = startY; y < height; y += spacing) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
    ctx.stroke();

    const r = Math.min(3, Math.max(1, 1.5 * zoom));
    ctx.fillStyle = COLORS.hole;
    ctx.beginPath();
    for (let x = startX; x < width; x += spacing) {
      for (let y = startY; y < height; y += spacing) {
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  }

  // Rounds up to 1, 2 or 5 times a power of ten.
  function niceStep(minimum) {
    const power = 10 ** Math.floor(Math.log10(minimum));
    return [1, 2, 5, 10].map((m) => m * power).find((s) => s >= minimum);
  }

  const RULER_HEIGHT = 22;

  // Screen-fixed ruler along the top edge, in mm along the bench.
  function drawRuler(ctx) {
    const { width, pan, zoom } = view;
    ctx.fillStyle = 'rgba(16, 22, 29, 0.92)';
    ctx.fillRect(0, 0, width, RULER_HEIGHT);
    ctx.strokeStyle = 'rgba(255, 210, 63, 0.35)';
    ctx.lineWidth = 1;

    const major = niceStep(70 / zoom);
    const minor = major / 5;
    ctx.font = `10px ${MONO}`;
    ctx.fillStyle = 'rgba(255, 210, 63, 0.75)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.beginPath();
    for (let i = Math.floor(-pan.x / zoom / minor); ; i++) {
      const x = Math.round(i * minor * zoom + pan.x) + 0.5;
      if (x > width) break;
      const isMajor = i % 5 === 0;
      ctx.moveTo(x, RULER_HEIGHT);
      ctx.lineTo(x, RULER_HEIGHT - (isMajor ? 12 : 5));
      if (isMajor) ctx.fillText(`${Number((i * minor).toFixed(2))}${i === 0 ? ' mm' : ''}`, x + 4, RULER_HEIGHT - 9);
    }
    ctx.moveTo(0, RULER_HEIGHT - 0.5);
    ctx.lineTo(width, RULER_HEIGHT - 0.5);
    ctx.stroke();
  }

  function drawOpticalAxis(ctx, axisY, highlight) {
    const minX = -view.pan.x / view.zoom, maxX = minX + view.width / view.zoom;
    ctx.strokeStyle = highlight ? COLORS.selected : COLORS.axis;
    ctx.lineWidth = px(highlight ? 2 : 1.25);
    ctx.setLineDash([px(12), px(5), px(2), px(5)]);
    ctx.beginPath();
    ctx.moveTo(minX, axisY);
    ctx.lineTo(maxX, axisY);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // ---------- labels ----------
  // Queued while drawing, placed last, in screen space: always the same size,
  // on top of the rays, nudged apart when they would overlap.

  function addLabel(x, y, text, { color = COLORS.text, below = false } = {}) {
    labels.push({ x: x * view.zoom + view.pan.x, y: y * view.zoom + view.pan.y, text, color, below });
  }

  function drawLabels(ctx) {
    ctx.font = `11.5px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const height = 18;
    const placed = [];
    for (const label of labels) {
      const w = ctx.measureText(label.text).width + 12;
      if (label.x + w / 2 < 0 || label.x - w / 2 > view.width || label.y < 0 || label.y > view.height) continue;
      const step = label.below ? height + 2 : -(height + 2);
      const x = Math.max(w / 2 + 4, Math.min(view.width - w / 2 - 4, label.x));
      let y = Math.max(RULER_HEIGHT + height, label.y + (label.below ? 16 : -16));
      const clashes = () => placed.some((p) => Math.abs(p.x - x) < (p.w + w) / 2 && Math.abs(p.y - y) < height);
      for (let tries = 0; tries < 6 && clashes(); tries++) y += step;
      placed.push({ x, y, w });
      ctx.fillStyle = 'rgba(11, 15, 20, 0.78)';
      ctx.fillRect(x - w / 2, y - height / 2, w, height);
      ctx.fillStyle = label.color;
      ctx.fillText(label.text, x, y + 0.5);
    }
    ctx.textBaseline = 'alphabetic';
  }

  function labelAbove(points, text, color) {
    const top = Math.min(...points.map((p) => p.y));
    const xs = points.map((p) => p.x);
    addLabel((Math.min(...xs) + Math.max(...xs)) / 2, top - px(8), text, { color });
  }

  // ---------- rays ----------

  /**
   * @param {Array<{color:string, paths:Array}>} groups polylines sharing a color
   * @param {boolean} additive mix like light, so overlapping colors of a white
   *   beam really look white until something separates them
   */
  function drawRays(ctx, groups, additive) {
    ctx.save();
    if (additive) ctx.globalCompositeOperation = 'lighter';
    // Spread the same total brightness over however many colors are mixed.
    const glow = additive ? 1.2 / groups.length : 0.22;
    const core = additive ? Math.min(0.75, 11 / groups.length) : 0.95;
    for (const { color, paths } of groups) {
      ctx.beginPath();
      for (const points of paths) points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.strokeStyle = color;
      ctx.globalAlpha = glow;
      ctx.lineWidth = px(5);
      ctx.stroke();
      ctx.globalAlpha = core;
      ctx.lineWidth = px(1.4);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Dashed back-projections showing where diverging light appears to come from.
  function drawVirtualRays(ctx, lines, color) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = px(1);
    ctx.setLineDash([px(4), px(5)]);
    ctx.beginPath();
    for (const { from, to } of lines) { ctx.moveTo(from.x, from.y); ctx.lineTo(to.x, to.y); }
    ctx.stroke();
    ctx.restore();
  }

  // ---------- elements ----------

  const signed = (mm) => `${mm > 0 ? '+' : '\u2212'}${Math.abs(mm) < 1000 ? Math.abs(mm).toFixed(0) : (Math.abs(mm) / 1000).toFixed(1) + 'k'}`;

  function drawElement(ctx, el, { selected, hovered, wavelength }) {
    const outline = Optics.elementOutline(el);
    if (el.kind === 'mirror') drawMirror(ctx, el, outline, selected, hovered);
    else if (el.kind === 'prism') drawGlass(ctx, outline, selected ? COLORS.selected : COLORS.prism, '201, 166, 255', hovered);
    else if (el.model === 'realistic') drawGlass(ctx, outline, selected ? COLORS.selected : COLORS.lens, '142, 203, 255', hovered);
    else drawIdealLens(ctx, el, selected, hovered);

    const color = selected ? COLORS.selected : COLORS.text;
    if (el.kind === 'lens') {
      const { f, H, Hp } = Optics.cardinalPoints(el, wavelength);
      if (selected && isFinite(f)) drawFocalPoints(ctx, el, f, H, Hp);
      const power = isFinite(f) ? `f = ${signed(f)} mm` : 'no power';
      labelAbove(outline.points, el.model === 'realistic' ? `${Optics.glassLabel(el.glass)}  ${power}` : power, color);
    } else if (el.kind === 'mirror') {
      const f = Optics.mirrorFocalLength(el);
      labelAbove(outline.points, isFinite(f) ? `${el.surface} mirror  f = ${signed(f)} mm` : 'flat mirror', color);
    } else {
      labelAbove(outline.points, `${el.apexAngle}\u00B0 prism  ${Optics.glassLabel(el.glass)}`, color);
    }
  }

  function drawGlass(ctx, outline, color, rgb, hovered) {
    strokePolyline(ctx, outline.points, true);
    ctx.fillStyle = `rgba(${rgb}, ${hovered ? 0.2 : 0.12})`;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = px(2);
    ctx.stroke();
  }

  // Textbook thin-lens symbol: a line with arrowheads at each end, pointing
  // outward for a converging lens and inward for a diverging one. The heads
  // hug the aperture edge so a ray that just misses the lens doesn't appear to
  // pass through part of it.
  function drawIdealLens(ctx, lens, selected, hovered) {
    const color = selected ? COLORS.selected : COLORS.lens;
    const axis = Optics.fromAngle(lens.angle);
    const tangent = { x: -axis.y, y: axis.x };
    const head = px(9), overlap = px(2);

    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = px(hovered ? 4 : 3);
    for (const side of [1, -1]) {
      const out = Optics.scale(tangent, side);
      const edge = Optics.add(lens.center, Optics.scale(out, lens.height / 2));
      ctx.beginPath();
      ctx.moveTo(lens.center.x, lens.center.y);
      ctx.lineTo(edge.x, edge.y);
      ctx.stroke();

      const converging = lens.focalLength > 0;
      const tip = Optics.add(edge, Optics.scale(out, converging ? head - overlap : -overlap));
      const base = Optics.add(tip, Optics.scale(out, converging ? -head : head));
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(base.x + axis.x * px(5), base.y + axis.y * px(5));
      ctx.lineTo(base.x - axis.x * px(5), base.y - axis.y * px(5));
      ctx.closePath();
      ctx.fill();
    }
  }

  // Focal points F (front) and F' (back), measured from the principal planes.
  function drawFocalPoints(ctx, lens, f, H, Hp) {
    const axis = Optics.fromAngle(lens.angle);
    ctx.strokeStyle = COLORS.lens;
    ctx.lineWidth = px(1.5);
    for (const [z, name] of [[H - f, 'F'], [Hp + f, 'F\u2032']]) {
      const p = Optics.add(lens.center, Optics.scale(axis, z));
      const r = px(4);
      ctx.beginPath();
      ctx.moveTo(p.x - r, p.y - r); ctx.lineTo(p.x + r, p.y + r);
      ctx.moveTo(p.x - r, p.y + r); ctx.lineTo(p.x + r, p.y - r);
      ctx.stroke();
      addLabel(p.x, p.y, name, { color: COLORS.lens, below: true });
    }
  }

  // Hatching marks the back of the mirror, as in a textbook diagram.
  function drawMirror(ctx, mirror, { points }, selected, hovered) {
    const axis = Optics.fromAngle(mirror.angle);
    const tangent = { x: -axis.y, y: axis.x };
    const hatch = Optics.add(Optics.scale(axis, -px(7)), Optics.scale(tangent, px(5)));

    ctx.strokeStyle = 'rgba(231, 236, 242, 0.35)';
    ctx.lineWidth = px(1);
    ctx.beginPath();
    let sinceLast = Infinity;
    points.forEach((p, i) => {
      if (i) {
        const previous = points[i - 1];
        const run = Optics.length(Optics.sub(p, previous));
        // Walk each outline piece, dropping a hatch stroke every 8 pixels.
        for (let s = 0; s < run; s += px(1)) {
          if (sinceLast >= 8) {
            const q = Optics.add(previous, Optics.scale(Optics.sub(p, previous), s / run));
            ctx.moveTo(q.x, q.y);
            ctx.lineTo(q.x + hatch.x, q.y + hatch.y);
            sinceLast = 0;
          }
          sinceLast++;
        }
      }
    });
    ctx.stroke();

    strokePolyline(ctx, points, false);
    ctx.strokeStyle = selected ? COLORS.selected : COLORS.mirror;
    ctx.lineWidth = px(hovered ? 4 : 3);
    ctx.stroke();
  }

  // ---------- source ----------

  function drawSource(ctx, source, selected) {
    const { x, y } = source.position;
    const dir = Optics.fromAngle((source.angle * Math.PI) / 180);
    const perp = { x: -dir.y, y: dir.x };
    const color = source.whiteLight ? '#ffffff' : Optics.wavelengthToRGB(source.wavelength);

    if (source.mode === 'parallel') {
      // The emitting aperture, as wide as the beam it sends out.
      const half = source.rayCount === 1 ? 0 : source.beamWidth / 2;
      ctx.strokeStyle = selected ? COLORS.selected : 'rgba(231, 236, 242, 0.6)';
      ctx.lineWidth = px(4);
      ctx.beginPath();
      ctx.moveTo(x - perp.x * (half + px(5)), y - perp.y * (half + px(5)));
      ctx.lineTo(x + perp.x * (half + px(5)), y + perp.y * (half + px(5)));
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, px(6.5), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = selected ? COLORS.selected : 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = px(2);
    ctx.beginPath();
    ctx.arc(x, y, px(11), 0, Math.PI * 2);
    ctx.stroke();

    const extent = source.mode === 'parallel' && source.rayCount > 1 ? Math.abs(perp.y) * (source.beamWidth / 2) : 0;
    const kind = source.whiteLight ? 'white light' : `${source.wavelength} nm`;
    addLabel(x, y + extent + px(10), kind, { below: true, color: selected ? COLORS.selected : COLORS.text });
  }

  // Grip for rotating the selection.
  function drawRotateHandle(ctx, center, handle) {
    ctx.strokeStyle = ctx.fillStyle = COLORS.selected;
    ctx.lineWidth = px(1);
    ctx.setLineDash([px(3), px(3)]);
    ctx.beginPath();
    ctx.moveTo(center.x, center.y);
    ctx.lineTo(handle.x, handle.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(handle.x, handle.y, px(5.5), 0, Math.PI * 2);
    ctx.fillStyle = COLORS.bg;
    ctx.fill();
    ctx.lineWidth = px(2);
    ctx.stroke();
  }

  // ---------- image markers ----------

  function drawImageMarker(ctx, point, { real, label }) {
    const color = real ? COLORS.imageReal : COLORS.imageVirtual;
    ctx.strokeStyle = color;
    ctx.lineWidth = px(1.75);
    ctx.setLineDash(real ? [] : [px(4), px(4)]);
    ctx.beginPath();
    ctx.arc(point.x, point.y, px(8), 0, Math.PI * 2);
    ctx.moveTo(point.x, point.y - px(15));
    ctx.lineTo(point.x, point.y + px(15));
    ctx.stroke();
    ctx.setLineDash([]);
    if (label) addLabel(point.x, point.y - px(12), label, { color });
  }

  // ---------- aberration plots ----------

  // Sizes a small plot canvas to its CSS box at full device resolution.
  function preparePlot(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 260, h = canvas.clientHeight || 130;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0d1319';
    ctx.fillRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function formatLength(mm) {
    const size = Math.abs(mm);
    if (size === 0) return '0';
    if (size >= 1) return `${mm.toFixed(size < 10 ? 2 : 1)} mm`;
    if (size >= 1e-3) return `${(mm * 1e3).toPrecision(3)} \u00B5m`;
    return `${(mm * 1e6).toPrecision(2)} nm`;
  }

  /**
   * @param {{series:Array<{points:Array<[number,number]>, color:string, dash?:Array}>,
   *   xMax:number, yMax:number, xLabel:string, yLabel:string, xText:string, yText:string, note?:string}} plot
   *   Both axes run from -max to +max with zero in the middle.
   */
  function drawPlot(canvas, plot) {
    const { ctx, w, h } = preparePlot(canvas);
    const left = 20, right = 8, top = 16, bottom = 28;
    const plotW = w - left - right, plotH = h - top - bottom;
    const X = (v) => left + (1 + v / plot.xMax) * (plotW / 2);
    const Y = (v) => top + (1 - v / plot.yMax) * (plotH / 2);

    ctx.strokeStyle = 'rgba(147, 163, 179, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const f of [-1, -0.5, 0.5, 1]) {
      ctx.moveTo(X(f * plot.xMax), top); ctx.lineTo(X(f * plot.xMax), h - bottom);
      ctx.moveTo(left, Y(f * plot.yMax)); ctx.lineTo(w - right, Y(f * plot.yMax));
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 210, 63, 0.4)';
    ctx.beginPath();
    ctx.moveTo(X(0), top); ctx.lineTo(X(0), h - bottom);
    ctx.moveTo(left, Y(0)); ctx.lineTo(w - right, Y(0));
    ctx.stroke();

    ctx.font = `10px ${MONO}`;
    ctx.fillStyle = COLORS.dim;
    ctx.textAlign = 'left';
    ctx.fillText(`\u2212${plot.xText}`, left, h - bottom + 11);
    ctx.fillText(`\u00B1${plot.yText}`, left, top - 5);
    ctx.textAlign = 'right';
    ctx.fillText(`+${plot.xText}`, w - right, h - bottom + 11);
    if (plot.note) ctx.fillText(plot.note, w - right, top - 5);
    ctx.textAlign = 'center';
    ctx.fillText(plot.xLabel, left + plotW / 2, h - 4);
    ctx.save();
    ctx.translate(11, top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(plot.yLabel, 0, 0);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top - 1, plotW, plotH + 2);
    ctx.clip();
    for (const { points, color, dash } of plot.series) {
      strokePolyline(ctx, points.map(([x, y]) => ({ x: X(x), y: Y(y) })), false);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.75;
      ctx.setLineDash(dash || []);
      ctx.stroke();
    }
    ctx.restore();
  }

  const peak = (values) => Math.max(1e-9, ...values.map(Math.abs));

  // Transverse ray aberration on the paraxial image plane against pupil height.
  // A perfect lens is a flat line; the S-curve is spherical aberration.
  function drawRayFanPlot(canvas, fan, seidel) {
    const points = fan.samples.map((s) => [s.pupilFraction, s.transverseAberration]);
    const yMax = peak(points.map((p) => p[1]));
    const series = [{ points, color: COLORS.lens }];
    if (seidel) {
      const cubic = points.map(([p]) => [p, seidel.predictedTransverseAberration * p ** 3]);
      series.unshift({ points: cubic, color: COLORS.amber, dash: [4, 3] });
    }
    drawPlot(canvas, {
      series, xMax: 1, yMax, xText: '1', yText: formatLength(yMax),
      xLabel: 'pupil height', yLabel: '\u0394Y', note: seidel ? 'dashed: 3rd order' : '',
    });
  }

  // Where each ray crosses the axis, relative to the paraxial focus, plotted
  // with pupil height vertical as lens-design programs do.
  function drawLSAPlot(canvas, fan) {
    const points = fan.samples.map((s) => [s.longitudinalAberration, s.pupilFraction]);
    const xMax = peak(points.map((p) => p[0]));
    drawPlot(canvas, {
      series: [{ points, color: COLORS.prism }], xMax, yMax: 1, xText: formatLength(xMax), yText: '1',
      xLabel: 'focus shift', yLabel: 'pupil height',
    });
  }

  window.Render = {
    RULER_HEIGHT, beginFrame, endFrame, drawOpticalAxis, drawRays, drawVirtualRays, drawElement, drawSource,
    drawRotateHandle, drawImageMarker, drawRayFanPlot, drawLSAPlot, formatLength,
  };
})();
