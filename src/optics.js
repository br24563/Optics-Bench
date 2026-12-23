// optics.js
// Pure physics + math. Nothing in this file touches the DOM or canvas.
//
// Elements supported:
//   lens   (model: 'ideal'     -> thin-lens graphical construction)
//          (model: 'realistic' -> exact Snell's law through a solid glass body)
//   mirror (surface: 'flat' | 'concave' | 'convex' | 'parabolic')
//          exact reflection off the true curved surface
//   prism  (exact Snell's law through a solid glass triangle, with dispersion)
//
// World coordinates follow the canvas: x to the right, y DOWN, 1 unit = 1mm.
// Element angles are therefore clockwise-positive on screen; the control
// panel converts to the usual counter-clockwise convention for display.

// Hits closer than this to a ray's origin are the surface it just left.
const RAY_EPS = 1e-6;
const DEG = Math.PI / 180;

// ---------- vector helpers ----------

function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
function add(a, b) { return { x: a.x + b.x, y: a.y + b.y }; }
function scale(a, s) { return { x: a.x * s, y: a.y * s }; }
function dot(a, b) { return a.x * b.x + a.y * b.y; }
function length(a) { return Math.hypot(a.x, a.y); }

function normalize(a) {
  const len = length(a);
  return len === 0 ? { x: 0, y: 0 } : { x: a.x / len, y: a.y / len };
}

function fromAngle(angle) {
  return { x: Math.cos(angle), y: Math.sin(angle) };
}

// ---------- ray / segment / circle intersection ----------

function intersectSegment(origin, dir, p1, p2) {
  const v1 = sub(origin, p1);
  const v2 = sub(p2, p1);
  const v3 = { x: -dir.y, y: dir.x };

  const denom = dot(v2, v3);
  if (Math.abs(denom) < 1e-9) return null;

  const t1 = (v2.x * v1.y - v2.y * v1.x) / denom;
  const t2 = dot(v1, v3) / denom;

  if (t1 > RAY_EPS && t2 >= 0 && t2 <= 1) {
    return { t: t1, point: add(origin, scale(dir, t1)) };
  }
  return null;
}

// Where a ray that has left the last element should stop being drawn: the far
// edge of the view. The *farthest* crossing is the right one -- a ray whose
// origin is off-screen crosses the near edge first, on its way in.
function intersectBounds(origin, dir, minX, minY, maxX, maxY) {
  const corners = [
    { x: minX, y: minY }, { x: maxX, y: minY },
    { x: maxX, y: maxY }, { x: minX, y: maxY },
  ];
  let farthest = null;
  corners.forEach((corner, i) => {
    const hit = intersectSegment(origin, dir, corner, corners[(i + 1) % 4]);
    if (hit && (!farthest || hit.t > farthest.t)) farthest = hit;
  });
  return farthest ? farthest.point : add(origin, scale(dir, Math.max(maxX - minX, maxY - minY)));
}

// Signed distance along ray 1 at which it crosses the (infinite) line of ray
// 2, or null if the two are parallel. Negative means behind ray 1's origin.
function lineCrossing(o1, d1, o2, d2) {
  const cross = d1.x * d2.y - d1.y * d2.x;
  if (Math.abs(cross) < 1e-15) return null;
  const o = sub(o2, o1);
  return (o.x * d2.y - o.y * d2.x) / cross;
}

// ---------- reflection & refraction primitives ----------

function reflect(dir, normal) {
  const d = dot(dir, normal);
  return normalize(sub(dir, scale(normal, 2 * d)));
}

/**
 * Vector form of Snell's law, n1 sin(theta1) = n2 sin(theta2), solved
 * directly as a vector equation rather than a small-angle (paraxial)
 * approximation (see Hecht, "Optics", Ch. 4; Glassner (ed.),
 * "An Introduction to Ray Tracing"). `normal` need not be
 * pre-oriented against `dir` — this flips it automatically.
 * @param {{x:number,y:number}} dir unit incident direction
 * @param {{x:number,y:number}} normal surface normal (either orientation)
 * @param {number} n1 incident-side refractive index
 * @param {number} n2 transmitted-side refractive index
 * @returns {{x:number,y:number}|null} unit refracted direction, or null on total internal reflection
 */
function refractVector(dir, normal, n1, n2) {
  let nrm = normal;
  let cosI = -dot(nrm, dir);
  if (cosI < 0) { nrm = scale(nrm, -1); cosI = -dot(nrm, dir); }
  const eta = n1 / n2;
  const sin2t = eta * eta * (1 - cosI * cosI);
  if (sin2t > 1) return null; // total internal reflection
  const cosT = Math.sqrt(1 - sin2t);
  return normalize(add(scale(dir, eta), scale(nrm, eta * cosI - cosT)));
}

/**
 * Thin-lens graphical (ray-tracing) construction (Hecht, "Optics",
 * Sec. 5.2): the ray through the optical center is
 * undeviated, so every ray parallel to it must bend to cross the same
 * point on the focal plane. Generalized here to a lens at any
 * position/orientation and a ray at any angle, not just rays along one
 * fixed horizontal axis.
 * @param {{x:number,y:number}} point where the ray meets the lens plane
 * @param {{x:number,y:number}} dir unit incident direction
 * @param {{center:{x:number,y:number}, angle:number, focalLength:number}} lensLike
 * @returns {{x:number,y:number}} unit refracted direction
 */
function refractThinLens(point, dir, lensLike) {
  const axis = fromAngle(lensLike.angle);
  const nSigned = dot(axis, dir) >= 0 ? axis : scale(axis, -1);
  const f = lensLike.focalLength;
  const denom = dot(dir, nSigned);
  if (Math.abs(denom) < 1e-9) return dir;

  const t = f / denom;
  const target = add(lensLike.center, scale(dir, t));
  const toTarget = sub(target, point);
  const forward = dot(toTarget, nSigned) > 0 ? toTarget : scale(toTarget, -1);
  return normalize(forward);
}

// ---------- dispersion ----------
// Cauchy's equation: n(λ) = A + B/λ² (λ in micrometers). A two-term empirical
// fit to normal dispersion, accurate away from absorption bands: blue bends
// more than red because n(λ) rises toward shorter wavelengths.
//
// These two demo glasses have several times the dispersion of the real glass
// they are named after, so that color splitting is obvious at a glance. The
// strength (B) is exaggerated; A is chosen so n_d is still realistic.
const GLASS_PRESETS = {
  crown: { label: 'Demo crown (exaggerated)', A: 1.4647, B: 0.0180 },
  flint: { label: 'Demo flint (exaggerated)', A: 1.4752, B: 0.0500 },
};

/**
 * Cauchy's equation, n(λ) = A + B/λ².
 * @param {number} A Cauchy A coefficient (dimensionless)
 * @param {number} B Cauchy B coefficient (µm²)
 * @param {number} wavelengthNm wavelength in nanometers
 * @returns {number} refractive index at that wavelength
 */
function cauchyIndex(A, B, wavelengthNm) {
  const lambdaUm = wavelengthNm / 1000;
  return A + B / (lambdaUm * lambdaUm);
}

// Real optical glass catalogs (Schott, Ohara, ...) publish dispersion as a
// three-term Sellmeier equation (Sellmeier, 1871):
//   n(lambda)^2 = 1 + B1*L2/(L2-C1) + B2*L2/(L2-C2) + B3*L2/(L2-C3)
// where L2 = lambda^2 (lambda in micrometers). Coefficients are the published
// Schott catalog values, except fused silica, which is Malitson (1965).
const SELLMEIER_GLASSES = {
  'n-bk7': {
    label: 'N-BK7',
    B1: 1.03961212, B2: 0.231792344, B3: 1.01046945,
    C1: 0.00600069867, C2: 0.0200179144, C3: 103.560653,
  },
  'n-bak4': {
    label: 'N-BAK4',
    B1: 1.28834642, B2: 0.132817724, B3: 0.945395373,
    C1: 0.00779980626, C2: 0.0315631177, C3: 105.965875,
  },
  'n-sf11': {
    label: 'N-SF11',
    B1: 1.73759695, B2: 0.313747346, B3: 1.89878101,
    C1: 0.013188707, C2: 0.0623068142, C3: 155.23629,
  },
  'n-sf6': {
    label: 'N-SF6',
    B1: 1.77931763, B2: 0.338149866, B3: 2.08734474,
    C1: 0.0133714182, C2: 0.0617533621, C3: 174.01759,
  },
  'fused-silica': {
    label: 'Fused silica',
    B1: 0.696166300, B2: 0.407942600, B3: 0.897479400,
    C1: 0.00467914826, C2: 0.0135120631, C3: 97.9340025,
  },
};

// The Sellmeier dispersion equation used by real optical glass catalogs.
function sellmeierIndex(glass, wavelengthNm) {
  const lambdaUm = wavelengthNm / 1000;
  const l2 = lambdaUm * lambdaUm;
  const n2 =
    1 +
    (glass.B1 * l2) / (l2 - glass.C1) +
    (glass.B2 * l2) / (l2 - glass.C2) +
    (glass.B3 * l2) / (l2 - glass.C3);
  return Math.sqrt(n2);
}

// Dispatches to the right dispersion model for a glass key: the real
// Sellmeier catalog, the exaggerated Cauchy demo presets, or user-entered
// custom Cauchy coefficients (customA/customB, used only for 'custom').
function glassIndexAt(glassKey, wavelengthNm, customA, customB) {
  if (SELLMEIER_GLASSES[glassKey]) return sellmeierIndex(SELLMEIER_GLASSES[glassKey], wavelengthNm);
  if (glassKey === 'custom') return cauchyIndex(customA, customB, wavelengthNm);
  const preset = GLASS_PRESETS[glassKey] || GLASS_PRESETS.crown;
  return cauchyIndex(preset.A, preset.B, wavelengthNm);
}

// Display label for a glass key, checking both catalogs.
function glassLabel(glassKey) {
  if (SELLMEIER_GLASSES[glassKey]) return SELLMEIER_GLASSES[glassKey].label;
  if (glassKey === 'custom') return 'Custom glass';
  return (GLASS_PRESETS[glassKey] || GLASS_PRESETS.crown).label;
}

// Fraunhofer lines (nm) that define the standard glass-catalog numbers.
const LINE_F = 486.13, LINE_D = 587.56, LINE_C = 656.27;

// Abbe number V_d = (n_d - 1) / (n_F - n_C), the standard figure of merit for
// dispersion. High V_d = weakly dispersive (crown); low V_d = strongly (flint).
function abbeNumber(glassKey, customA, customB) {
  const nd = glassIndexAt(glassKey, LINE_D, customA, customB);
  const nF = glassIndexAt(glassKey, LINE_F, customA, customB);
  const nC = glassIndexAt(glassKey, LINE_C, customA, customB);
  const denom = nF - nC;
  return Math.abs(denom) < 1e-9 ? Infinity : (nd - 1) / denom;
}

// Rough visible-spectrum wavelength -> RGB, for coloring dispersed rays.
function wavelengthToRGB(nm) {
  let r, g, b;
  if (nm < 440) { r = -(nm - 440) / (440 - 380); g = 0; b = 1; }
  else if (nm < 490) { r = 0; g = (nm - 440) / (490 - 440); b = 1; }
  else if (nm < 510) { r = 0; g = 1; b = -(nm - 510) / (510 - 490); }
  else if (nm < 580) { r = (nm - 510) / (580 - 510); g = 1; b = 0; }
  else if (nm < 645) { r = 1; g = -(nm - 645) / (645 - 580); b = 0; }
  else { r = 1; g = 0; b = 0; }
  const gamma = 0.8;
  const scale255 = (v) => Math.round(255 * Math.pow(Math.max(0, Math.min(1, v)), gamma));
  return `rgb(${scale255(r)}, ${scale255(g)}, ${scale255(b)})`;
}

// ---------- solid glass bodies ----------
// Realistic lenses and prisms are both closed glass bodies: a list of
// boundaries, each knowing its *outward* normal. A ray refracts in, then
// keeps going until some boundary actually lets it out, reflecting internally
// whenever it meets one beyond the critical angle. Boundaries marked
// `absorbing` (the ground edge of a lens) end the ray.
//
//   { type: 'segment', a, b, normal, id, absorbing? }
//   { type: 'arc', center, radius, vertex, outward, axisPoint, tangent, semi, id }
//     where `outward` is +1 if the outward normal points away from `center`.

const MAX_INTERNAL_BOUNCES = 32;

function hitBoundary(boundary, origin, dir) {
  if (boundary.type === 'segment') {
    const hit = intersectSegment(origin, dir, boundary.a, boundary.b);
    return hit && { ...hit, normal: boundary.normal };
  }
  const hit = intersectArc(origin, dir, boundary);
  return hit && { ...hit, normal: scale(normalize(sub(hit.point, boundary.center)), boundary.outward) };
}

function hitGlassBody(boundaries, origin, dir) {
  let closest = null;
  for (const boundary of boundaries) {
    const hit = hitBoundary(boundary, origin, dir);
    if (hit && (!closest || hit.t < closest.t)) {
      closest = { ...hit, surface: boundary.id, absorbing: Boolean(boundary.absorbing) };
    }
  }
  return closest;
}

/**
 * Carries a ray from its first contact with a glass body to wherever it
 * leaves again.
 * @returns {{points:Array, exitPoint?:object, exitDir?:object, absorbed?:boolean, tir:number}}
 *   `tir` counts the total internal reflections along the way.
 */
function propagateGlassBody(boundaries, dir, firstHit, n) {
  const points = [firstHit.point];
  if (firstHit.absorbing) return { points, absorbed: true, tir: 0 };

  let hit = firstHit;
  let current = dir;
  let tir = 0;

  // If the first contact is with the inside of a face, the source itself is
  // sitting in the glass: skip straight to the exit logic.
  if (dot(dir, firstHit.normal) < 0) {
    current = refractVector(dir, firstHit.normal, 1, n);
    hit = hitGlassBody(boundaries, firstHit.point, current);
    if (hit) points.push(hit.point);
  }

  while (hit && !hit.absorbing) {
    const out = refractVector(current, hit.normal, n, 1);
    if (out) return { points, exitPoint: hit.point, exitDir: out, tir };
    if (++tir > MAX_INTERNAL_BOUNCES) break; // trapped light
    current = reflect(current, hit.normal);
    hit = hitGlassBody(boundaries, hit.point, current);
    if (hit) points.push(hit.point);
  }
  return { points, absorbed: true, tir };
}

// ---------- lens geometry ----------
// Sign convention (standard lensmaker/Cartesian convention): a surface radius
// is positive if its center of curvature lies on the outgoing side of that
// surface, so a biconvex lens is R1 > 0, R2 < 0. As in lens-design software,
// a radius of 0 is shorthand for a flat (infinite-radius) surface.

const MIN_LENS_RADIUS = 1;
const MIN_EDGE_THICKNESS = 0.5; // mm of glass left at the rim
const MAX_ARC_FRACTION = 0.98;  // a surface stops just short of a full hemisphere

function surfaceCurvature(radius) {
  if (!radius || !isFinite(radius)) return 0;
  return 1 / (Math.sign(radius) * Math.max(MIN_LENS_RADIUS, Math.abs(radius)));
}

// Axial distance from a surface's vertex to the surface at height h.
function surfaceSag(curvature, h) {
  return (curvature * h * h) / (1 + Math.sqrt(Math.max(0, 1 - curvature * curvature * h * h)));
}

/**
 * Half-height of the glass that can really exist for this prescription: the
 * requested aperture, cut down if the two surfaces would meet (leaving no edge)
 * or curl past a hemisphere first. Drawing and ray tracing both use this, so
 * what you see is exactly what the rays hit.
 */
function lensSemiAperture(lens) {
  if (lens.model !== 'realistic') return lens.height / 2;
  const c1 = surfaceCurvature(lens.r1), c2 = surfaceCurvature(lens.r2);
  const limit = Math.min(
    lens.height / 2,
    c1 ? MAX_ARC_FRACTION / Math.abs(c1) : Infinity,
    c2 ? MAX_ARC_FRACTION / Math.abs(c2) : Infinity
  );
  const edge = (h) => lens.thickness + surfaceSag(c2, h) - surfaceSag(c1, h);
  if (edge(limit) >= MIN_EDGE_THICKNESS) return limit;
  let lo = 0, hi = limit;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (edge(mid) >= MIN_EDGE_THICKNESS) lo = mid;
    else hi = mid;
  }
  return lo;
}

function buildLensSurfaces(lens) {
  const axis = fromAngle(lens.angle);
  const tangent = { x: -axis.y, y: axis.x };
  const semi = lensSemiAperture(lens);
  const half = lens.thickness / 2;
  const at = (z, h) => add(lens.center, add(scale(axis, z), scale(tangent, h)));

  const surface = (id, radius, vertexZ, side) => {
    const c = surfaceCurvature(radius);
    const edgeZ = vertexZ + surfaceSag(c, semi);
    const vertex = at(vertexZ, 0);
    const low = at(edgeZ, -semi), high = at(edgeZ, semi);
    if (c === 0) return { type: 'segment', id, a: low, b: high, normal: scale(axis, side), vertex, low, high };
    return {
      type: 'arc', id, vertex, low, high,
      center: at(vertexZ + 1 / c, 0), radius: Math.abs(1 / c),
      // The vertex lies on the `-sign(c)` side of the center of curvature.
      outward: -Math.sign(c) * side,
      axisPoint: lens.center, tangent, semi,
    };
  };

  const front = surface('front', lens.r1, -half, -1);
  const back = surface('back', lens.r2, half, 1);
  const rim = (id, a, b, sign) => ({ type: 'segment', id, a, b, normal: scale(tangent, sign), absorbing: true });
  return {
    axis, tangent, semi, front, back,
    boundaries: [front, back, rim('rim', front.high, back.high, 1), rim('rim', front.low, back.low, -1)],
  };
}

// Rays x wavelengths x elements adds up, so a lens's geometry is rebuilt only
// when one of the numbers that define it has changed.
const lensSurfaceCache = new WeakMap();
function lensSurfaces(lens) {
  const key = [lens.center.x, lens.center.y, lens.angle, lens.height, lens.r1, lens.r2, lens.thickness];
  const cached = lensSurfaceCache.get(lens);
  if (cached && cached.key.every((v, i) => v === key[i])) return cached.surfaces;
  const surfaces = buildLensSurfaces(lens);
  lensSurfaceCache.set(lens, { key, surfaces });
  return surfaces;
}

function intersectArc(origin, dir, arc) {
  const oc = sub(origin, arc.center);
  const b = dot(dir, oc);
  const disc = b * b - (dot(oc, oc) - arc.radius * arc.radius);
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const vertexDir = sub(arc.vertex, arc.center);
  // Only the cap around the vertex is real: the rest of the sphere passes
  // through empty space, often right where the source is.
  for (const t of [-b - root, -b + root]) {
    if (t <= RAY_EPS) continue;
    const point = add(origin, scale(dir, t));
    if (dot(sub(point, arc.center), vertexDir) <= 0) continue;
    if (Math.abs(dot(sub(point, arc.axisPoint), arc.tangent)) > arc.semi + 1e-9) continue;
    return { t, point };
  }
  return null;
}

function lensIndexAt(lens, wavelengthNm) {
  return glassIndexAt(lens.glass, wavelengthNm, lens.customA, lens.customB);
}

function lensShapeName(lens) {
  const c1 = surfaceCurvature(lens.r1), c2 = -surfaceCurvature(lens.r2); // > 0 = bulges outward
  if (!c1 && !c2) return 'flat window';
  if (!c1 || !c2) return c1 + c2 > 0 ? 'plano-convex' : 'plano-concave';
  if (c1 > 0 && c2 > 0) return 'biconvex';
  if (c1 < 0 && c2 < 0) return 'biconcave';
  return 'meniscus';
}

/**
 * Focal length and principal planes. For a realistic lens this is the full
 * thick-lens result (Hecht, "Optics", Sec. 6.1),
 *   1/f = (n-1) [1/R1 - 1/R2 + (n-1) d / (n R1 R2)],
 * with the principal planes H, H' measured along the lens axis from its
 * center. Object and image distances are only correct measured from those
 * planes, not from the middle of the glass.
 * @returns {{f:number, H:number, Hp:number}}
 */
function cardinalPoints(lens, wavelengthNm) {
  if (lens.model !== 'realistic') return { f: lens.focalLength, H: 0, Hp: 0 };
  const n = lensIndexAt(lens, wavelengthNm || LINE_D);
  const d = lens.thickness || 0;
  const front = (n - 1) * surfaceCurvature(lens.r1);
  const back = (1 - n) * surfaceCurvature(lens.r2);
  const power = front + back - (front * back * d) / n;
  if (Math.abs(power) < 1e-9) return { f: Infinity, H: 0, Hp: 0 };
  const f = 1 / power;
  return { f, H: -d / 2 + (f * back * d) / n, Hp: d / 2 - (f * front * d) / n };
}

function effectiveFocalLength(lens, wavelengthNm) {
  return cardinalPoints(lens, wavelengthNm).f;
}

// The same physical lens described with its axis pointing along the light, so
// "front" is always the side the light enters. Without this, a beam arriving
// from the right would be analyzed against the wrong surface order.
function orientLens(lens, beamDir) {
  if (dot(fromAngle(lens.angle), beamDir) >= 0) return lens;
  return { ...lens, angle: lens.angle + Math.PI, r1: -lens.r2, r2: -lens.r1 };
}

// ---------- prism geometry ----------
// `center` is the triangle's centroid; `angle` is the direction from the base
// toward the apex; `height` is the length of each refracting face.

function prismAltitude(prism) {
  return prism.height * Math.cos((prism.apexAngle * DEG) / 2);
}

function buildPrismFaces(prism) {
  const half = (prism.apexAngle * DEG) / 2;
  const axis = fromAngle(prism.angle);
  const perp = { x: -axis.y, y: axis.x };
  const apex = add(prism.center, scale(axis, (2 / 3) * prismAltitude(prism)));
  const corner = (side) =>
    add(apex, add(scale(axis, -prism.height * Math.cos(half)), scale(perp, side * prism.height * Math.sin(half))));
  const outward = (side) => add(scale(axis, Math.sin(half)), scale(perp, side * Math.cos(half)));

  const corner1 = corner(1), corner2 = corner(-1);
  return {
    apex,
    face1: { type: 'segment', id: 'face1', a: apex, b: corner1, normal: outward(1) },
    face2: { type: 'segment', id: 'face2', a: apex, b: corner2, normal: outward(-1) },
    face3: { type: 'segment', id: 'base', a: corner1, b: corner2, normal: scale(axis, -1) },
  };
}

function prismBoundaries(prism) {
  const { face1, face2, face3 } = buildPrismFaces(prism);
  return [face1, face2, face3];
}

function prismIndexAt(prism, wavelengthNm) {
  return glassIndexAt(prism.glass, wavelengthNm, prism.customA, prism.customB);
}

// Smallest angle a prism can turn light by, 2 asin(n sin(A/2)) - A, in
// degrees. Null when no ray can get through both faces at all.
function minimumDeviation(prism, wavelengthNm) {
  const s = prismIndexAt(prism, wavelengthNm) * Math.sin((prism.apexAngle * DEG) / 2);
  return s > 1 ? null : (2 * Math.asin(s)) / DEG - prism.apexAngle;
}

// ---------- mirrors ----------
// `angle` is the direction the reflecting side faces; `center` is the middle
// of the surface. Both sides reflect, like a thin polished shell, so the back
// of a concave mirror behaves as a convex one.

function mirrorSemiAperture(mirror) {
  const half = mirror.height / 2;
  if (mirror.surface === 'concave' || mirror.surface === 'convex') {
    return Math.min(half, MAX_ARC_FRACTION * mirror.radius);
  }
  return half;
}

// Focal length for light arriving on the front: R/2, negative for convex.
function mirrorFocalLength(mirror) {
  if (mirror.surface === 'flat') return Infinity;
  return (mirror.surface === 'convex' ? -1 : 1) * (mirror.radius / 2);
}

function hitMirror(mirror, origin, dir) {
  const axis = fromAngle(mirror.angle);
  const tangent = { x: -axis.y, y: axis.x };
  const semi = mirrorSemiAperture(mirror);

  if (mirror.surface === 'flat') {
    const half = scale(tangent, semi);
    const hit = intersectSegment(origin, dir, sub(mirror.center, half), add(mirror.center, half));
    return hit && { ...hit, normal: axis };
  }

  if (mirror.surface === 'parabolic') {
    // Height z = h^2 / 2R above the vertex: solve for the ray in local (z, h).
    const o = sub(origin, mirror.center);
    const oz = dot(o, axis), oh = dot(o, tangent), dz = dot(dir, axis), dh = dot(dir, tangent);
    const a = dh * dh, b = 2 * (oh * dh - mirror.radius * dz), c = oh * oh - 2 * mirror.radius * oz;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    // This form stays accurate as a -> 0 (rays along the axis).
    const q = -(b + (b < 0 ? -1 : 1) * Math.sqrt(disc)) / 2;
    const roots = [q / a, c / q].filter((t) => isFinite(t) && t > RAY_EPS).sort((t1, t2) => t1 - t2);
    for (const t of roots) {
      const h = oh + t * dh;
      if (Math.abs(h) > semi) continue;
      const normal = normalize(sub(axis, scale(tangent, h / mirror.radius)));
      return { t, point: add(origin, scale(dir, t)), normal };
    }
    return null;
  }

  const towardCenter = mirror.surface === 'concave' ? 1 : -1;
  const center = add(mirror.center, scale(axis, towardCenter * mirror.radius));
  const hit = intersectArc(origin, dir, {
    center, radius: mirror.radius, vertex: mirror.center, axisPoint: mirror.center, tangent, semi,
  });
  return hit && { ...hit, normal: normalize(sub(hit.point, center)) };
}

// ---------- unified element dispatch ----------

function findElementHit(el, origin, dir) {
  if (el.kind === 'prism') return hitGlassBody(prismBoundaries(el), origin, dir);
  if (el.kind === 'mirror') return hitMirror(el, origin, dir);
  if (el.model === 'realistic') return hitGlassBody(lensSurfaces(el).boundaries, origin, dir);
  const half = scale({ x: -Math.sin(el.angle), y: Math.cos(el.angle) }, el.height / 2);
  return intersectSegment(origin, dir, sub(el.center, half), add(el.center, half));
}

function propagateElement(el, origin, dir, hit, wavelengthNm) {
  if (el.kind === 'prism') {
    return propagateGlassBody(prismBoundaries(el), dir, hit, prismIndexAt(el, wavelengthNm));
  }
  if (el.kind === 'mirror') {
    return { points: [hit.point], exitPoint: hit.point, exitDir: reflect(dir, hit.normal), tir: 0 };
  }
  if (el.model === 'realistic') {
    return propagateGlassBody(lensSurfaces(el).boundaries, dir, hit, lensIndexAt(el, wavelengthNm));
  }
  return { points: [hit.point], exitPoint: hit.point, exitDir: refractThinLens(hit.point, dir, el), tir: 0 };
}

/**
 * Points along an element's true outline, for drawing and for click testing.
 * @returns {{points:Array<{x:number,y:number}>, closed:boolean}}
 */
function elementOutline(el) {
  const STEPS = 32;
  const axis = fromAngle(el.angle);
  const tangent = { x: -axis.y, y: axis.x };
  const at = (z, h) => add(el.center, add(scale(axis, z), scale(tangent, h)));
  const profile = (semi, zOf) =>
    Array.from({ length: STEPS + 1 }, (_, i) => {
      const h = semi * ((2 * i) / STEPS - 1);
      return at(zOf(h), h);
    });

  if (el.kind === 'prism') {
    const { apex, face1, face2 } = buildPrismFaces(el);
    return { points: [apex, face1.b, face2.b], closed: true };
  }
  if (el.kind === 'mirror') {
    const c = el.surface === 'flat' ? 0 : (el.surface === 'convex' ? -1 : 1) / el.radius;
    const zOf = el.surface === 'parabolic' ? (h) => (c * h * h) / 2 : (h) => surfaceSag(c, h);
    return { points: profile(mirrorSemiAperture(el), zOf), closed: false };
  }
  if (el.model !== 'realistic') return { points: [at(0, -el.height / 2), at(0, el.height / 2)], closed: false };

  const semi = lensSemiAperture(el), half = el.thickness / 2;
  const c1 = surfaceCurvature(el.r1), c2 = surfaceCurvature(el.r2);
  const front = profile(semi, (h) => surfaceSag(c1, h) - half);
  const back = profile(semi, (h) => surfaceSag(c2, h) + half);
  return { points: [...front, ...back.reverse()], closed: true };
}

// ---------- full ray trace through a scene ----------

/**
 * Traces one ray through every element it meets.
 * @returns {{points:Array, segments:Array, absorbed:boolean}} `points` is the
 *   polyline to draw. `segments` holds the straight runs *between* elements:
 *   {origin, dir, length, after, hit, tir}, where `after`/`hit` are the
 *   elements at each end (null for the source / open space).
 */
function traceRayDetailed(origin, dir, elements, viewport, wavelengthNm = 550, maxBounces = 100) {
  const points = [origin];
  const segments = [];
  let currentOrigin = origin;
  let currentDir = normalize(dir);
  let after = null, tir = 0;

  for (let bounce = 0; bounce < maxBounces; bounce++) {
    let closest = null, closestEl = null;
    for (const el of elements) {
      const hit = findElementHit(el, currentOrigin, currentDir);
      if (hit && (!closest || hit.t < closest.t)) {
        closest = hit;
        closestEl = el;
      }
    }

    segments.push({
      origin: currentOrigin, dir: currentDir, length: closest ? closest.t : Infinity,
      after, hit: closestEl, tir,
    });
    if (!closest) {
      if (viewport) {
        points.push(intersectBounds(currentOrigin, currentDir, viewport.minX, viewport.minY, viewport.maxX, viewport.maxY));
      }
      return { points, segments, absorbed: false };
    }

    const result = propagateElement(closestEl, currentOrigin, currentDir, closest, wavelengthNm);
    points.push(...result.points);
    if (result.absorbed) return { points, segments, absorbed: true };
    currentOrigin = result.exitPoint;
    currentDir = result.exitDir;
    after = closestEl;
    tir = result.tir;
  }
  return { points, segments, absorbed: true };
}

function traceRay(origin, dir, elements, viewport, wavelengthNm, maxBounces) {
  return traceRayDetailed(origin, dir, elements, viewport, wavelengthNm, maxBounces).points;
}

// ---------- following the beam through a system ----------

// White light has no single wavelength; analyses then use the d line, the
// usual reference for quoting an index or focal length.
function referenceWavelength(source) {
  return source.whiteLight ? LINE_D : source.wavelength || LINE_D;
}

/**
 * Traces the source's central ray together with an infinitesimally close
 * neighbour. Wherever the two cross is where that narrow bundle comes to a
 * focus -- including after folds, prisms and any number of other elements,
 * where no single lens equation applies.
 * @returns {Array} central-ray segments, each with `focus`: signed distance
 *   from the segment's origin to the bundle's focus, or null if collimated.
 */
function traceCentralPair(source, elements, wavelengthNm = referenceWavelength(source)) {
  const angle = (source.angle || 0) * DEG;
  const dir = fromAngle(angle);
  const parallel = source.mode === 'parallel';
  const neighbourOrigin = parallel ? add(source.position, scale({ x: -dir.y, y: dir.x }, 1e-3)) : source.position;
  const neighbourDir = parallel ? dir : fromAngle(angle + 1e-5);

  const main = traceRayDetailed(source.position, dir, elements, null, wavelengthNm).segments;
  const near = traceRayDetailed(neighbourOrigin, neighbourDir, elements, null, wavelengthNm).segments;

  const stages = [];
  for (let i = 0; i < main.length; i++) {
    // Once the neighbours part ways (an element edge) the pair says nothing.
    const paired = near[i] && near[i].after === main[i].after;
    let focus = paired ? lineCrossing(main[i].origin, main[i].dir, near[i].origin, near[i].dir) : null;
    if (focus !== null && Math.abs(focus) > 1e6) focus = null;
    if (i === 0) focus = parallel ? null : 0;
    stages.push({ ...main[i], focus, paired: Boolean(paired) });
    if (!paired) break;
  }
  return stages;
}

// Every place the central bundle really comes to a point in open space.
function findFoci(stages) {
  return stages
    .filter((s) => s.after && s.focus !== null && s.focus > RAY_EPS && s.focus < s.length)
    .map((s) => ({ point: add(s.origin, scale(s.dir, s.focus)), after: s.after }));
}

/**
 * What `el` sees as its object. If the beam goes through other elements first,
 * the object is the image *they* form (possibly a virtual one, when the beam
 * is still converging as it arrives). Falls back to the bare source when the
 * central ray doesn't reach `el`, with `via: null`.
 */
function effectiveSourceFor(el, source, elements, stages = traceCentralPair(source, elements)) {
  const index = stages.findIndex((s) => s.hit === el);
  if (index < 0) return { ...source, via: null };
  if (index === 0) return { ...source, via: 0 };
  const { origin, dir, focus } = stages[index];
  return {
    mode: focus === null ? 'parallel' : 'point',
    position: focus === null ? origin : add(origin, scale(dir, focus)),
    dir, wavelength: source.wavelength, whiteLight: source.whiteLight, via: index,
  };
}

// Direction the light travels as it reaches the lens.
function beamDirection(source, lens) {
  if (source.dir) return source.dir;
  if (source.mode === 'parallel') return fromAngle((source.angle || 0) * DEG);
  return normalize(sub(lens.center, source.position));
}

// ---------- image formation ----------

/**
 * Gaussian image formation, 1/do + 1/di = 1/f and m = -di/do (Hecht,
 * "Optics", Sec. 5.2), with distances measured from the principal planes so
 * that it holds for thick lenses too. Works for light from either side,
 * objects off the axis, and virtual objects (negative object distance).
 * @returns {object} `{valid:false, reason}` or a populated result, including
 *   `imagePoint` in world coordinates.
 */
function computeImageInfo(source, lens) {
  const wavelengthNm = referenceWavelength(source);
  const dir = beamDirection(source, lens);
  const facing = orientLens(lens, dir);
  const axis = fromAngle(facing.angle);
  const tangent = { x: -axis.y, y: axis.x };
  const { f, H, Hp } = cardinalPoints(facing, wavelengthNm);
  const aperture = 2 * lensSemiAperture(facing);

  if (dot(dir, axis) < 0.1) return { valid: false, reason: 'The beam runs along the face of this lens rather than through it.' };
  if (!isFinite(f)) return { valid: false, reason: 'This lens has no optical power at this configuration.' };

  const imageAt = (z, h) => add(facing.center, add(scale(axis, z), scale(tangent, h)));

  if (source.mode === 'parallel') {
    const slope = dot(dir, tangent) / dot(dir, axis);
    return {
      valid: true, parallel: true, focalLength: f, axis,
      real: f > 0, virtual: f < 0,
      imagePoint: imageAt(Hp + f, f * slope),
      airyRadius: f > 0 ? airyDiskRadius(wavelengthNm, f, aperture) : null,
    };
  }

  const offset = sub(source.position, facing.center);
  const height = dot(offset, tangent);
  const objectDistance = H - dot(offset, axis);
  const glassHalf = facing.model === 'realistic' ? facing.thickness / 2 : 1e-6;
  if (Math.abs(dot(offset, axis)) < glassHalf && Math.abs(height) < aperture / 2) {
    return { valid: false, reason: 'The object is inside the lens.' };
  }
  if (Math.abs(objectDistance - f) < Math.max(1e-3, Math.abs(f) * 1e-3)) {
    return { valid: false, reason: 'Object at the focal point \u2014 light leaves collimated and the image is at infinity.' };
  }

  const imageDistance = (f * objectDistance) / (objectDistance - f);
  const magnification = f / (f - objectDistance); // = -di/do, but finite at do = 0
  const real = imageDistance > 0;
  return {
    valid: true, parallel: false, focalLength: f, axis,
    objectDistance, imageDistance, magnification,
    real, virtual: !real,
    inverted: magnification < 0, upright: magnification >= 0,
    imagePoint: imageAt(Hp + imageDistance, magnification * height),
    airyRadius: real ? airyDiskRadius(wavelengthNm, imageDistance, aperture) : null,
  };
}

/**
 * Object and image distances for a mirror, measured along the central ray
 * from where it strikes. At oblique incidence this is the tangential focus
 * (f = R cos(theta) / 2), which is the one visible in this 2D cross-section.
 */
function computeMirrorInfo(mirror, stages) {
  const i = stages.findIndex((s) => s.hit === mirror);
  if (i < 0 || !stages[i + 1]) return { valid: false, reason: 'The central ray does not reach this mirror.' };
  const before = stages[i], after = stages[i + 1];
  const objectDistance = before.focus === null ? Infinity : before.length - before.focus;
  const imageDistance = after.focus === null ? Infinity : after.focus;
  const turn = Math.max(-1, Math.min(1, dot(before.dir, after.dir)));
  return {
    valid: true, objectDistance, imageDistance,
    magnification: isFinite(objectDistance) && isFinite(imageDistance) ? -imageDistance / objectDistance : null,
    incidence: Math.acos(Math.sqrt((1 - turn) / 2)) / DEG,
    real: isFinite(imageDistance) && imageDistance > 0,
    imagePoint: isFinite(imageDistance) ? add(after.origin, scale(after.dir, imageDistance)) : null,
  };
}

// Longitudinal chromatic aberration: how far the blue (F) image falls from
// the red (C) one, along the axis. Negative = blue focuses closer to the lens.
function axialColor(source, lens) {
  if (lens.model !== 'realistic') return null;
  const at = (wavelength) => computeImageInfo({ ...source, whiteLight: false, wavelength }, lens);
  const blue = at(LINE_F), red = at(LINE_C);
  if (!blue.valid || !red.valid || !blue.real || !red.real) return null;
  return dot(sub(blue.imagePoint, red.imagePoint), blue.axis);
}

// ---------- image-quality analysis ----------

// Diffraction-limited (Airy disk) radius, r = 1.22 * lambda * N, the first
// dark ring for a circular aperture (Hecht, "Optics", Sec. 10.2.5). N is the
// *working* f-number, image distance over aperture, so it holds for finite
// conjugates. One world unit is 1mm, so the result is in mm.
function airyDiskRadius(wavelengthNm, workingDistance, apertureDiameter) {
  if (!(apertureDiameter > 0) || !isFinite(workingDistance)) return null;
  return 1.22 * (wavelengthNm / 1e6) * (Math.abs(workingDistance) / apertureDiameter);
}

/**
 * Traces a fan of exact rays across the full clear aperture of a realistic
 * lens and measures where each lands on the paraxial image plane. This is the
 * data behind the spot size, the ray-fan plot and the LSA plot.
 *
 * The reference plane is the *thick-lens* paraxial image. Measuring from the
 * thin-lens focal length instead would add a defocus proportional to aperture
 * that swamps the (cubic) spherical aberration this exists to show.
 *
 * On axis, landing errors are measured from the axis and are pure spherical
 * aberration. Off axis they are measured from the chief ray, and coma and
 * field curvature join in; LSA has no meaning there and is reported as null.
 * @returns {{samples:Array, onAxis:boolean, fieldAngle:number}|null} null if
 *   there is no real image to measure. Heights are positive *up* the screen
 *   for left-to-right light.
 */
function traceAberrationFan(lens, source, sampleCount = 41) {
  if (lens.model !== 'realistic') return null;
  const info = computeImageInfo(source, lens);
  if (!info.valid || !info.real) return null;

  const facing = orientLens(lens, beamDirection(source, lens));
  const axis = info.axis;
  const tangent = { x: axis.y, y: -axis.x };
  const semi = lensSemiAperture(facing) * (1 - 1e-6); // keep the marginal ray off the exact corner
  const wavelengthNm = referenceWavelength(source);
  const local = (p) => ({ z: dot(sub(p, facing.center), axis), h: dot(sub(p, facing.center), tangent) });
  const planeZ = local(info.imagePoint).z;
  const { boundaries } = buildLensSurfaces(facing);

  const parallel = source.mode === 'parallel';
  const objectPoint = source.position;
  const object = parallel ? null : local(objectPoint);
  const beam = beamDirection(source, facing);
  const fieldAngle = parallel
    ? Math.atan2(dot(beam, tangent), dot(beam, axis)) / DEG
    : Math.atan2(-object.h, Math.abs(object.z)) / DEG;
  const onAxis = Math.abs(fieldAngle) < 0.01;
  if (Math.abs(fieldAngle) > 45) return null;

  // Aims a ray at height `offset` on the plane through the lens center.
  function trace(offset) {
    const aim = add(facing.center, scale(tangent, offset));
    let dir = beam;
    if (!parallel) dir = normalize(object.z < 0 ? sub(aim, objectPoint) : sub(objectPoint, aim));
    const start = !parallel && object.z < 0 ? objectPoint : sub(aim, scale(dir, 10 * (facing.thickness + facing.height)));
    const hit = hitGlassBody(boundaries, start, dir);
    if (!hit || hit.surface !== 'front') return null;
    const result = propagateGlassBody(boundaries, dir, hit, lensIndexAt(facing, wavelengthNm));
    if (result.absorbed || result.tir) return null;
    const forward = dot(result.exitDir, axis);
    if (forward < 1e-6) return null;
    const exit = local(result.exitPoint);
    const slope = dot(result.exitDir, tangent) / forward;
    return { landing: exit.h + slope * (planeZ - exit.z), slope };
  }

  const chief = trace(0);
  if (!chief) return null;

  const samples = [];
  for (let i = 0; i < sampleCount; i++) {
    const pupilFraction = sampleCount === 1 ? 0 : (2 * i) / (sampleCount - 1) - 1;
    const ray = pupilFraction === 0 ? chief : trace(pupilFraction * semi);
    if (!ray) continue;
    const error = pupilFraction === 0 ? 0 : ray.landing - (onAxis ? 0 : chief.landing);
    let longitudinalAberration = null;
    if (onAxis) longitudinalAberration = pupilFraction === 0 ? 0 : -error / ray.slope;
    samples.push({
      pupilFraction, apertureHeight: pupilFraction * semi,
      transverseAberration: error, longitudinalAberration, slope: ray.slope,
    });
  }
  return samples.length < 2 ? null : { samples, onAxis, fieldAngle };
}

/**
 * Spot size from the exact ray fan, in mm, at the paraxial image plane and at
 * the plane that minimizes it ("best focus").
 *
 * On axis the lens is rotationally symmetric, so each ray stands for a ring of
 * the round pupil and is weighted by that ring's area (proportional to |p|).
 * That makes the RMS radius a true 2D figure, comparable with the Airy radius.
 * Off axis only the tangential slice is known, so rays are weighted equally.
 */
function computeSpotDiagram(lens, source, sampleCount) {
  const fan = traceAberrationFan(lens, source, sampleCount);
  if (!fan) return null;
  const { samples, onAxis } = fan;
  const weights = samples.map((s) => (onAxis ? Math.abs(s.pupilFraction) : 1));
  const total = weights.reduce((a, w) => a + w, 0);
  const mean = (value) => samples.reduce((a, s, i) => a + weights[i] * value(s), 0) / total;

  const chiefSlope = onAxis ? 0 : samples.reduce((a, b) => (Math.abs(b.pupilFraction) < Math.abs(a.pupilFraction) ? b : a)).slope;
  const slope = (s) => s.slope - chiefSlope;
  const error = (s) => s.transverseAberration;
  const bestFocusShift = -mean((s) => slope(s) * error(s)) / mean((s) => slope(s) ** 2);

  return {
    rmsRadius: Math.sqrt(mean((s) => error(s) ** 2)),
    peakRadius: Math.max(...samples.map((s) => Math.abs(error(s)))),
    bestFocusShift,
    bestFocusRms: Math.sqrt(mean((s) => (error(s) + bestFocusShift * slope(s)) ** 2)),
    onAxis, sampleCount: samples.length,
  };
}

/**
 * Third-order (Seidel) spherical aberration for collimated light, from a
 * paraxial marginal-ray trace (Welford, "Aberrations of Optical Systems"):
 *   S_I = -sum over surfaces of A^2 y delta(u/n),   A = n (u + y c)
 * and the transverse aberration it predicts for the marginal ray at the
 * paraxial focus, S_I / (2 n' u').
 *
 * It shares no code with the exact trace, so their agreement at small
 * apertures checks both; the gap that opens at larger ones is the
 * higher-order aberration that third-order theory leaves out.
 *
 * Returns null for a point source: the coefficient depends on the conjugate.
 */
function computeSeidelSpherical(lens, source) {
  if (lens.model !== 'realistic' || source.mode !== 'parallel') return null;
  const facing = orientLens(lens, beamDirection(source, lens));
  const n = lensIndexAt(facing, referenceWavelength(source));
  const y0 = lensSemiAperture(facing);

  let SI = 0, y = y0, u = 0, index = 1;
  for (const [c, nextIndex, gap] of [
    [surfaceCurvature(facing.r1), n, facing.thickness],
    [surfaceCurvature(facing.r2), 1, 0],
  ]) {
    const A = index * (u + y * c);
    const uNext = (index * u - y * c * (nextIndex - index)) / nextIndex;
    SI -= A * A * y * (uNext / nextIndex - u / index);
    u = uNext;
    index = nextIndex;
    y += gap * u;
  }
  if (Math.abs(u) < 1e-12) return null;
  return { SI, marginalRayHeight: y0, predictedTransverseAberration: SI / (2 * u) };
}

// Exported API used by scene.js / render.js / interaction.js
window.Optics = {
  sub, add, scale, dot, length, normalize, fromAngle,
  intersectSegment, intersectBounds, lineCrossing,
  reflect, refractVector, refractThinLens,
  GLASS_PRESETS, SELLMEIER_GLASSES, LINE_F, LINE_D, LINE_C,
  cauchyIndex, sellmeierIndex, glassIndexAt, glassLabel, abbeNumber, wavelengthToRGB,
  lensSemiAperture, buildLensSurfaces, lensIndexAt, lensShapeName, cardinalPoints, effectiveFocalLength,
  prismAltitude, buildPrismFaces, prismIndexAt, minimumDeviation, mirrorFocalLength,
  findElementHit, propagateElement, elementOutline, traceRay, traceRayDetailed,
  referenceWavelength, traceCentralPair, findFoci, effectiveSourceFor,
  computeImageInfo, computeMirrorInfo, axialColor,
  airyDiskRadius, computeSpotDiagram, traceAberrationFan, computeSeidelSpherical,
};
