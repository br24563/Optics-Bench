// regressions.test.js
//
// Each test here pins down a specific defect found while auditing the bench.
// Expected values come from closed-form geometric optics, not from the code.

const test = require('node:test');
const assert = require('node:assert/strict');
const { Optics } = require('./load.js');

const RAD = Math.PI / 180;
const VIEW = { minX: -2000, minY: -2000, maxX: 2000, maxY: 2000 };

function approx(actual, expected, eps, msg) {
  assert.ok(Math.abs(actual - expected) <= eps, `${msg || 'value'}: got ${actual}, expected ${expected} ± ${eps}`);
}
function lens(overrides) {
  return {
    kind: 'lens', model: 'realistic', center: { x: 0, y: 0 }, angle: 0, height: 60,
    focalLength: 100, glass: 'n-bk7', r1: 150, r2: -150, thickness: 30, ...overrides,
  };
}
function lastSegment(origin, dir, elements, wavelength) {
  const { segments } = Optics.traceRayDetailed(origin, dir, elements, VIEW, wavelength);
  return segments[segments.length - 1];
}
const axisCrossing = (seg) => seg.origin.x - (seg.origin.y * seg.dir.x) / seg.dir.y;

// ---------- viewport ----------

test('a ray that starts off-screen is drawn across the view, not stopped at its near edge', () => {
  const view = { minX: 0, minY: 0, maxX: 1000, maxY: 600 };
  const points = Optics.traceRay({ x: -200, y: 300 }, { x: 1, y: 0 }, [], view);
  approx(points[points.length - 1].x, 1000, 1e-6);
});

// ---------- prism ----------

test('prism: the angle between the two refracting faces is the stated apex angle', () => {
  for (const apexAngle of [20, 45, 60, 90]) {
    const f = Optics.buildPrismFaces({ center: { x: 5, y: -3 }, angle: 0.3, apexAngle, height: 120 });
    const u = Optics.normalize(Optics.sub(f.face1.b, f.apex));
    const v = Optics.normalize(Optics.sub(f.face2.b, f.apex));
    approx(Math.acos(Optics.dot(u, v)) / RAD, apexAngle, 1e-6);
  }
});

test('prism: a ray at minimum deviation is turned by 2 asin(n sin(A/2)) - A', () => {
  const prism = { kind: 'prism', center: { x: 0, y: 0 }, angle: -Math.PI / 2, apexAngle: 60, height: 200, glass: 'n-bk7' };
  const n = Optics.prismIndexAt(prism, 587.56);
  const incidence = Math.asin(n * Math.sin(30 * RAD));
  // Apex up: the left face's outward normal is 30 deg above horizontal, so
  // the symmetric ray climbs at (incidence - 30 deg).
  const climb = incidence - 30 * RAD;
  const dir = { x: Math.cos(climb), y: -Math.sin(climb) };
  const out = lastSegment(Optics.scale(dir, -300), dir, [prism], 587.56).dir;
  const deviation = Math.acos(Optics.dot(dir, out)) / RAD;
  approx(deviation, 2 * (incidence / RAD) - 60, 0.02);
  approx(Optics.minimumDeviation(prism, 587.56), 2 * (incidence / RAD) - 60, 1e-9);
});

test('prism: a 45-90-45 prism retroreflects by two total internal reflections', () => {
  const prism = { kind: 'prism', center: { x: 0, y: 0 }, angle: 0, apexAngle: 90, height: 200, glass: 'n-bk7' };
  const seg = lastSegment({ x: -400, y: -40 }, { x: 1, y: 0 }, [prism]);
  approx(seg.dir.x, -1, 1e-9);
  approx(seg.dir.y, 0, 1e-9);
  approx(seg.origin.y, 40, 1e-9, 'mirrored about the apex');
});

// ---------- thick lens ----------

test('thick lens: focal length and image distance match an exact near-axis trace', () => {
  const thick = lens({ r1: 60, r2: -60, thickness: 40, height: 40 });
  const n = Optics.lensIndexAt(thick, 550);
  const invF = (n - 1) * (2 / 60 - ((n - 1) * 40) / (n * 60 * 60));
  approx(Optics.effectiveFocalLength(thick, 550), 1 / invF, 1e-9);

  const source = { mode: 'point', position: { x: -200, y: 0 }, angle: 0, wavelength: 550 };
  const info = Optics.computeImageInfo(source, thick);
  const seg = lastSegment(source.position, Optics.normalize({ x: 200, y: 0.01 }), [thick], 550);
  approx(info.imagePoint.x, axisCrossing(seg), 1e-3);
});

test('thick lens: every sensible shape images where its paraxial rays really go', () => {
  for (const [r1, r2] of [[80, 0], [0, -80], [60, 200], [-90, -50], [120, -70]]) {
    const l = lens({ r1, r2, thickness: 20, height: 40 });
    const source = { mode: 'point', position: { x: -900, y: 0 }, angle: 0, wavelength: 550 };
    const info = Optics.computeImageInfo(source, l);
    const seg = lastSegment(source.position, Optics.normalize({ x: 900, y: 0.01 }), [l], 550);
    approx(info.imagePoint.x, axisCrossing(seg), 0.01, `R1=${r1} R2=${r2}`);
  }
});

test('a radius of 0 means a flat surface, as in lens-design software', () => {
  const plano = lens({ r1: 100, r2: 0 });
  const n = Optics.lensIndexAt(plano, 550);
  approx(Optics.effectiveFocalLength(plano, 550), 100 / (n - 1), 1e-9);
  assert.equal(Optics.lensShapeName(plano), 'plano-convex');
  assert.equal(Optics.effectiveFocalLength(lens({ r1: 0, r2: 0 }), 550), Infinity);
});

test('a lens is never traced past the height where its two surfaces would cross', () => {
  const thin = lens({ height: 200, thickness: 10 }); // sag reaches 5mm per side near h = 38
  const semi = Optics.lensSemiAperture(thin);
  assert.ok(semi > 30 && semi < 38.41, `semi-aperture ${semi}`);
  const { segments } = Optics.traceRayDetailed({ x: -300, y: 60 }, { x: 1, y: 0 }, [thin], VIEW);
  assert.equal(segments.length, 1, 'a ray above the real glass must miss it');
});

test('light entering the ground edge of a lens is absorbed, not passed through', () => {
  const { absorbed } = Optics.traceRayDetailed({ x: 0, y: -100 }, { x: 0, y: 1 }, [lens()], VIEW);
  assert.equal(absorbed, true);
});

// ---------- image position ----------

test('an off-axis object forms its image at height m*h, not on the axis', () => {
  const ideal = lens({ model: 'ideal', focalLength: 100, height: 100 });
  const info = Optics.computeImageInfo({ mode: 'point', position: { x: -300, y: 20 }, angle: 0, wavelength: 550 }, ideal);
  approx(info.imagePoint.x, 150, 1e-9);
  approx(info.imagePoint.y, -10, 1e-9);
});

test('an off-axis thick-lens image lands where the traced chief ray bundle converges', () => {
  const l = lens({ height: 40 });
  const source = { mode: 'point', position: { x: -500, y: 3 }, angle: 0, wavelength: 550 };
  const info = Optics.computeImageInfo(source, l);
  const a = lastSegment(source.position, Optics.normalize({ x: 500, y: -3 }), [l], 550);
  const y = a.origin.y + ((info.imagePoint.x - a.origin.x) * a.dir.y) / a.dir.x;
  approx(info.imagePoint.y, y, 0.01);
});

test('light travelling right-to-left is analyzed the same as left-to-right', () => {
  const l = lens({ r1: 90, r2: -200 });
  const flipped = lens({ r1: 200, r2: -90 });
  const forward = Optics.computeSpotDiagram(flipped, { mode: 'parallel', angle: 0, wavelength: 550 });
  const reverse = Optics.computeSpotDiagram(l, { mode: 'parallel', angle: 180, wavelength: 550 });
  assert.ok(reverse, 'must not silently return null');
  approx(reverse.rmsRadius, forward.rmsRadius, 1e-9);
});

test('a tilted beam is analyzed about its chief ray instead of being rejected', () => {
  const l = lens({ height: 20 });
  const fan = Optics.traceAberrationFan(l, { mode: 'parallel', angle: 5, wavelength: 550 });
  assert.ok(fan && fan.onAxis === false);
  const chief = fan.samples.find((s) => s.pupilFraction === 0);
  approx(chief.transverseAberration, 0, 1e-9);
});

test('RMS spot radius weights rays by the pupil area they stand for', () => {
  // Pure 3rd-order aberration e = a p^3 over a round pupil: RMS = a/2.
  const spot = Optics.computeSpotDiagram(lens({ height: 8 }), { mode: 'parallel', angle: 0, wavelength: 550 }, 401);
  approx(spot.rmsRadius / spot.peakRadius, 0.5, 0.01);
});

test('3rd-order marginal aberration is compared with the exact trace at the same ray height', () => {
  const l = lens({ height: 20 });
  const source = { mode: 'parallel', angle: 0, wavelength: 550 };
  const seidel = Optics.computeSeidelSpherical(l, source);
  const spot = Optics.computeSpotDiagram(l, source);
  approx(Math.abs(seidel.predictedTransverseAberration) / spot.peakRadius, 1, 0.03);
  assert.ok(seidel.SI > 0, 'undercorrected spherical aberration has positive S_I in the Welford convention');
});

// ---------- mirrors ----------

function mirror(overrides) {
  // Reflecting side faces -x.
  return { kind: 'mirror', center: { x: 0, y: 0 }, angle: Math.PI, height: 180, surface: 'concave', radius: 200, ...overrides };
}
function mirrorFocus(m, h) {
  return -axisCrossing(lastSegment({ x: -900, y: h }, { x: 1, y: 0 }, [m]));
}

test('spherical mirror: paraxial focus at R/2, marginal focus at R - R/(2 cos(theta))', () => {
  approx(mirrorFocus(mirror(), 0.01), 100, 1e-3);
  const theta = Math.asin(80 / 200);
  approx(mirrorFocus(mirror(), 80), 200 - 200 / (2 * Math.cos(theta)), 1e-9);
});

test('parabolic mirror: every collimated ray crosses at exactly R/2', () => {
  for (const h of [1, 30, 60, 85]) approx(mirrorFocus(mirror({ surface: 'parabolic' }), h), 100, 1e-9);
});

test('a convex mirror, or the back of a concave one, diverges light', () => {
  approx(mirrorFocus(mirror({ surface: 'convex' }), 0.01), -100, 1e-3);
  approx(mirrorFocus(mirror({ angle: 0 }), 0.01), -100, 1e-3);
});

// ---------- systems of elements ----------

test('elements in near-contact are all hit', () => {
  const a = lens({ model: 'ideal', focalLength: 100 });
  const b = lens({ model: 'ideal', focalLength: 100, center: { x: 0.2, y: 0 } });
  const { segments } = Optics.traceRayDetailed({ x: -50, y: 10 }, { x: 1, y: 0 }, [a, b], VIEW);
  assert.equal(segments.length, 3);
});

test('a second lens is given the image formed by the first as its object', () => {
  const first = lens({ model: 'ideal', focalLength: 100 });
  const second = lens({ model: 'ideal', focalLength: 50, center: { x: 200, y: 0 } });
  const source = { mode: 'parallel', position: { x: -100, y: 0 }, angle: 0, wavelength: 550 };
  const seen = Optics.effectiveSourceFor(second, source, [first, second]);
  assert.equal(seen.via, 1);
  const info = Optics.computeImageInfo(seen, second);
  approx(info.objectDistance, 100, 1e-3);
  approx(info.imagePoint.x, 300, 1e-3);
});

test('a converging beam gives a virtual object with a negative object distance', () => {
  const first = lens({ model: 'ideal', focalLength: 100 });
  const second = lens({ model: 'ideal', focalLength: 100, center: { x: 50, y: 0 } });
  const source = { mode: 'parallel', position: { x: -100, y: 0 }, angle: 0, wavelength: 550 };
  const info = Optics.computeImageInfo(Optics.effectiveSourceFor(second, source, [first, second]), second);
  approx(info.objectDistance, -50, 1e-3);
  approx(info.imageDistance, 100 / 3, 1e-3);
  assert.equal(info.real, true);
});

test('real foci are found along a folded path', () => {
  const l = lens({ model: 'ideal', focalLength: 200 });
  const fold = { kind: 'mirror', center: { x: 120, y: 0 }, angle: 0.75 * Math.PI, height: 100, surface: 'flat', radius: 200 };
  const source = { mode: 'parallel', position: { x: -100, y: 0 }, angle: 0, wavelength: 550 };
  const foci = Optics.findFoci(Optics.traceCentralPair(source, [l, fold]));
  assert.equal(foci.length, 1);
  approx(foci[0].point.x, 120, 1e-3);
  approx(Math.abs(foci[0].point.y), 80, 1e-3);
});

// ---------- glass data ----------

test('demo glasses really have the n_d their labels state', () => {
  approx(Optics.glassIndexAt('crown', 587.56), 1.517, 1e-3);
  approx(Optics.glassIndexAt('flint', 587.56), 1.620, 1e-3);
});

test('Abbe numbers match the catalog to 0.1', () => {
  const published = { 'n-bk7': 64.17, 'n-bak4': 55.98, 'n-sf11': 25.68, 'n-sf6': 25.36, 'fused-silica': 67.82 };
  for (const [glass, vd] of Object.entries(published)) approx(Optics.abbeNumber(glass), vd, 0.05, glass);
});

test('tilted ideal lens: the traced bundle still converges at the computed image point', () => {
  const l = lens({ model: 'ideal', focalLength: 140, angle: -0.6, center: { x: 350, y: 0 } });
  const source = { mode: 'point', position: { x: 0, y: 0 }, angle: 0, wavelength: 550 };
  const info = Optics.computeImageInfo(source, l);
  const [focus] = Optics.findFoci(Optics.traceCentralPair(source, [l]));
  approx(focus.point.x, info.imagePoint.x, 0.01);
  approx(focus.point.y, info.imagePoint.y, 0.01);
});
