# Replay material sources

The three original textures below ship with the renderer. They were generated using the built-in ImageGen tool and encoded as WebP using Sharp. No runtime image service, API key, or downloaded car or circuit model is needed for them. Vite resolves the files from `src/renderer/replay` for the web and desktop builds.

| Asset | Dimensions | Use |
| --- | --- | --- |
| [asphalt.webp](../src/renderer/replay/asphalt.webp) | 768 × 768 | The renderer converts luminance and its gradients to aggregate colour, height and surface slope. Two scales are sampled in world metres. |
| [turf.webp](../src/renderer/replay/turf.webp) | 768 × 768 | Short grass and clippings add detail under the individual blades. The terrain controls colour, location and density. |
| [woodland.webp](../src/renderer/replay/woodland.webp) | 1254 × 1254 with alpha | Four tree crowns and trunks for generated terrain. `trees.ts` specifies the trunk positions in each quadrant. Imported circuits retain their own trees. |

## Generation prompts

### Asphalt

> Photorealistic-natural, seamless PBR color texture. Square full-bleed orthographic photo looking vertically down at 1.8 by 1.8 metres of worked-in dark neutral grey closed-course racing asphalt. Unpainted smooth, worn, subtly patched bituminous macadam. Fine-grained dense real surface of tiny dark charcoal stones mixed with occasional small pale grey mineral flecks, pinprick holes between the dark stones, subtle compressed streaks and binder grains. Very fine irregular aggregate sizes roughly 2–12 millimetres, mostly dark with clear micro contrast. Flat even diffuse lighting. A well-maintained dry racetrack surface. Seamless, tileable, consistent brightness from one edge to the other both ways. No lane markings, no lines, no large cracks, no edges, no objects or vegetation, no shadows, no vignette, no building, no sky. The only visible subject is the tarmac material.

### Turf

> Photorealistic natural seamless tileable ground texture for a physically based racing simulation. A square edge-to-edge orthographic photograph looking straight down at a two metre patch of real, closely mown Virginia racetrack verge grass. Extra fine small-scale surface detail, densely interwoven short thin individual blades and little tufts with irregular growth directions, muted natural fresh medium olive greens with a few pale dry ochre tips, some very fine clippings, occasional tiny clover. Relatively uniform texture distribution and medium brightness, large enough area that blades are quite small in the image. Color albedo only, diffuse overcast light, neutral white balance, even exposure across the entire image. Must tile seamlessly left to right and top to bottom, no gradients, no borders, no visible pattern, no stripes, no flowers, dirt paths, large weeds, shadows or objects. Full bleed ground surface only.

### Woodland

> Photorealistic natural landscape texture for a racing simulation, a square transparent tree atlas. Exactly four photographic cutouts of individual Virginia woodland trees in early summer, one centered in each quadrant of an invisible 2×2 grid. ESSENTIAL: reduce scale to fit the trees well INSIDE their tiles. Provide generous clear empty padding around every single tree including above all the treetops and below all trunk bases. Each tree should be about 80 percent as tall as its quadrant. Leave plenty of pure transparent margin around the outside too. All four are the same height. The top left is a spreading white oak with a sturdy trunk, top right a tall and irregular tulip poplar, bottom left a loblolly pine with layered asymmetric branches, bottom right a bushy multi-stem hickory. Straight-on level telephoto photography in even neutral overcast daylight. Rich varied green foliage, olive tips and darker inner leaves, tiny detailed twigs, natural airy gaps between leaf clusters, realistically thin trunks. Authentic summer trees silhouetted from crown down to bottom of trunk. True transparency through all gaps between branches and around each tree. No dark backdrop, no white backdrop, no outlines. No roots, grass, shadows, sky, hills or ground. No writing, no grid lines, no overlaps, no clipped foliage.

## Renderer checks

From `catalyst-app`, run `npm run test:replay` for the geometry, camera and weather checks. Run `npm run test:replay-webgl` to draw a generated circuit in an isolated Chrome profile using WebGL 2. Set `CHROME_BIN` if Chrome is installed in a different location. This test uses a local Vite server and a synthetic lap. It checks the canvas, switches quality and weather, tests the mirror passes, and exercises context restoration when the browser exposes `WEBGL_lose_context`.

For a visual check, pause at a kerb with trees in the distance. Switch from Sunny to Wet and verify that a reflection follows the road's banking, that the lighting changes on the car and that the road retains its grain. Compare Driver and Garmin, then play a pass in Trackside. Seeking to the same time should recover the same shot, sun position and weather phase. On High, verify that motion blur stops on pause or with reduced motion enabled. Check Medium and Low with the same lap to confirm that the track remains legible without local reflection targets.
