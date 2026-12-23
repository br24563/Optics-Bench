# Optical Bench

[![Physics tests](https://github.com/br24563/Optics-Bench/actions/workflows/test.yml/badge.svg)](https://github.com/br24563/Optics-Bench/actions/workflows/test.yml)

A draggable optics bench that runs in the browser, with no build step and no
dependencies. Move a light source, lenses, mirrors and prisms around an optical
table and every ray is retraced as you drag. Select a real-glass lens and you
also get the plots a lens-design program would show for it.

**[Open the live demo](https://br24563.github.io/Optics-Bench/)**

![A white beam split into a spectrum by an N-SF11 prism at minimum deviation](docs/screenshot.png)

![Spherical aberration: edge rays through a thick biconvex lens cross short of the paraxial focus](docs/spherical-aberration.png)

## What you can do

- **Start from an example.** Ten setups cover imaging, spherical and chromatic
  aberration, an achromatic doublet, Newton's prism, total internal reflection,
  two telescopes, a parabolic mirror and a folded beam. Link to one directly
  with `?example=prism`.
- **Build your own.** Add lenses, mirrors and prisms, drag them anywhere, and
  rotate them with the round handle. Elements snap onto the optical axis.
- **Compare ideal and real lenses.** An ideal thin lens follows the textbook
  construction. A real-glass lens applies Snell's law at two spherical faces
  you define by radius, thickness and glass.
- **Compare mirrors.** Flat, spherical (concave or convex) and parabolic.
- **Use white light.** 400–700 nm is traced and mixed additively, so a beam is
  white until something separates it.
- **See where images form.** Markers follow the beam through every element,
  including around folds. Virtual images are shown with dashed back-projections.
- **Undo, save and load.** Scenes are plain JSON. Files are checked on loading,
  and ones saved by the first version still open.

### Controls

| Action | Mouse or touch | Keyboard (bench focused) |
| --- | --- | --- |
| Select | Click | `[` and `]` |
| Move | Drag | Arrow keys, Shift for larger steps |
| Rotate | Drag the round handle, Shift to ignore 15° stops | `,` and `.`, Shift for 15° |
| Pan | Drag empty space | |
| Zoom | Scroll or pinch | `+` and `-` |
| Fit view | "Fit view" button | `0` |
| Delete | "Delete" button | Delete or Backspace |
| Undo, redo | Buttons | Ctrl+Z, Ctrl+Y |

## The physics

**Ideal lenses** use the thin-lens construction: a ray through the center is
undeviated, and every ray parallel to it meets it on the focal plane.

**Real-glass lenses and prisms** are closed glass bodies. A ray refracts in by
the vector form of Snell's law and carries on inside until a face lets it out,
reflecting totally whenever it meets one beyond the critical angle. Light that
reaches the ground edge of a lens is absorbed. If the two faces of a lens would
cross before the requested aperture, the aperture is cut to what can really
exist, in both the drawing and the ray trace.

Radii follow the usual sign convention (positive when the center of curvature
is to the right, so biconvex is `R1 > 0, R2 < 0`). A radius of 0 means flat.

**Mirrors** reflect off their true surface, so a spherical mirror shows
spherical aberration and a parabolic one does not, for a beam along its axis.
Hatching marks the back. Both sides reflect.

**Image distances** use the full thick-lens equations, measured from the
principal planes. If the light has already passed through other elements, the
object is whatever image they form.

**Dispersion** uses the three-term Sellmeier equation with published
coefficients for N-BK7, N-BAK4, N-SF11, N-SF6 (Schott) and fused silica
(Malitson). Across 400–700 nm a 60° prism at minimum deviation for 587.6 nm
spreads light by about 1.6° in N-BK7 and 12° in N-SF11. Two demo glasses with
exaggerated dispersion, and custom Cauchy coefficients, are also available.

### Lens analysis

Select a real-glass lens that forms a real image to see:

- **RMS spot radius** at the paraxial image and at best focus, from exact rays.
  On axis, rays are weighted by the pupil area they represent, so the figure can
  be compared with the **Airy radius**, `1.22 λN`, for the full aperture.
- **Ray fan**: how far each ray misses the paraxial image, against pupil height.
  For collimated light the third-order (Seidel) prediction is drawn over it, so
  you can see where third-order theory stops being enough.
- **Longitudinal aberration**: where each ray crosses the axis.
- **Color shift** between the F (486 nm) and C (656 nm) lines.
- **Lens prescription**: radii, thickness, glass and index.

Off axis, the ray fan is measured from the chief ray and includes coma and field
curvature.

### What is not modeled

Partial (Fresnel) reflections, absorption in glass, polarization and
interference. The bench is a two-dimensional slice, so only rays in its plane
are traced. Elements are assumed not to overlap.

One unit on the bench is 1 mm, and the table's holes are 25 mm apart.

## Tests

```bash
npm test
```

This needs Node 18 or later and installs nothing. GitHub Actions runs it on
every push. The expected values come from closed-form optics rather than from
the code: Snell's law, thick-lens focal lengths, minimum deviation, the marginal
focus of a spherical mirror, the exact focus of a parabola, catalog index and
Abbe numbers, and agreement between Seidel theory and the exact trace at small
apertures.

## Project structure

```
├── index.html            page and control panel
├── style.css
├── src/
│   ├── optics.js         physics and geometry, no DOM
│   ├── scene.js          defaults, examples, file validation and migration
│   ├── render.js         canvas drawing
│   └── interaction.js    state, input, panel and readouts
└── test/
    ├── optics.test.js        textbook results
    ├── regressions.test.js   defects found and fixed
    ├── scene.test.js         loading, migration and examples
    └── load.js               loads the browser scripts into Node
```

## Running it locally

Open `index.html` in a browser, or serve the folder:

```bash
python -m http.server 8000
```

GitHub Pages publishes the `main` branch as it is.

## Ideas for later

- An iris and a screen, to stop a lens down and look at the spot
- Partial reflections and an anti-reflection coating
- Polarizers and Malus's law

## License

MIT. See [LICENSE](LICENSE).
