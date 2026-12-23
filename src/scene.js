// scene.js
// What a bench configuration *is*: default elements, validation of loaded
// files, migration of older ones, and the built-in examples. No DOM, no
// drawing -- plain data in, plain data out.
//
// Scenes are laid out around the optical axis at y = 0.

(function () {
  const VERSION = 2;

  // [min, max] for every numeric setting. The panel's sliders use narrower
  // comfortable ranges in places; these are the limits a loaded file is held to.
  const SOURCE_LIMITS = {
    angle: [-360, 360], spread: [1, 180], beamWidth: [1, 1000], rayCount: [1, 101], wavelength: [380, 700],
  };
  const ELEMENT_LIMITS = {
    lens: { height: [5, 1000], focalLength: [-5000, 5000], r1: [-5000, 5000], r2: [-5000, 5000], thickness: [1, 300], customA: [1, 4], customB: [0, 0.2] },
    mirror: { height: [5, 1000], radius: [10, 5000] },
    prism: { height: [10, 1000], apexAngle: [5, 120], customA: [1, 4], customB: [0, 0.2] },
  };
  const CHOICES = {
    lens: { model: ['ideal', 'realistic'] },
    mirror: { surface: ['flat', 'concave', 'convex', 'parabolic'] },
    prism: {},
  };
  const GLASSES = [...Object.keys(Optics.SELLMEIER_GLASSES), ...Object.keys(Optics.GLASS_PRESETS), 'custom'];

  const DEFAULT_SOURCE = {
    position: { x: 0, y: 0 }, mode: 'point', angle: 0, spread: 24,
    beamWidth: 70, rayCount: 11, wavelength: 633, whiteLight: false,
  };
  const DEFAULTS = {
    lens: {
      model: 'ideal', angle: 0, height: 90, focalLength: 140,
      glass: 'n-bk7', customA: 1.5, customB: 0.0042, r1: 150, r2: -150, thickness: 20,
    },
    // Reflecting side facing back and up: folds a left-to-right beam upward.
    mirror: { angle: -0.75 * Math.PI, height: 120, surface: 'flat', radius: 300 },
    // Apex up, tipped so that a horizontal beam passes near minimum deviation.
    prism: { angle: -Math.PI / 2, height: 130, apexAngle: 60, glass: 'n-sf11', customA: 1.5, customB: 0.0042 },
  };

  // Rotation that puts a prism at minimum deviation for light travelling along
  // `beamAngle`, bending it toward the side the base is on.
  function minimumDeviationAngle(prism, beamAngle = 0, wavelengthNm = Optics.LINE_D) {
    const deviation = Optics.minimumDeviation(prism, wavelengthNm);
    if (deviation === null) return beamAngle - Math.PI / 2;
    // Inside the prism the symmetric ray runs parallel to the base, which is
    // half the total deviation away from the incoming beam.
    return beamAngle - Math.PI / 2 + (deviation / 2) * (Math.PI / 180);
  }

  // Slides a prism sideways so the ray through `point` along `dir` enters
  // mid-face. At minimum deviation it then also leaves mid-face, well clear of
  // the apex and base.
  function centerPrismOnBeam(prism, point, dir = { x: 1, y: 0 }) {
    const { face1, face2 } = Optics.buildPrismFaces(prism);
    const entry = Optics.dot(face1.normal, dir) < Optics.dot(face2.normal, dir) ? face1 : face2;
    const middle = Optics.scale(Optics.add(entry.a, entry.b), 0.5);
    const sideways = { x: -dir.y, y: dir.x };
    const shift = Optics.dot(Optics.sub(point, middle), sideways);
    prism.center = Optics.add(prism.center, Optics.scale(sideways, shift));
    return prism;
  }

  function createElement(kind, props = {}) {
    const el = { kind, ...DEFAULTS[kind], center: { x: 0, y: 0 }, ...props };
    if (kind === 'prism' && props.angle === undefined) el.angle = minimumDeviationAngle(el);
    return el;
  }

  function createSource(props = {}) {
    return { ...DEFAULT_SOURCE, position: { x: 0, y: 0 }, ...props };
  }

  // ---------- validation ----------

  const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
  const isPoint = (p) => Boolean(p) && isNumber(p.x) && isNumber(p.y);

  function cleanNumbers(target, given, limits) {
    for (const [key, [min, max]] of Object.entries(limits)) {
      if (isNumber(given[key])) target[key] = Math.min(max, Math.max(min, given[key]));
    }
  }

  function cleanElement(raw, index) {
    if (!raw || !Object.hasOwn(DEFAULTS, raw.kind)) throw new Error(`Element ${index + 1} is not a lens, mirror or prism.`);
    if (!isPoint(raw.center)) throw new Error(`Element ${index + 1} (${raw.kind}) has no valid position.`);
    const el = { kind: raw.kind, ...DEFAULTS[raw.kind], center: { x: raw.center.x, y: raw.center.y } };
    if (isNumber(raw.angle)) el.angle = raw.angle;
    cleanNumbers(el, raw, ELEMENT_LIMITS[raw.kind]);
    for (const [key, allowed] of Object.entries(CHOICES[raw.kind])) {
      if (allowed.includes(raw[key])) el[key] = raw[key];
    }
    if ('glass' in el && GLASSES.includes(raw.glass)) el.glass = raw.glass;
    if (el.kind === 'lens' && Math.abs(el.focalLength) < 1) el.focalLength = 1;
    return el;
  }

  // Version 1 files used different conventions for two elements.
  function migrateFromV1(scene) {
    for (const el of scene.elements) {
      const axis = Optics.fromAngle(el.angle);
      if (el.kind === 'prism') {
        // `center` was the apex; it is now the centroid.
        el.center = Optics.sub(el.center, Optics.scale(axis, (2 / 3) * Optics.prismAltitude(el)));
      } else if (el.kind === 'mirror') {
        // Curved mirrors focused the same from either side; now the front
        // matters, so turn it toward the light.
        const towardSource = Optics.sub(scene.source.position, el.center);
        if (Optics.dot(axis, towardSource) < 0) el.angle += el.angle > 0 ? -Math.PI : Math.PI;
      }
    }
  }

  /**
   * Turns untrusted JSON into a complete, in-range scene, or throws an Error
   * whose message can be shown to the user. Never returns a partial scene.
   */
  function parse(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.elements) || !data.source || typeof data.source !== 'object') {
      throw new Error('That file doesn\u2019t look like a saved optical-bench scene.');
    }
    if (isNumber(data.formatVersion) && data.formatVersion > VERSION) {
      throw new Error('That scene was saved by a newer version of the bench.');
    }
    const source = createSource();
    if (isPoint(data.source.position)) source.position = { x: data.source.position.x, y: data.source.position.y };
    cleanNumbers(source, data.source, SOURCE_LIMITS);
    source.rayCount = Math.round(source.rayCount);
    if (['point', 'parallel'].includes(data.source.mode)) source.mode = data.source.mode;
    source.whiteLight = data.source.whiteLight === true;

    const scene = { source, elements: data.elements.map(cleanElement), axisY: isNumber(data.axisY) ? data.axisY : 0 };
    if (!(data.formatVersion >= 2)) {
      if (source.whiteLight) source.rayCount = 1; // v1 white light was always a single beam
      migrateFromV1(scene);
    }
    return scene;
  }

  function serialize({ source, elements, axisY }) {
    return { formatVersion: VERSION, axisY, source, elements };
  }

  // ---------- examples ----------

  const lens = (x, props) => createElement('lens', { center: { x, y: 0 }, ...props });
  const glassLens = (x, props) => lens(x, { model: 'realistic', ...props });
  const beam = (props) => createSource({ mode: 'parallel', ...props });

  const EXAMPLES = [
    {
      id: 'imaging', name: 'Imaging with a thin lens',
      note: 'A point source beyond the focal length forms a real image. Drag the source inside the focal length and the image turns virtual.',
      build: () => ({ source: createSource(), elements: [lens(280, { focalLength: 140 })] }),
    },
    {
      id: 'spherical', name: 'Spherical aberration',
      note: 'Edge rays focus short of central ones. Select the lens and compare R1 = 100, R2 = 0 with R1 = 0, R2 = \u2212100: the same focal length, but the second blurs several times more.',
      build: () => ({
        source: beam({ beamWidth: 112, rayCount: 21 }),
        elements: [glassLens(160, { height: 120, r1: 160, r2: -160, thickness: 32 })],
      }),
    },
    {
      id: 'chromatic', name: 'Chromatic aberration',
      note: 'White light through a strongly dispersive lens: blue focuses first, red last.',
      build: () => ({
        source: beam({ beamWidth: 90, rayCount: 5, whiteLight: true }),
        elements: [glassLens(140, { height: 110, glass: 'n-sf11', r1: 330, r2: -330, thickness: 22 })],
      }),
    },
    {
      id: 'achromat', name: 'Achromatic doublet',
      note: 'A crown lens and a weaker flint lens whose dispersions cancel, bringing the colors back to a common focus.',
      build: () => ({
        source: beam({ beamWidth: 60, rayCount: 5, whiteLight: true }),
        elements: [
          glassLens(140, { height: 76, glass: 'n-bk7', r1: 186, r2: -186, thickness: 14 }),
          glassLens(153, { height: 76, glass: 'n-sf11', r1: -183, r2: -384, thickness: 6 }),
        ],
      }),
    },
    {
      id: 'prism', name: 'Newton\u2019s prism',
      note: 'One white beam through real N-SF11 glass at minimum deviation. Rotate the prism either way and the spectrum only swings further.',
      build: () => ({
        source: beam({ rayCount: 1, whiteLight: true, position: { x: 0, y: 0 } }),
        elements: [centerPrismOnBeam(createElement('prism', { center: { x: 230, y: 0 } }), { x: 0, y: 0 })],
      }),
    },
    {
      id: 'retro', name: 'Total internal reflection',
      note: 'A 45\u00B0\u201390\u00B0\u201345\u00B0 prism sends light back the way it came, with no mirror coating. Rotate it: the beam still returns parallel.',
      build: () => ({
        source: beam({ beamWidth: 40, rayCount: 5, position: { x: 0, y: -45 }, wavelength: 532 }),
        elements: [createElement('prism', { center: { x: 330, y: 0 }, angle: 0, apexAngle: 90, height: 170, glass: 'n-bk7' })],
      }),
    },
    {
      id: 'kepler', name: 'Keplerian telescope',
      note: 'Two converging lenses separated by the sum of their focal lengths. The beam comes out collimated, inverted and three times narrower.',
      build: () => ({
        source: beam({ beamWidth: 80, rayCount: 9, wavelength: 589 }),
        elements: [lens(100, { focalLength: 300, height: 110 }), lens(500, { focalLength: 100, height: 70 })],
      }),
    },
    {
      id: 'expander', name: 'Galilean beam expander',
      note: 'A diverging lens then a converging one: a wider collimated beam with no focus in between, which is why it is used with high-power lasers.',
      build: () => ({
        source: beam({ beamWidth: 30, rayCount: 7, wavelength: 532 }),
        elements: [lens(120, { focalLength: -100, height: 50 }), lens(320, { focalLength: 300, height: 120 })],
      }),
    },
    {
      id: 'parabola', name: 'Parabolic mirror',
      note: 'Every ray meets at one point. Select the mirror and switch it to \u201CConcave (spherical)\u201D to see the aberration a parabola removes.',
      build: () => ({
        source: beam({ beamWidth: 220, rayCount: 21, wavelength: 610 }),
        elements: [createElement('mirror', { center: { x: 480, y: 0 }, angle: Math.PI, height: 240, surface: 'parabolic', radius: 400 })],
      }),
    },
    {
      id: 'folded', name: 'Folded beam path',
      note: 'A mirror folds a converging beam upward. The green marker follows the light to where the image really forms.',
      build: () => ({
        source: createSource({ spread: 14 }),
        elements: [
          glassLens(260, { height: 90, r1: 150, r2: -150, thickness: 24 }),
          createElement('mirror', { center: { x: 430, y: 0 } }),
        ],
      }),
    },
  ];

  window.Scene = { VERSION, DEFAULTS, EXAMPLES, createElement, createSource, minimumDeviationAngle, centerPrismOnBeam, parse, serialize };
})();
