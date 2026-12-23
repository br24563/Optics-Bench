// scene.test.js -- loading, validating and migrating scenes, and the examples.

const test = require('node:test');
const assert = require('node:assert/strict');
const { Optics, Scene } = require('./load.js');

const plain = (v) => JSON.parse(JSON.stringify(v));

test('a scene survives save and load unchanged', () => {
  for (const example of Scene.EXAMPLES) {
    const scene = { ...example.build(), axisY: 12 };
    const saved = plain(Scene.serialize(scene));
    assert.deepEqual(plain(Scene.serialize(Scene.parse(saved))), saved, example.id);
  }
});

test('malformed files are refused with a readable message', () => {
  const source = plain(Scene.createSource());
  for (const bad of [
    null, [], {}, { source: null, elements: [] }, { source, elements: 'x' },
    { source, elements: [{ kind: 'laser' }] }, { source, elements: [null] },
    { source, elements: [{ kind: 'constructor', center: { x: 0, y: 0 } }] },
    { source, elements: [{ kind: 'lens' }] }, { source, elements: [{ kind: 'lens', center: { x: 'a', y: 0 } }] },
    { formatVersion: 99, source, elements: [] },
  ]) {
    assert.throws(() => Scene.parse(bad), (e) => e.message.length > 10 && !/undefined|null/.test(e.message));
  }
});

test('bad individual values fall back to defaults or are clamped', () => {
  const { elements, source } = Scene.parse({
    formatVersion: 2, source: { rayCount: 1e9, wavelength: 'red', mode: 'laser' },
    elements: [{ kind: 'lens', center: { x: 0, y: 0 }, r1: null, glass: '<img>', customA: 0, thickness: -4 }],
  });
  assert.equal(source.rayCount, 101);
  assert.equal(source.wavelength, 633);
  assert.equal(source.mode, 'point');
  assert.equal(elements[0].r1, 150);
  assert.equal(elements[0].glass, 'n-bk7');
  assert.equal(elements[0].customA, 1);
  assert.equal(elements[0].thickness, 1);
});

test('version 1 scenes: a prism keeps its apex in place and curved mirrors face the light', () => {
  const { elements } = Scene.parse({
    formatVersion: 1, source: { position: { x: 0, y: 0 } },
    elements: [
      { kind: 'prism', center: { x: 300, y: 50 }, angle: 0.4, apexAngle: 60, height: 100, glass: 'crown' },
      { kind: 'mirror', center: { x: 400, y: 0 }, angle: 0, height: 100, surface: 'concave', radius: 200 },
    ],
  });
  const { apex } = Optics.buildPrismFaces(elements[0]);
  assert.ok(Math.hypot(apex.x - 300, apex.y - 50) < 1e-9);
  assert.ok(Math.cos(elements[1].angle) < -0.999, 'front now faces the source');
});

const lastOf = (list) => list[list.length - 1];
const build = (id) => Scene.EXAMPLES.find((e) => e.id === id).build();

test('example: both telescopes put out collimated light', () => {
  for (const id of ['kepler', 'expander']) {
    const { source, elements } = build(id);
    const stages = Optics.traceCentralPair(source, elements);
    assert.equal(stages.length, 3, id);
    assert.equal(lastOf(stages).focus, null, id);
  }
});

test('example: the default prism sits at minimum deviation and disperses the beam', () => {
  const { source, elements } = build('prism');
  const directionAt = (wl) => {
    const last = lastOf(Optics.traceCentralPair(source, elements, wl));
    assert.equal(last.after, elements[0]);
    return Math.atan2(last.dir.y, last.dir.x) * (180 / Math.PI);
  };
  assert.ok(Math.abs(Math.abs(directionAt(Optics.LINE_D)) - Optics.minimumDeviation(elements[0], Optics.LINE_D)) < 0.01);
  assert.ok(Math.abs(directionAt(420) - directionAt(660)) > 4);
});

test('example: the doublet cuts axial color at least tenfold compared with a BK7 singlet of the same power', () => {
  const { source, elements } = build('achromat');
  const focusAt = (els, wl) => {
    const last = lastOf(Optics.traceCentralPair(source, els, wl));
    return last.origin.x + last.dir.x * last.focus;
  };
  const color = (els) => Math.abs(focusAt(els, Optics.LINE_F) - focusAt(els, Optics.LINE_C));
  const singlet = [Scene.createElement('lens', { model: 'realistic', r1: 310, r2: -310, thickness: 14, center: { x: 140, y: 0 } })];
  assert.ok(color(elements) < color(singlet) / 10, `${color(elements)} vs ${color(singlet)}`);
});

test('example: the retroreflecting prism returns every ray antiparallel', () => {
  const { source, elements } = build('retro');
  for (const dy of [-20, 0, 20]) {
    const { segments } = Optics.traceRayDetailed({ x: 0, y: source.position.y + dy }, { x: 1, y: 0 }, elements, null, 532);
    assert.ok(lastOf(segments).dir.x < -0.999999);
  }
});

test('every example lights all of its elements', () => {
  for (const example of Scene.EXAMPLES) {
    const { source, elements } = example.build();
    const seen = new Set(Optics.traceCentralPair(source, elements).map((s) => s.after));
    for (const el of elements) assert.ok(seen.has(el), `${example.id}: ${el.kind} missed`);
  }
});
