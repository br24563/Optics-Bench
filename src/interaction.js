// interaction.js
// The "app" layer: owns the bench state, wires up the control panel, handles
// pointer and keyboard input, and calls optics.js / render.js for each frame.
// Frames are drawn on demand; nothing here animates on its own.

(function () {
  const $ = (id) => document.getElementById(id);
  const canvas = $('bench');
  const ctx = canvas.getContext('2d');

  const SNAP_PX = 10;          // how close to the axis an element snaps on
  const DRAG_THRESHOLD_PX = 3; // a click that wobbles less than this moves nothing
  const HANDLE_PX = 64;        // rotate handle's distance from the element
  const MIN_ZOOM = 0.1, MAX_ZOOM = 12, ZOOM_STEP = 1.2;
  const DEG = Math.PI / 180;

  const bench = { source: Scene.createSource(), elements: [], axisY: 0 };
  const view = { pan: { x: 0, y: 0 }, zoom: 1, width: 0, height: 0 };

  let selected = null;   // {type: 'source' | 'axis'} | {type: 'element', ref}
  let hovered = null;
  let drag = null;       // the gesture in progress, if any
  let snapped = false;
  let autoFit = true;    // keep refitting on resize until the user moves the view

  const selectedElement = () => (selected && selected.type === 'element' ? selected.ref : null);
  const selectedOfKind = (kind) => {
    const el = selectedElement();
    return el && el.kind === kind ? el : null;
  };

  // Screen y runs down and so do canvas angles; people expect up and
  // counter-clockwise. Converted only here, at the edge of the UI.
  const toDisplayAngle = (clockwiseDeg) => {
    const a = (((-clockwiseDeg + 180) % 360) + 360) % 360 - 180;
    return a === -180 ? 180 : a;
  };

  // ---------- light ----------

  function sourceRays(source) {
    const angle = source.angle * DEG;
    const dir = Optics.fromAngle(angle);
    const perp = { x: -dir.y, y: dir.x };
    return Array.from({ length: source.rayCount }, (_, i) => {
      const t = source.rayCount === 1 ? 0 : i / (source.rayCount - 1) - 0.5;
      return source.mode === 'point'
        ? { origin: source.position, dir: Optics.fromAngle(angle + t * source.spread * DEG) }
        : { origin: Optics.add(source.position, Optics.scale(perp, t * source.beamWidth)), dir };
    });
  }

  // A few rays get a finely sampled spectrum; a wide fan gets a coarser one.
  function sourceWavelengths(source) {
    if (!source.whiteLight) return [source.wavelength];
    const step = source.rayCount <= 3 ? 10 : 25;
    return Array.from({ length: 300 / step + 1 }, (_, i) => 400 + i * step);
  }

  // ---------- drawing ----------

  // Everything known about the selected element in the current light.
  function analyseSelection(stages) {
    const el = selectedElement();
    if (!el) return null;
    const i = stages.findIndex((s) => s.hit === el);
    const out = { el, incoming: stages[i] || null, outgoing: i >= 0 ? stages[i + 1] || null : null };
    if (el.kind === 'lens') {
      out.seen = Optics.effectiveSourceFor(el, bench.source, bench.elements, stages);
      out.info = Optics.computeImageInfo(out.seen, el);
    } else if (el.kind === 'mirror') {
      out.info = Optics.computeMirrorInfo(el, stages);
    }
    const { outgoing, info } = out;
    out.intercepted = Boolean(info && info.valid && info.real && outgoing && outgoing.focus !== null && outgoing.focus > outgoing.length);
    return out;
  }

  function draw() {
    if (!view.width) return;
    Render.beginFrame(ctx, view);
    Render.drawOpticalAxis(ctx, bench.axisY, snapped || (selected && selected.type === 'axis'));

    const minX = -view.pan.x / view.zoom, minY = -view.pan.y / view.zoom;
    const viewport = { minX, minY, maxX: minX + view.width / view.zoom, maxY: minY + view.height / view.zoom };
    const { source, elements } = bench;

    const stages = Optics.traceCentralPair(source, elements);
    const analysis = analyseSelection(stages);
    const el = selectedElement();

    const rays = sourceRays(source);
    const leavingSelection = [];
    const groups = sourceWavelengths(source).map((wavelength) => ({
      color: Optics.wavelengthToRGB(wavelength),
      paths: rays.map((ray) => {
        const { points, segments } = Optics.traceRayDetailed(ray.origin, ray.dir, elements, viewport, wavelength);
        if (el && !source.whiteLight) leavingSelection.push(...segments.filter((s) => s.after === el));
        return points;
      }),
    }));
    Render.drawRays(ctx, groups, source.whiteLight);

    const reference = Optics.referenceWavelength(source);
    for (const item of elements) {
      Render.drawElement(ctx, item, {
        selected: item === el, hovered: Boolean(hovered && hovered.ref === item), wavelength: reference,
      });
    }
    Render.drawSource(ctx, source, Boolean(selected && selected.type === 'source'));

    // Real foci anywhere along the beam, then the selected element's own image.
    const own = selectionImage(analysis);
    const name = source.mode === 'point' ? 'image' : 'focus';
    // With spherical surfaces around, the marker shows the paraxial image; the
    // narrowest part of the drawn beam is visibly somewhere else.
    const aberrated = elements.some((it) => it.model === 'realistic' || it.surface === 'concave' || it.surface === 'convex');
    const kindOf = (real) => (real ? (aberrated ? 'paraxial' : 'real') : 'virtual');
    for (const focus of Optics.findFoci(stages)) {
      if (own && own.real && focus.after === el) continue;
      Render.drawImageMarker(ctx, focus.point, { real: true, label: `${kindOf(true)} ${name}` });
    }
    if (own) {
      Render.drawImageMarker(ctx, own.point, { real: own.real, label: `${kindOf(own.real)} ${name}` });
      if (!own.real) Render.drawVirtualRays(ctx, backProjections(leavingSelection, own.point), Optics.wavelengthToRGB(source.wavelength));
    }

    const handle = handlePosition();
    if (handle) Render.drawRotateHandle(ctx, handle.center, handle.point);
    Render.endFrame(ctx);

    $('zoom-readout').textContent = `${Math.round(view.zoom * 100)}%`;
    syncPanel();
    updateReadouts(analysis);
  }

  // Where to mark the selected element's image. The traced bundle is preferred
  // over the lens equation, which ignores the astigmatism of a tilted lens.
  function selectionImage(analysis) {
    if (!analysis || !analysis.info || !analysis.info.valid || analysis.intercepted) return null;
    const { info, outgoing } = analysis;
    if (outgoing && outgoing.focus !== null) {
      return { real: outgoing.focus > 0, point: Optics.add(outgoing.origin, Optics.scale(outgoing.dir, outgoing.focus)) };
    }
    return info.imagePoint ? { real: info.real, point: info.imagePoint } : null;
  }

  function backProjections(segments, imagePoint) {
    return segments
      .map(({ origin, dir }) => ({ origin, dir, back: Optics.dot(Optics.sub(imagePoint, origin), dir) }))
      .filter(({ back }) => back < 0 && back > -20000)
      .map(({ origin, dir, back }) => ({ from: origin, to: Optics.add(origin, Optics.scale(dir, back)) }));
  }

  // Call after any change to the bench itself (not just the view).
  function changed() {
    draw();
    scheduleHistory();
  }

  // ---------- view ----------

  const toWorld = (p) => ({ x: (p.x - view.pan.x) / view.zoom, y: (p.y - view.pan.y) / view.zoom });

  function eventPoint(evt) {
    const rect = canvas.getBoundingClientRect();
    return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
  }

  // Zooms so that the world point under `screenPoint` stays under it.
  function zoomAt(screenPoint, factor) {
    const world = toWorld(screenPoint);
    view.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * factor));
    view.pan = { x: screenPoint.x - view.zoom * world.x, y: screenPoint.y - view.zoom * world.y };
    autoFit = false;
    draw();
  }
  const zoomCenter = (factor) => zoomAt({ x: view.width / 2, y: view.height / 2 }, factor);

  function fitView() {
    if (!view.width) return;
    const { source, elements } = bench;
    const points = elements.flatMap((el) => Optics.elementOutline(el).points);
    if (source.mode === 'parallel') points.push(...sourceRays(source).map((r) => r.origin));
    points.push(source.position);
    const stages = Optics.traceCentralPair(source, elements);
    for (const { point } of Optics.findFoci(stages)) {
      if (Optics.length(Optics.sub(point, source.position)) < 3000) points.push(point);
    }
    // Leave room to see where the light goes after the last element.
    const last = stages[stages.length - 1];
    if (last.length === Infinity) points.push(Optics.add(last.origin, Optics.scale(last.dir, 150)));

    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    const marginX = Math.min(70, view.width * 0.1), marginTop = Render.RULER_HEIGHT + 44, marginBottom = 56;
    const roomX = view.width - 2 * marginX, roomY = Math.max(40, view.height - marginTop - marginBottom);
    view.zoom = Math.max(MIN_ZOOM, Math.min(2, roomX / Math.max(1, right - left), roomY / Math.max(1, bottom - top)));
    view.pan = {
      x: marginX + roomX / 2 - (view.zoom * (left + right)) / 2,
      y: marginTop + roomY / 2 - (view.zoom * (top + bottom)) / 2,
    };
    autoFit = true;
    draw();
  }

  new ResizeObserver(() => {
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    view.pan.x += (rect.width - view.width) / 2;
    view.pan.y += (rect.height - view.height) / 2;
    view.width = rect.width;
    view.height = rect.height;
    if (autoFit) fitView();
    else draw();
  }).observe(canvas.parentElement);

  // ---------- hit testing ----------

  function distanceToSegment(p, a, b) {
    const ab = Optics.sub(b, a);
    const t = Optics.dot(Optics.sub(p, a), ab) / (Optics.dot(ab, ab) || 1e-9);
    return Optics.length(Optics.sub(p, Optics.add(a, Optics.scale(ab, Math.max(0, Math.min(1, t))))));
  }

  function insidePolygon(p, points) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[i], b = points[j];
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }

  function touches(el, p, tolerance) {
    const { points, closed } = Optics.elementOutline(el);
    if (closed && insidePolygon(p, points)) return true;
    return points.some((a, i) => i > 0 && distanceToSegment(p, points[i - 1], a) < tolerance)
      || (closed && distanceToSegment(p, points[points.length - 1], points[0]) < tolerance);
  }

  function handlePosition() {
    if (!selected || selected.type === 'axis') return null;
    const el = selectedElement();
    const center = el ? el.center : bench.source.position;
    const angle = el ? el.angle : bench.source.angle * DEG;
    return { center, point: Optics.add(center, Optics.scale(Optics.fromAngle(angle), HANDLE_PX / view.zoom)) };
  }

  // Tolerances are in screen pixels, so clicking feels the same at any zoom.
  function hitTest(p, isTouch) {
    const reach = (n) => (isTouch ? 1.8 : 1) * (n / view.zoom);
    const near = (q, n) => Optics.length(Optics.sub(p, q)) < reach(n);

    const handle = handlePosition();
    if (handle && near(handle.point, 11)) return { type: 'rotate' };
    if (near(bench.source.position, 13)) return { type: 'source' };
    for (let i = bench.elements.length - 1; i >= 0; i--) {
      if (touches(bench.elements[i], p, reach(9))) return { type: 'element', ref: bench.elements[i] };
    }
    if (bench.source.mode === 'parallel') {
      const rays = sourceRays(bench.source);
      if (distanceToSegment(p, rays[0].origin, rays[rays.length - 1].origin) < reach(7)) return { type: 'source' };
    }
    if (Math.abs(p.y - bench.axisY) < reach(6)) return { type: 'axis' };
    return null;
  }

  // ---------- pointer input (mouse, pen and touch) ----------

  const pointers = new Map();
  let pinch = null;

  function pinchState() {
    const [a, b] = [...pointers.values()];
    return { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }

  canvas.addEventListener('pointerdown', (evt) => {
    if (evt.pointerType === 'mouse' && evt.button !== 0) return;
    const screen = eventPoint(evt);
    pointers.set(evt.pointerId, screen);
    try { canvas.setPointerCapture(evt.pointerId); } catch { /* pointer already gone */ }
    canvas.focus({ preventScroll: true });

    if (pointers.size === 2) {
      drag = null;
      pinch = pinchState();
      return;
    }
    if (pointers.size > 2) return;

    const world = toWorld(screen);
    const hit = hitTest(world, evt.pointerType === 'touch');
    if (!hit) {
      selected = null;
      drag = { type: 'pan', start: screen, pan: { ...view.pan } };
      canvas.classList.add('panning');
    } else if (hit.type === 'rotate') {
      drag = { type: 'rotate', start: screen };
    } else {
      selected = hit;
      const anchor = hit.type === 'element' ? hit.ref.center : hit.type === 'source' ? bench.source.position : { x: 0, y: bench.axisY };
      // Remember where on the item it was grabbed, so it doesn't jump.
      drag = { type: hit.type, ref: hit.ref, start: screen, grab: Optics.sub(world, anchor) };
    }
    draw();
  });

  canvas.addEventListener('pointermove', (evt) => {
    const screen = eventPoint(evt);
    if (!pointers.has(evt.pointerId)) {
      updateHover(screen);
      return;
    }
    pointers.set(evt.pointerId, screen);

    if (pinch && pointers.size === 2) {
      const next = pinchState();
      view.pan.x += next.middle.x - pinch.middle.x;
      view.pan.y += next.middle.y - pinch.middle.y;
      const factor = next.distance / pinch.distance;
      pinch = next;
      zoomAt(next.middle, factor);
      return;
    }
    if (!drag) return;
    if (!drag.moving && Math.hypot(screen.x - drag.start.x, screen.y - drag.start.y) < DRAG_THRESHOLD_PX) return;
    drag.moving = true;

    if (drag.type === 'pan') {
      view.pan = { x: drag.pan.x + screen.x - drag.start.x, y: drag.pan.y + screen.y - drag.start.y };
      autoFit = false;
      draw();
      return;
    }

    const world = toWorld(screen);
    if (drag.type === 'rotate') {
      rotateSelectionTo(world, evt.shiftKey);
    } else if (drag.type === 'axis') {
      bench.axisY = world.y - drag.grab.y;
    } else {
      const p = Optics.sub(world, drag.grab);
      snapped = Math.abs(p.y - bench.axisY) < SNAP_PX / view.zoom;
      if (snapped) p.y = bench.axisY;
      if (drag.type === 'source') bench.source.position = p;
      else drag.ref.center = p;
    }
    changed();
  });

  function endPointer(evt) {
    if (!pointers.delete(evt.pointerId)) return;
    if (pointers.size < 2) pinch = null;
    drag = null;
    snapped = false;
    canvas.classList.remove('panning');
    draw();
    scheduleHistory();
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', () => { if (!pointers.size && hovered) { hovered = null; draw(); } });

  function updateHover(screen) {
    const hit = hitTest(toWorld(screen), false);
    canvas.classList.toggle('over-handle', Boolean(hit && hit.type === 'rotate'));
    canvas.classList.toggle('over-item', Boolean(hit && hit.type !== 'rotate'));
    const before = hovered && hovered.ref;
    hovered = hit;
    if (before !== (hit && hit.ref)) draw();
  }

  // Clicks onto multiples of 15 degrees when close; hold Shift to turn freely.
  function rotateSelectionTo(world, free) {
    const { center } = handlePosition();
    let degrees = Math.atan2(world.y - center.y, world.x - center.x) / DEG;
    const notch = Math.round(degrees / 15) * 15;
    if (!free && Math.abs(degrees - notch) < 2) degrees = notch;
    setSelectionAngle(degrees);
  }

  function setSelectionAngle(degrees) {
    const el = selectedElement();
    if (el) el.angle = degrees * DEG;
    else if (selected && selected.type === 'source') bench.source.angle = degrees;
  }

  canvas.addEventListener('wheel', (evt) => {
    evt.preventDefault();
    const pixels = evt.deltaMode === 1 ? evt.deltaY * 33 : evt.deltaY;
    zoomAt(eventPoint(evt), Math.exp(-Math.max(-150, Math.min(150, pixels)) * 0.0018));
  }, { passive: false });

  // ---------- keyboard ----------

  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

  function cycleSelection(step) {
    const items = [{ type: 'source' }, ...bench.elements.map((ref) => ({ type: 'element', ref }))];
    const current = items.findIndex((it) => selected && it.type === selected.type && it.ref === selected.ref);
    selected = items[current < 0 ? (step > 0 ? 0 : items.length - 1) : (current + step + items.length) % items.length];
    draw();
  }

  canvas.addEventListener('keydown', (evt) => {
    if (evt.ctrlKey || evt.metaKey || evt.altKey) return;
    const actions = {
      Escape: () => { selected = null; draw(); },
      '+': () => zoomCenter(ZOOM_STEP), '=': () => zoomCenter(ZOOM_STEP),
      '-': () => zoomCenter(1 / ZOOM_STEP), _: () => zoomCenter(1 / ZOOM_STEP),
      0: fitView,
      ']': () => cycleSelection(1), '[': () => cycleSelection(-1),
      Delete: deleteSelected, Backspace: deleteSelected,
      ',': () => rotateBy(-1), '.': () => rotateBy(1), '<': () => rotateBy(-15), '>': () => rotateBy(15),
    };
    if (actions[evt.key]) {
      evt.preventDefault();
      actions[evt.key]();
    } else if (ARROWS[evt.key] && selected) {
      evt.preventDefault();
      const step = evt.shiftKey ? 20 : 2;
      nudge(ARROWS[evt.key][0] * step, ARROWS[evt.key][1] * step);
    }
  });

  function nudge(dx, dy) {
    const el = selectedElement();
    if (el) el.center = { x: el.center.x + dx, y: el.center.y + dy };
    else if (selected.type === 'source') bench.source.position = Optics.add(bench.source.position, { x: dx, y: dy });
    else bench.axisY += dy;
    changed();
  }

  function rotateBy(degrees) {
    const el = selectedElement();
    if (!el && !(selected && selected.type === 'source')) return;
    setSelectionAngle((el ? el.angle / DEG : bench.source.angle) + degrees);
    changed();
  }

  window.addEventListener('keydown', (evt) => {
    if (!(evt.ctrlKey || evt.metaKey) || evt.altKey) return;
    const key = evt.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    evt.preventDefault();
    if (key === 'y' || evt.shiftKey) redo();
    else undo();
  });

  // ---------- panel bindings ----------
  // Each control is bound once with a getter and a setter. Getters return
  // undefined while the control doesn't apply to the current selection.

  const bindings = [];
  const tidy = (v) => Number(v.toFixed(2)) || 0; // also turns -0 into 0

  function readNumber(input) {
    if (input.value === '' || !Number.isFinite(Number(input.value))) return null; // mid-typing
    let v = Number(input.value);
    if (input.min !== '') v = Math.max(Number(input.min), v);
    if (input.max !== '') v = Math.min(Number(input.max), v);
    return v;
  }

  function bindNumber(input, get, set, format = tidy) {
    const apply = () => {
      const v = readNumber(input);
      if (v === null || get() === undefined) return;
      set(v);
      changed();
    };
    const sync = (force) => {
      const v = get();
      // Leave a field alone while it's being typed into.
      if (v !== undefined && (force || document.activeElement !== input)) input.value = format(v);
    };
    input.addEventListener('input', apply);
    input.addEventListener('change', () => sync(true)); // show the clamped value
    bindings.push(sync);
  }

  function bindPair(id, get, set) {
    const slider = $(id);
    slider.addEventListener('input', () => { set(Number(slider.value)); changed(); });
    bindings.push(() => { const v = get(); if (v !== undefined) slider.value = v; });
    bindNumber($(`${id}-num`), get, set);
  }

  function bindSelect(id, get, set) {
    const select = $(id);
    select.addEventListener('change', () => { set(select.value); changed(); });
    bindings.push(() => { const v = get(); if (v !== undefined) select.value = v; });
  }

  // A property of the selected element, when it is of the given kind.
  const prop = (kind, key) => [
    () => { const el = selectedOfKind(kind); return el ? el[key] : undefined; },
    (v) => { const el = selectedOfKind(kind); if (el) el[key] = v; },
  ];

  for (const [id, key] of [['source-rays', 'rayCount'], ['source-spread', 'spread'], ['source-width', 'beamWidth'], ['source-wavelength', 'wavelength']]) {
    bindPair(id, () => bench.source[key], (v) => { bench.source[key] = key === 'rayCount' ? Math.round(v) : v; });
  }
  bindSelect('source-mode', () => bench.source.mode, (v) => { bench.source.mode = v; });
  bindPair('source-angle', () => toDisplayAngle(bench.source.angle), (v) => { bench.source.angle = -v; });
  bindNumber($('source-x'), () => bench.source.position.x, (v) => { bench.source.position = { ...bench.source.position, x: v }; });
  bindNumber($('source-y'), () => bench.axisY - bench.source.position.y, (v) => { bench.source.position = { ...bench.source.position, y: bench.axisY - v }; });

  // One white ray shows a spectrum most clearly, so start there; the ray
  // slider still works, for chromatic aberration with a full beam.
  let raysBeforeWhite = bench.source.rayCount;
  $('source-white').addEventListener('change', (evt) => {
    const { source } = bench;
    source.whiteLight = evt.target.checked;
    if (source.whiteLight) {
      raysBeforeWhite = source.rayCount;
      source.rayCount = 1;
    } else if (source.rayCount === 1) {
      source.rayCount = raysBeforeWhite;
    }
    changed();
  });

  bindNumber($('el-x'), () => { const el = selectedElement(); return el ? el.center.x : undefined; },
    (v) => { const el = selectedElement(); el.center = { ...el.center, x: v }; });
  bindNumber($('el-y'), () => { const el = selectedElement(); return el ? bench.axisY - el.center.y : undefined; },
    (v) => { const el = selectedElement(); el.center = { ...el.center, y: bench.axisY - v }; });
  bindPair('el-angle', () => { const el = selectedElement(); return el ? toDisplayAngle(el.angle / DEG) : undefined; },
    (v) => { const el = selectedElement(); if (el) el.angle = -v * DEG; });

  bindSelect('lens-model', ...prop('lens', 'model'));
  bindSelect('lens-type',
    () => { const el = selectedOfKind('lens'); return el ? (el.focalLength > 0 ? 'converging' : 'diverging') : undefined; },
    (v) => { const el = selectedOfKind('lens'); if (el) el.focalLength = Math.abs(el.focalLength) * (v === 'converging' ? 1 : -1); });
  bindPair('lens-focal',
    () => { const el = selectedOfKind('lens'); return el ? Math.abs(el.focalLength) : undefined; },
    (v) => { const el = selectedOfKind('lens'); if (el) el.focalLength = v * Math.sign(el.focalLength); });
  bindPair('lens-r1', ...prop('lens', 'r1'));
  bindPair('lens-r2', ...prop('lens', 'r2'));
  bindPair('lens-thickness', ...prop('lens', 'thickness'));
  bindPair('lens-height', ...prop('lens', 'height'));
  bindSelect('mirror-surface', ...prop('mirror', 'surface'));
  bindPair('mirror-radius', ...prop('mirror', 'radius'));
  bindPair('mirror-height', ...prop('mirror', 'height'));
  bindPair('prism-apex', ...prop('prism', 'apexAngle'));
  bindPair('prism-height', ...prop('prism', 'height'));
  for (const kind of ['lens', 'prism']) {
    const exact = (v) => Number(v.toFixed(5));
    bindSelect(`${kind}-glass`, ...prop(kind, 'glass'));
    bindNumber($(`${kind}-glass-a`), ...prop(kind, 'customA'), exact);
    bindNumber($(`${kind}-glass-b`), ...prop(kind, 'customB'), exact);
  }

  $('prism-min-deviation').addEventListener('click', () => {
    const prism = selectedOfKind('prism');
    if (!prism) return;
    const arriving = Optics.traceCentralPair(bench.source, bench.elements).find((s) => s.hit === prism);
    const origin = arriving ? arriving.origin : bench.source.position;
    const dir = arriving ? arriving.dir : Optics.fromAngle(bench.source.angle * DEG);
    prism.angle = Scene.minimumDeviationAngle(prism, Math.atan2(dir.y, dir.x), Optics.referenceWavelength(bench.source));
    Scene.centerPrismOnBeam(prism, origin, dir);
    changed();
  });

  function syncPanel() {
    for (const sync of bindings) sync(false);

    const { source } = bench;
    $('source-white').checked = source.whiteLight;
    $('wavelength-row').hidden = source.whiteLight;
    $('spread-row').hidden = source.mode !== 'point';
    $('width-row').hidden = source.mode !== 'parallel';

    const el = selectedElement();
    $('element-controls').hidden = !el;
    if (!el) return;
    $('element-title').textContent = el.kind[0].toUpperCase() + el.kind.slice(1);
    for (const kind of ['lens', 'mirror', 'prism']) $(`${kind}-controls`).hidden = el.kind !== kind;
    if (el.kind === 'lens') {
      $('lens-ideal-controls').hidden = el.model !== 'ideal';
      $('lens-realistic-controls').hidden = el.model !== 'realistic';
      const clear = 2 * Optics.lensSemiAperture(el);
      $('lens-aperture-note').textContent = clear < el.height - 0.05
        ? `These faces leave only ${clear.toFixed(1)} mm of usable aperture. Add thickness or use flatter faces for more.` : '';
    } else if (el.kind === 'mirror') {
      $('mirror-radius-row').hidden = el.surface === 'flat';
    } else {
      const possible = Optics.minimumDeviation(el, Optics.referenceWavelength(source)) !== null;
      $('prism-min-deviation').disabled = !possible;
      $('prism-min-deviation').title = possible ? '' : 'With this apex angle and glass, no ray can pass through both faces.';
    }
    if (el.kind !== 'mirror') $(`${el.kind}-glass-custom`).hidden = el.glass !== 'custom';
  }

  // ---------- readouts ----------

  const mm = (v) => (Number.isFinite(v) ? `${v.toFixed(1)} mm` : 'infinity');

  function fillList(list, rows) {
    list.replaceChildren(...rows.filter(Boolean).flatMap(([term, value]) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = term;
      dd.textContent = value;
      return [dt, dd];
    }));
  }

  function updateReadouts(analysis) {
    $('readout-section').hidden = !analysis;
    $('aberration-section').hidden = !(analysis && analysis.el.kind === 'lens' && analysis.el.model === 'realistic');
    if (!analysis) return;
    const show = { lens: lensReadout, mirror: mirrorReadout, prism: prismReadout }[analysis.el.kind];
    const { title, note, rows } = show(analysis);
    $('readout-title').textContent = title;
    $('readout-note').textContent = note || '';
    fillList($('readout'), rows);
    if (!$('aberration-section').hidden) updateAberrations(analysis);
  }

  function lensReadout({ el, seen, info, intercepted }) {
    const wavelength = Optics.referenceWavelength(bench.source);
    const f = Optics.effectiveFocalLength(el, wavelength);
    const rows = [];
    if (el.model === 'realistic') {
      rows.push(['Shape', Optics.lensShapeName(el)]);
      rows.push([`Index at ${wavelength} nm`, Optics.lensIndexAt(el, wavelength).toFixed(4)]);
      rows.push(['Abbe number', Optics.abbeNumber(el.glass, el.customA, el.customB).toFixed(1)]);
    }
    rows.push(['Focal length', mm(f)]);

    const notes = [];
    if (!info.valid) {
      notes.push(info.reason);
    } else {
      if (info.parallel) {
        rows.push(['Object', 'at infinity']);
        rows.push(['Image', info.real ? 'real, at the focal plane' : 'virtual, at the focal plane']);
      } else {
        rows.push(['Object distance', mm(info.objectDistance)]);
        rows.push(['Image distance', mm(info.imageDistance)]);
        rows.push(['Magnification', `${info.magnification.toFixed(2)}\u00D7`]);
        rows.push(['Image', `${info.real ? 'real' : 'virtual'}, ${info.inverted ? 'inverted' : 'upright'}`]);
        if (info.objectDistance < 0) notes.push('The light is already converging when it arrives, so its object is virtual and the distance negative.');
      }
      if (info.airyRadius !== null) rows.push(['Airy radius', Render.formatLength(info.airyRadius)]);
    }
    if (seen.via > 0) notes.push('The object here is the image formed by the elements before this lens.');
    if (seen.via === null && bench.elements.length > 1) notes.push('The central ray misses this lens, so these figures treat it as if the source shone straight on it.');
    if (intercepted) notes.push('Another element catches the light before it reaches this image.');
    return { title: 'Image formation', note: notes.join(' '), rows };
  }

  function mirrorReadout({ el, info, intercepted }) {
    const f = Optics.mirrorFocalLength(el);
    const rows = [['Focal length', mm(f)]];
    if (!info.valid) return { title: 'Image formation', note: info.reason, rows };
    rows.push(['Angle of incidence', `${info.incidence.toFixed(1)}\u00B0`]);
    rows.push(['Object distance', mm(info.objectDistance)]);
    rows.push(['Image distance', mm(info.imageDistance)]);
    if (info.magnification !== null) rows.push(['Magnification', `${info.magnification.toFixed(2)}\u00D7`]);
    if (info.imagePoint) rows.push(['Image', info.real ? 'real' : 'virtual, behind the mirror']);
    const notes = [];
    if (isFinite(f) && info.incidence > 5) notes.push('At this angle the mirror is astigmatic. The image shown is the one for rays in the plane of the bench.');
    if (intercepted) notes.push('Another element catches the light before it reaches this image.');
    return { title: 'Image formation', note: notes.join(' '), rows };
  }

  function prismReadout({ el, incoming, outgoing }) {
    const wavelength = Optics.referenceWavelength(bench.source);
    const least = Optics.minimumDeviation(el, wavelength);
    const rows = [
      [`Index at ${wavelength} nm`, Optics.prismIndexAt(el, wavelength).toFixed(4)],
      ['Abbe number', Optics.abbeNumber(el.glass, el.customA, el.customB).toFixed(1)],
      ['Critical angle', `${(Math.asin(1 / Optics.prismIndexAt(el, wavelength)) / DEG).toFixed(1)}\u00B0`],
    ];
    if (!incoming) return { title: 'Refraction', note: 'The central ray does not reach this prism.', rows };
    if (!outgoing) return { title: 'Refraction', note: 'The central ray does not get out of this prism.', rows };

    const turned = (stage) => Math.atan2(incoming.dir.x * stage.dir.y - incoming.dir.y * stage.dir.x, Optics.dot(incoming.dir, stage.dir)) / DEG;
    rows.push(['Deviation', `${Math.abs(turned(outgoing)).toFixed(2)}\u00B0`]);
    if (least !== null) rows.push(['Least possible', `${least.toFixed(2)}\u00B0`]);
    let note = '';
    if (outgoing.tir) {
      note = `The central ray reflects inside the glass ${outgoing.tir === 1 ? 'once' : outgoing.tir === 2 ? 'twice' : `${outgoing.tir} times`} before leaving.`;
    } else {
      const at = (wl) => Optics.traceCentralPair(bench.source, bench.elements, wl).find((s) => s.after === el);
      const blue = at(Optics.LINE_F), red = at(Optics.LINE_C);
      if (blue && red && !blue.tir && !red.tir) rows.push(['Spread, F to C lines', `${Math.abs(turned(blue) - turned(red)).toFixed(2)}\u00B0`]);
    }
    return { title: 'Refraction', note, rows };
  }

  function updateAberrations({ el, seen, info }) {
    const fan = Optics.traceAberrationFan(el, seen);
    const spot = Optics.computeSpotDiagram(el, seen);
    const seidel = fan && fan.onAxis ? Optics.computeSeidelSpherical(el, seen) : null;
    const color = Optics.axialColor(seen, el);
    const size = Render.formatLength;

    let note = '';
    if (!fan) {
      note = info.valid && !info.real ? 'This lens forms a virtual image, so there is no focal spot to measure.' : 'There is no real image to measure here.';
    } else if (!fan.onAxis) {
      note = `The light arrives ${Math.abs(fan.fieldAngle).toFixed(1)}\u00B0 off this lens\u2019s axis, so coma and field curvature add to spherical aberration. Distances are from the chief ray.`;
    } else if (info.airyRadius) {
      const ratio = spot.bestFocusRms / info.airyRadius;
      note = ratio > 1
        ? `Aberration-limited: even at best focus the blur is ${ratio >= 10 ? Math.round(ratio).toLocaleString('en-US') : ratio.toFixed(1)}\u00D7 the Airy radius.`
        : 'Diffraction-limited: at best focus the ray blur is smaller than the Airy radius.';
    }
    $('aberration-note').textContent = note;
    fillList($('aberration-readout'), spot ? [
      ['RMS spot radius', size(spot.rmsRadius)],
      ['RMS at best focus', size(spot.bestFocusRms)],
      ['Best focus shift', size(spot.bestFocusShift)],
      ['Edge-ray miss', size(spot.peakRadius)],
      seidel && ['3rd-order estimate', size(Math.abs(seidel.predictedTransverseAberration))],
      color !== null && ['Color shift, F \u2212 C', size(color)],
    ] : []);

    $('ray-fan-figure').hidden = !fan;
    $('lsa-figure').hidden = !(fan && fan.onAxis);
    if (fan) Render.drawRayFanPlot($('ray-fan-canvas'), fan, seidel);
    if (fan && fan.onAxis) Render.drawLSAPlot($('lsa-canvas'), fan);

    const radius = (r) => (r === 0 ? 'flat' : r.toFixed(0));
    const n = Optics.lensIndexAt(el, Optics.referenceWavelength(bench.source)).toFixed(4);
    $('rx-body').replaceChildren(...[
      ['1, left', radius(el.r1), String(tidy(el.thickness)), Optics.glassLabel(el.glass).split(' (')[0], n],
      ['2, right', radius(el.r2), '', 'air', '1.0000'],
    ].map((cells) => {
      const row = document.createElement('tr');
      row.append(...cells.map((text) => Object.assign(document.createElement('td'), { textContent: text })));
      return row;
    }));
  }

  // ---------- adding and removing ----------

  function addElement(kind, props) {
    const el = Scene.createElement(kind, props);
    const middle = toWorld({ x: view.width * 0.55, y: view.height / 2 });
    const top = toWorld({ x: 0, y: 0 }).y, bottom = toWorld({ x: 0, y: view.height }).y;
    el.center = { x: Math.round(middle.x), y: bench.axisY > top && bench.axisY < bottom ? bench.axisY : middle.y };
    while (bench.elements.some((other) => Math.abs(other.center.x - el.center.x) < 45 && Math.abs(other.center.y - el.center.y) < 60)) {
      el.center.x += 50;
    }
    if (kind === 'prism') Scene.centerPrismOnBeam(el, el.center);
    bench.elements.push(el);
    selected = { type: 'element', ref: el };
    changed();
  }

  function deleteSelected() {
    const el = selectedElement();
    if (!el) return;
    bench.elements = bench.elements.filter((other) => other !== el);
    selected = null;
    changed();
  }

  for (const kind of ['lens', 'mirror', 'prism']) $(`add-${kind}`).addEventListener('click', () => addElement(kind));
  $('delete-selected').addEventListener('click', deleteSelected);
  $('duplicate-selected').addEventListener('click', () => {
    const el = selectedElement();
    if (!el) return;
    const copy = { ...el, center: { x: el.center.x + 50, y: el.center.y } };
    bench.elements.push(copy);
    selected = { type: 'element', ref: copy };
    changed();
  });
  $('fit-view').addEventListener('click', fitView);
  $('zoom-in').addEventListener('click', () => zoomCenter(ZOOM_STEP));
  $('zoom-out').addEventListener('click', () => zoomCenter(1 / ZOOM_STEP));

  // ---------- undo / redo ----------
  // Snapshots are taken once a change settles, so a whole drag is one step.

  const HISTORY_LIMIT = 100;
  let history = [];
  let position = -1;
  let historyTimer = null;

  const snapshot = () => JSON.stringify(Scene.serialize(bench));

  function recordHistory() {
    clearTimeout(historyTimer);
    historyTimer = null;
    const now = snapshot();
    if (now === history[position]) return;
    history = [...history.slice(0, position + 1), now].slice(-HISTORY_LIMIT);
    position = history.length - 1;
    updateHistoryButtons();
  }

  function scheduleHistory() {
    clearTimeout(historyTimer);
    if (drag) return; // recorded when the drag ends
    if (snapshot() !== history[position]) $('example-select').value = '';
    historyTimer = setTimeout(recordHistory, 350);
  }

  function updateHistoryButtons() {
    $('undo').disabled = position <= 0;
    $('redo').disabled = position >= history.length - 1;
  }

  function stepHistory(step) {
    if (drag) return;
    recordHistory();
    if (!history[position + step]) return;
    position += step;
    const index = bench.elements.indexOf(selectedElement());
    Object.assign(bench, Scene.parse(JSON.parse(history[position])));
    if (index >= 0) selected = bench.elements[index] ? { type: 'element', ref: bench.elements[index] } : null;
    $('example-select').value = '';
    updateHistoryButtons();
    draw();
  }
  const undo = () => stepHistory(-1);
  const redo = () => stepHistory(1);
  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);

  // ---------- examples, saving and loading ----------

  function showScene(scene) {
    Object.assign(bench, { axisY: 0 }, scene);
    selected = null;
    fitView();
    recordHistory();
  }

  function loadExample(id) {
    const example = Scene.EXAMPLES.find((e) => e.id === id);
    showScene(example.build());
    $('example-select').value = id;
    $('example-note').textContent = example.note;
    showStatus('');
  }

  for (const { id, name } of Scene.EXAMPLES) $('example-select').add(new Option(name, id));
  $('example-select').addEventListener('change', (evt) => loadExample(evt.target.value));

  function showStatus(message, isError = false) {
    $('scene-io-status').textContent = message;
    $('scene-io-status').classList.toggle('error', isError);
  }

  $('save-scene').addEventListener('click', () => {
    const json = JSON.stringify(Scene.serialize(bench), null, 2);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: 'optical-bench-scene.json' });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showStatus('Scene saved to your downloads.');
  });

  $('load-scene').addEventListener('click', () => $('load-scene-file').click());
  $('load-scene-file').addEventListener('change', async (evt) => {
    const file = evt.target.files[0];
    evt.target.value = '';
    if (!file) return;
    try {
      let data;
      try { data = JSON.parse(await file.text()); } catch { throw new Error('That file isn\u2019t valid JSON.'); }
      showScene(Scene.parse(data));
      $('example-select').value = '';
      $('example-note').textContent = '';
      showStatus(`Loaded ${file.name}.`);
    } catch (err) {
      showStatus(err.message, true);
    }
  });

  // ---------- start ----------

  // `?example=prism` opens straight onto one of the built-in setups.
  const requested = new URLSearchParams(window.location.search).get('example');
  loadExample(Scene.EXAMPLES.some((e) => e.id === requested) ? requested : 'imaging');
  // Text on the canvas is measured in the web font, so redraw once it arrives.
  if (document.fonts) document.fonts.ready.then(draw);

  // A handle for poking at the bench from the browser console.
  window.Bench = { state: bench, view, draw, fitView, loadExample };
})();
