# Catalyst Coach

TypeScript/Electron port of the Python `catalyst_gui` + `garmin/` pipeline.
Pulls Garmin Catalyst session telemetry, loads it into DuckDB, generates
coaching briefs, and shows everything in a React-based desktop UI.

## Run

```bash
npm install
npm run dev          # launches Vite + Electron
npm run dev:server   # launches Vite + the headless server (no Electron)
```

For browser development, run `npm run dev:server` and open
`http://127.0.0.1:5173`. Vite hot-reloads the React UI and proxies `/api` to the
server on port 3210. The server runs TypeScript directly with `tsx` and restarts
when files in `src/main`, `src/garmin`, or `src/shared` change, including code
used by per-user workers. No separate build is needed. Ctrl+C stops both.

The `CATALYST_SERVER_HOST`, `CATALYST_SERVER_PORT`, and
`CATALYST_SERVER_DATA_DIR` environment variables also work in development;
Vite's API proxy follows the configured server host and port. By default this
uses the same driver workspaces as `npm run server`. Set
`CATALYST_SERVER_DATA_DIR` to a separate directory for isolated development data.

## Remote / headless server

For a persistent NAS installation and private phone access, follow the
[Synology Docker deployment guide](deploy/README.md).

Catalyst Coach can serve the complete UI to phones and other computers. Each
driver name gets a separate workspace containing its own DuckDB database, raw
sessions, Garmin token/config, AI coaching history, Garage profiles, track
edits, and settings.

Garage profile Markdown seeds DuckDB once, when a workspace first accesses
Garage or generates coaching context. From then on, Garage and AI prompts read
the workspace database, and edits save only to that database. Seed `.md` files
are left unchanged. Telemetry reloads preserve Garage data and coaching history;
include the workspace database in backups to retain saved edits.

On login with a valid Garmin session, sync automatically refreshes all session
overviews and downloads missing telemetry for the latest 20 sessions. Selecting
older sessions downloads and stores their details on demand. Overview's
**Sync now** repeats the recent sync; its caret offers **Sync All** to download
the entire archive. Already downloaded telemetry is reused.

```bash
npm install
npm run server -- --host 0.0.0.0 --port 3210 --data-dir /path/on/your/nas/catalyst-coach
```

Then open `http://<server-address>:3210` and enter a driver name. Entering a new
name creates the account; entering the same name on another device opens the
same data. There is intentionally no Catalyst-server password. Garmin sign-in
is separate and is still required before that driver can sync telemetry.

The packaged desktop app starts this server automatically on port 3210. Its
window is a client of the same server, so log into the same driver name on the
desktop and phone to share live sync progress and data.

When upgrading an existing desktop installation, the app copies its database,
raw sessions, Garmin tokens, AI settings, coaching history, Garage profiles,
track edits, and settings into a **Desktop** driver workspace. The login screen
prefills that name; use it on other devices to open the imported data. If that
name already exists, the app chooses **Desktop 2**, etc., without merging or
overwriting accounts. The original desktop files are retained. The import is
performed once, before opening the old database or starting the server; if it
fails, the desktop falls back to its original workspace and logs the error.

Environment equivalents are available for unattended services:

```bash
CATALYST_SERVER_HOST=0.0.0.0 \
CATALYST_SERVER_PORT=3210 \
CATALYST_SERVER_DATA_DIR=/path/on/your/nas/catalyst-coach \
npm run server:start
```

`server:start` expects `npm run build` to have already been run; `npm run
server` builds first. Keep this passwordless service on a trusted LAN or behind
your own authenticated reverse proxy—do not expose it directly to the public
internet. Back up the configured data directory to preserve every user.

`CATALYST_DATA_DIR`, `CATALYST_DB_PATH`, and `CATALYST_REPO_ROOT` remain local
desktop/CLI overrides. HTTP workers always keep data inside their driver's
workspace; use `CATALYST_SERVER_DATA_DIR` to relocate the server's workspaces.

## Comparing against other drivers

**Analysis → ⇄ Compare** overlays other drivers' sessions on your own. The
picker lists the other drivers on the server and their sessions on your
layout, in the same format as the Sessions page, with each session's best lap
and its gap to yours. Sessions on other layouts, without downloaded telemetry,
or already in your analysis are shown but cannot be picked. You can compare up
to 4 drivers and 20 sessions per driver. The choice is kept in the URL
(`compare=<driver>:<session>`), in the sidebar's link back to Analysis, and in
any coach report run with it.

Their laps use your lap filter, and each driver has one colour (yours are
orange):

- Speed, time-delta and long-G charts and the map overlay their laps. Every
  reference line (fastest lap, theoretical best, Garmin optimal) stays yours.
- A **Driver comparison** card shows each driver's best, theoretical and
  average lap and top speed, where the time goes split by split, and each
  corner on everyone's fastest lap.
- The segment heatmap shows **All drivers** (every lap against the best
  plausible split by anyone) or **Your laps**. "Implausibly fast" is judged
  within each driver's own laps.
- G-G draws one cloud and p95 circle per driver. The corner, braking and
  consistency charts add each driver's fastest lap (or spread) in their colour.
- **Ask Coach** sends them too: the packet measures each driver on your corner
  complexes (`driver.D1.*` evidence) and the coach uses their best passes as a
  second reference. Focus items are still measured on your laps only.

The stat strip, your own heatmap, and the AI coach's focus tracking describe
only your laps.

Each driver's backend owns its database, so the server asks the compared
driver's backend for a read-only export of the selected laps
(`compare:export`, which never syncs or downloads) and hands it to yours. The
desktop app does the same through the local server it starts, so its own
workspace can be compared against that server's drivers.

## Corvette PDR videos and car data

A Corvette Performance Data Recorder (PDR) writes its telemetry inside each
`PDR_####.mp4` (on its SD card or USB drive, in `DCIM/100PDR02`): a data track
named "Cougar PDR 2.0" (sample format `marl`) of 16-byte records, each a
channel number, a signed value and a 100 ns timestamp on the video's own
timeline. `pdrFile.ts` reads it straight from the MP4's sample table (no
ffmpeg; a 3 GB video costs a few MB of reads).

The track's sample description (`stsd` → `marl` → `mrld`) also holds the
PDR's own table of its channels: one 448-byte entry per channel with its
number, name, unit, logging period, and the scale and offset to SI units
(the table Cosworth Toolbox reads). A C8 Z51 lists 66 channels. Each video is
decoded with its own table; `shared/pdr.ts` names the ones the app uses
(`PDR_CHANNELS`, by the PDR's name) and keeps the C8's table for videos
stored before the table was read. Decoded: speed, engine RPM, throttle and
brake pedal (%), gear, steering angle, the four wheel speeds, lateral and
longitudinal G, GPS position/heading/altitude, odometer, the PDR's lap
counter, the four **tyre pressures and temperatures** (the TPMS sensors:
4 kPa and 1 °C steps, 1 s), engine oil, coolant, transmission oil, intake and
outside air temperatures, oil pressure, fuel level, battery voltage and the
ABS/traction/stability flags. The rest (clutch, boost, the PDR's CPU and SD
card) stays raw.

**Import** (sidebar, ⌘9) takes one or more
videos. Each is matched to the Garmin session it was recorded in, without
choosing one:

1. Sessions near the PDR's clock are candidates. The PDR writes local time;
   whole-hour clock errors are tolerated. A candidate's telemetry is
   downloaded first if it is missing.
2. The car's speed is matched against each session's Garmin speed, second by
   second over the whole overlap (lap times differ, so this finds the right
   lap), then the PDR's GPS track against the Garmin positions to a few
   hundredths of a second (`pdrAlign.ts`).
3. The best match wins. A video that matches nothing (for example, the car
   never moves) is kept unattached with the reason, and can be matched again
   or attached to a session from that day by hand on the Import page.

**Session Review → Attach PDR video** attaches to that session only.

Uploads go up in 32 MB pieces (Cloudflare limits a request body to 100 MB),
and the server decodes and matches in the background while the page polls
(a proxied request may not take longer than 100 s). Videos are private to
their driver's workspace (`garmin/data/videos/<id>.mp4`) and are served with
range requests so the player can seek. The desktop app in development
(Electron IPC) copies the picked file instead and plays it from
`catalyst-video://`.

What is stored, in the workspace database:

- `session_videos` — one row per video: file, recording clock, length, the
  session it is attached to, and the sync offset (session time = video time +
  offset), as matched and as adjusted by hand.
- `pdr_records` — every telemetry record, raw, so channels can be re-read or
  re-scaled later without the video file.
- `pdr_channels` — the video's channel table, as the PDR wrote it.
- `pdr_lap_samples` — the known channels on each lap's 1 m Garmin samples,
  with the video time at each metre (tyres and fluids included). Re-computed
  when the sync is nudged or the session's laps are reloaded.
- `pdr_lap_stats` — tyres, fluids, fuel and battery over each lap: first,
  last, lowest and highest.

`session_videos.decode_version` records how a video's lap data was decoded.
When decoding changes, raise `DECODE_VERSION` in `videoStore.ts`: on its next
start each workspace recomputes older videos from `pdr_records` in the
background (`redecodeVideos`), reading a missing channel table from the video
file. Nothing is re-uploaded.

Where it shows up:

- **Analysis** adds throttle, brake, gear/RPM, steering and rear-wheel slip
  (rears vs fronts, against a no-slip baseline taken from the session)
  charts for laps a video covers, then tyre pressure and tyre temperature
  (one tyre at a time) and fluids (oil, coolant, transmission temperature,
  oil pressure), and the lap video player (below). Each tyre and fluid chart,
  and each choice on it, appears only when a video logged it.
- **Session Review** shows the lap video player beside speed, the time gap
  and (with a PDR video) throttle, brake, gear and steering for the lap
  against a reference, and a table of driver inputs per corner: where braking
  starts, peak brake, coasting time, throttle pickup, lowest gear and
  steering. **Tyres and fluids by lap** charts each tyre's pressure and
  temperature and the hottest fluids across the laps, with a table of them
  at the end of each lap (and as the first lap started); clicking a lap plays
  it.
- **Import** lists every video with its session and laps, nudges the sync
  (±0.1/0.5 s) if the video runs ahead of or behind the charts, re-matches
  and deletes. Sessions with video are marked on the Sessions page.

## The lap video player

Session Review and Analysis share one player (`VideoDeck.tsx`), for PDR
and Catalyst videos alike:

- **Two laps at once.** Pick a lap and one to compare it with (another of
  your laps, the stitched optimal lap, or a compared driver's lap) and show
  them **side by side** (stacked when the player is narrow), **overlaid**
  (the second lap see-through, with an opacity slider on the picture), or
  as a **wipe** (the second lap over the first, cut at a handle you drag
  across the picture, or move with the arrow keys). The second
  video is kept at the same place on track as the first: its playback rate
  follows the speed ratio between the laps, and it jumps when it drifts by
  more than 0.35 s. Each video has a HUD with the lap, speed, time into the
  lap and, on the second, the gap at that point.
- **Linked to the charts.** Playing moves every distance chart's cursor and
  the map marker; hovering a chart while paused moves both videos there.
  Session Review's charts draw the two laps you picked, with corner labels,
  plus a gap chart (above zero: losing time). Without a comparison they use
  the fastest lap, or on the fastest lap the optimal one.
- **The lap strip** under the video shows the corners (click a number to play
  that corner, from 40 m before to 30 m after), the time gap between the two
  laps (shaded by who is ahead) and where you are; click or drag to move.
  ⏮ ⏭ (or [ ]) jump between corners; space plays, arrows step a frame
  (Shift: a second).
- **Play from the data.** Session Review's corner explorer (▶ Watch) and its
  corner inputs table, and in Analysis a heatmap cell (that lap's split) or a
  corner or segment named by the coach or the comparison panel, play or cue
  that stretch of track.
- In Analysis the player sits above the map, or across the page above the
  charts (⤢), where it stays in view while the charts scroll.

**Comparing drivers' videos.** A compared driver's export includes, for each
lap a video of theirs covers, the video's ID and where the lap starts in it;
Analysis places it on your distances from their lap timing. Their video
streams from their workspace (`GET /api/drivers/<name>/videos/<id>.mp4`, for
signed-in drivers; `catalyst-video://driver/<name>/<id>.mp4` in the desktop
app). Nothing is copied between workspaces.

## Garmin Catalyst session videos

The Catalyst records a video of every session on its SD card:

```
…/Android/data/com.garmin.racingcoach/files/RaceData/
  <DRIVER>/<Track name>/<CAR MAKE MODEL YEAR>/<YYYYMMDD>/<HHMMSS>/
    video_1.mp4             the whole session (1080p30, 1–2 GB; video_2.mp4… if split)
    optimal_lap_video.mp4   Garmin's render of the optimal lap
```

With the Catalyst connected over USB and opened in MacDroid, the card is at
`~/Library/CloudStorage/MacDroid-Catalyst/<SD card>/Android/data/com.garmin.racingcoach/files/RaceData`.
**Import → Garmin Catalyst → Choose RaceData folder** lists every recording on
it (the browser only reads names and sizes) and matches each folder to a
synced Garmin session (`src/garmin/catalystVideos.ts`):

- Same track name, same car (the session's make and model appear in the folder's
  car name), and the session starts between 3 minutes before and 30 minutes
  after the folder clock (in practice 8 s to 19 minutes after: the folder is
  created when the session is started on the device, the Garmin session when
  timing starts). Closest pairs win, and each session takes one folder.
- **Sync.** Garmin's lap times count from the folder clock (when the session
  was started on the device), but `video_1.mp4` starts at Garmin's session
  start, about 0.4 s late. So the video sits at
  `session start − folder clock + 0.4 s` on the lap clock; `video_N` follows
  the earlier parts. Neither the MP4 (video and audio tracks only, no
  creation time or data track) nor the synced telemetry
  (`start_time_utc_s` is the session start) records the folder clock, so the
  folder name is the link. Checked by matching the video's rotation (the
  horizon's sideways shift) against Garmin's turn rate (lateral g ÷ speed) on
  four sessions from 2025 and 2026: correlation 0.95–0.98, within 0.1–0.6 s
  of the rule. A video attached by hand to a session whose start does not fit
  the folder clock is placed at that session's start, with a note. The sync
  can be nudged on the Import page. Videos imported by earlier versions (at
  offset 0) are re-synced on startup, keeping any nudge.
- Recordings without a synced session are listed with the reason but cannot
  be chosen; sync that day, then choose the folder again.

The picker lists one row per day (date, layouts, number of sessions, size,
and what is new or already imported) with a checkbox for the whole day; open
a day to choose its sessions one by one. Every new matched session starts
selected, and the button shows the total before anything uploads. Garmin's
`optimal_lap_video.mp4` files are not offered: Session Review builds the
optimal lap from the session's own video instead (below).

Files go up one at a time through the same chunked upload as PDR videos,
carrying their device path
(`DRIVER/Track/Car/date/time/file`), which is stored as `source_path` with
`source` = `catalyst` or `catalyst-optimal`. The same path and size are never
stored twice, and choosing the folder again shows what is already imported.
Catalyst videos have no car channels: Session Review and Analysis show the
player and Garmin GPS speed, and the throttle/brake/gear/steering charts appear
only for laps with a PDR video (preferred when both cover a lap).

**The optimal lap** (Session Review's lap list, "◆ Optimal") is cut from the
session's video the way Garmin builds its own: each of Garmin's segments
(tiled end to end, as for the splits) from the valid lap that went through it
fastest, with the lap time being their sum. The player seeks from one lap to
the next at each cut, and the charts and elapsed time run on across the
joins (`stitchOptimalLap` in `src/renderer/components/carData.ts`). It needs
two valid laps in one video. On a wet 2026-09-22 session it came to 2:12.9
from laps of 2:21.6 and 2:22.9; Garmin's own optimal-lap render for that
session runs 2:11.3.

Upload speed is limited by MacDroid (about 20 MB/s) and by the path to the
server: through the Cloudflare domain, files travel over your internet
upload; through the Tailscale HTTPS URL on the same network, they usually go
directly over the LAN.

## 3D replay: track, terrain and car models

The Replay page drives a lap over real ground. Its data comes from three
places; all of it is built on the server and shared where it can be.

**The scene and the laps** come from the driver's own workspace (RPC
`replay:scene` and `replay:lap`, `src/garmin/replayData.ts`). The track is the
session's Garmin mean line (one point a metre), its width, the course's
corners from the shared track library, Garmin's primary sectors, and the area
to load terrain for: every mean line of that facility in the workspace (so
Full, Grand West and North share one terrain) plus 400 m. Ghost candidates
are the driver's 40 fastest valid laps from other sessions on the same
course, matched by Garmin's course ID. A lap comes back in time order with
GPS, speed, accelerations, GNSS altitude and heading; a lap measured along
another mean line (another device's, or one Garmin rebuilt) is moved onto
the scene's line (`meanLineAlign.ts`), and a lap a synced video covers carries
the same car data as Session Review. The scene also carries the session's
`conditions` for the replay's light: Garmin's weather text, temperature,
humidity and wind, the surface (the driver's correction in Session Review,
else read from the text), and the start on the track's clock and in UTC.
Starts are stored as the track's wall-clock time, so the UTC offset is
estimated from the track's longitude and, in North America and Europe, their
daylight-saving rules (`estimateUtcOffsetMin`). GNSS altitude is height above the WGS84
ellipsoid: at VIR it sits about 30 m below the terrain's heights, so place the
car on the terrain (`sampleTerrain`) and use altitude only for its shape.

**Another driver's lap** (the replay's driver comparison,
`src/garmin/replayDriver.ts`) comes the way Analysis's comparison does: each
backend reads only its own database, and the server goes between them
(`driverDirectory.ts`). `POST /api/driver-laps {driver, sessionGuid}` lists
the valid laps of one of their sessions (their backend's read-only
`replay:exportLaps`); RPC `replay:driverLap(sceneGuid, {driver, sessionGuid, lap, units})`
is always rewritten by the server into that driver's own export of the lap
(`replay:exportLap`: one valid, not excluded lap, on their mean line, with
their session's course and car and that mean line, thinned to 5 m), so a
renderer can never hand its backend telemetry of its own making. Your
backend checks the session is on the scene's course (Garmin's course ID:
mean lines are per device), moves the lap onto the scene's mean line
(`meanLineAlign.ts`, as for your own laps from another device) and returns it
as a `ReplayDriverLap`: a `ReplayLap` plus `driver` and `vehicle` (make, model
and the key that picks the car model and preset). Its car trace, when a
synced video covers the lap, carries their PDR channels and the video ID
with their name, so the player streams it through the existing driver video
route (`/api/drivers/<name>/videos/<id>.mp4`); the channels are decoded from
that same video. The access rules are Analysis's: signed in, another driver
on this server (never you, never an unknown name, which never creates a
workspace), who has synced telemetry, and a session whose telemetry is
downloaded in their workspace; nothing is synced or downloaded for you. The
desktop app reaches the same drivers through the local server
(`drivers:replayLaps`, and `replay:driverLap` resolving its request there).

**Terrain** (`src/garmin/terrain.ts`) is downloaded once per area from two
public-domain USGS services and kept for every driver:

- Elevation: [USGS 3D Elevation Program](https://www.usgs.gov/3d-elevation-program)
  bare-earth lidar, `3DEPElevation/ImageServer` (`exportImage`, float32
  GeoTIFF in WGS84).
- Imagery: [USDA NAIP](https://naip-usdaonline.hub.arcgis.com/) aerial photos
  via The National Map, `USGSNAIPPlus/ImageServer` (JPEG).
- Both are public domain; each build records their credit in
  `TerrainInfo.attribution` (“Elevation: USGS 3D Elevation Program (3DEP).
  Imagery: USDA NAIP via USGS The National Map. Public domain.”). The replay
  page does not show it.

An area is rounded outward to a 0.005° grid (at most 0.1° a side); the box is
the key (`t1_p36.545_m79.220_p36.575_m79.195`: south, west, north, east) and
exactly the area every product covers. Heights are fetched at about 1 m in
tiles of at most 1,500 px (USGS's gateway gives up on larger exports after
90 s), two at a time with retries, read by a small pure-JavaScript TIFF reader
(uncompressed float32 strips or tiles only), and resampled through each
tile's own GeoTIFF placement. The build keeps three products:

- `fine.f32`: heights at about 1 m, for `sampleTerrain` (the track surface);
- `grid.f32` / `grid.ctg.gz`: the renderer's mesh, at most 1,400 vertices on
  the long side; browsers get 16-bit steps between the lowest and highest
  point (a few millimetres), gzipped;
- `image.jpg`: the photo, at most 4,096 px on the long side (a phone's WebGL
  texture limit; NAIP serves up to 4,000), in one request so it never needs
  stitching. It is requested in exactly the area's proportions so the service
  keeps the box.

Both height grids are vertex grids: the first and last rows and columns lie
on the area's edges, so a mesh stretched edge to edge over the area puts each
height where it was measured. The photo's outer pixel edges are the area's
edges, the way a texture spans 0…1. VIR (Full Course area, 0.025° × 0.030°)
took 135 s to build from USGS: 2,786 × 3,343 heights in 6 tiles (39 MB
downloaded), a 937 × 1,400 mesh and a 3,330 × 3,996 photo (2.8 MB). Its heights
run 103–158 m.

Builds run one at a time and once per key; files land in a temporary folder
renamed into place. Downloaded tiles are kept until the build succeeds, so a
retry fetches only what failed. A failure is reported (with USGS's answer)
for a minute, then the next request tries again. Override the services with
`CATALYST_USGS_ELEVATION_URL` and `CATALYST_USGS_IMAGERY_URL` (each the
`…/ImageServer` URL; the tests point them at a local fake).

Server routes (signed in; Cloudflare cuts requests at about 100 s, so a build
never holds one open):

- `POST /api/terrain {area}`: 200 `{terrain}` when built, 202 while building
  (poll again), 502 with the error after a failed build;
- `GET /api/terrain/<key>/grid` and `/image.jpg`: cached for a year
  (`immutable`; the key changes with the build version);
- `POST /api/terrain/<key>/sample`: little-endian float64 `[lat, lon, …]` in,
  float32 heights out (NaN outside the area), at most 250,000 points a request.

**Car models** (`src/garmin/carModels.ts`) are `.glb` files (glTF 2 binary,
at most 300 MB) that drivers add in the Garage, shared by every driver. Each
has a name, a credit line (kept, never shown), the vehicles that use it
(`LOTUS EXIGE`, from Garmin's make and model) and its fit in the car (set in
the Garage; a new model starts from its vehicle's preset). Sketchfab writes the
title, author, licence and source into the file's `asset.extras`; an empty name
or credit is filled from them (“2006 Lotus Exige S” by Ddiaz Design
(CC-BY-NC-SA-4.0) · https://sketchfab.com/…). Uploads use the same 32 MB
chunks as videos; the server checks the glTF header and JSON chunk.

**Garage → a car → 3D model** (`pages/GarageCarModel.tsx`, the default tab of
`/garage/<vehicle>`; `?tab=files` is the car's context files) picks the model
the replay draws for that vehicle: any model of the library, or none (the
generic coupe scaled to the car's dimensions). Choosing one makes it the
vehicle's only model: `assign` adds the key to its `matches` and removes it
from every other model's, in one write (several matching models, as hand-
copied files can leave, resolve to the newest; `carModelFor` in
`shared/replay.ts`). The same panel uploads a model (straight away the car's
own, unless unticked), renames or deletes one, and fits the chosen one: nose
direction (yaw), length, position, the driver's eye and the Garmin camera's
mount, tilt and lens, previewed live and saved with **Save fit** (leaving
with an unsaved fit asks first). The viewer (`components/CarModelViewer.tsx`,
`carStudio.ts`; three.js loads only when it opens) draws the model exactly as
the replay fits it (`replay/car.ts`) on a plain floor in neutral studio light
with a studio environment map. Drag orbits, the wheel or a pinch zooms,
double-click resets; markers show the eye (cyan), the Garmin camera
(amber, with its field of view) and the data collector (green, with a drop
line to where the lap's line runs under the car), and **Driver's eye** /
**Garmin camera** look
through them (the Garmin view through the replay's lens, framed 16:9 like its
video) to check the fit; dragging there turns the head. Each vehicle card
names its model. `/garage?vehicle=<MAKE MODEL>` opens the driver's car of
that make and model.

A `.glb` copied into the folder by hand is registered at startup and whenever
the library is listed: checked the same way, named and credited from its
`asset.extras`, matched to the vehicles whose model word its title names
(“Exige”, “Corvette”), and left where it is. On the Synology install that
folder is `/media/shared/car-models` in the container, which is
`/volume1/docker/catalyst-coach/media/shared/car-models` on the NAS (the
server creates it; the container runs as uid 1000):

```bash
sudo cp 2006_lotus_exige_s.glb /volume1/docker/catalyst-coach/media/shared/car-models/
sudo chown 1000:1000 /volume1/docker/catalyst-coach/media/shared/car-models/*.glb
```

Routes: `GET /api/car-models` (each model with its file's `version` and
current size); `POST /api/car-models/uploads`, then
`PUT …/uploads/<id>?offset=` and `POST …/uploads/<id>/finish`;
`GET /api/car-models/<id>.glb[?v=<version>]`; `PATCH` and `DELETE /api/car-models/<id>`;
`POST /api/car-models/assign {vehicleKey, modelId | null}` (the Garage's
choice; returns `{models}`, the whole library). Desktop: IPC `carModels:*`,
`carModels:assign` for the choice. The `.glb` is served like a track model's
(below): cached for a year under its current `?v=` (the web client adds it
from the last listing), revalidated by `ETag` without it, as its
precompressed `.glb.br`/`.glb.gz` when there is a current one, else as it
is (byte ranges allowed); the server never compresses car models itself.

**Track models** (`src/garmin/trackModels.ts`) are 3D tracks, such as a
converted Assetto Corsa track, that replace the generated road and terrain
when a session's facility and layout match. Each is a folder copied in by
hand (there is no upload) under `shared/track-models/<id>/`, holding its
`.glb` files and a `track.json`:

```json
{
  "name": "VIR (Assetto Corsa)",
  "trackName": "Virginia International Raceway",
  "attribution": "…credits, kept for the record (not shown in the replay)…",
  "layouts": {
    "Full Course": { "files": ["vir-base.glb", "vir-full.glb"] },
    "North Course": { "files": ["vir-base.glb", "vir-trackday.glb", "vir-north.glb"] }
  },
  "georef": { "originLat": 36.56196, "originLon": -79.20697, "rotationDeg": -1.099342,
              "scale": 1.002667, "offsetM": [-60.819, -3.546, 161.681], "flips": { "x": false, "z": false } },
  "footprint": { "file": "footprint.png", "x0": -820, "z0": -1204, "cellM": 4, "width": 420, "height": 605 },
  "drivablePattern": null
}
```

`trackName` and the layout keys match Garmin's facility and configuration
names (case and punctuation aside). The georef places glTF coordinates on
the earth: `world = offsetM + rotY(rotationDeg) · (scale · glb)` in the
equirectangular frame around the origin (x east, y metres above sea level,
z south), the same projection as the replay's own frame. glTF nodes whose
`extras` say `drivable: true` (roads, kerbs, pits) or `ground: true` (grass,
earth) are the surface the cars sit on; `drivablePattern` (a regular
expression on node names) can add more. The footprint is a PNG mask (255 =
the model has ground) in glTF x/z; the public lidar terrain and photo are
drawn around the model as far field and sunk under it inside the mask.
A layout may also carry its road's `edges` (track limits), a few metres
apart along the direction of the race: `[[leftX, leftZ, rightX, rightZ], …]`
in glTF metres, placed by the georef like the model. The replay lines laps
up with them (**Align to track**, below); without them it uses Garmin's line
± half the width. For an Assetto Corsa track they come from each layout's
`ai/fast_lane.ai` (the AI line and its distances to the left and right
limits), about 3 m apart: ~200 KB of `track.json` for VIR's three layouts.

A folder is registered at startup and whenever the library is listed, once
its `track.json` parses and every file it names is present (`.glb` files are
checked to be glTF 2 binaries); a broken folder is logged once and retried
when it changes. The folder is only read. On the NAS:

```bash
sudo cp -r vir /volume1/docker/catalyst-coach/media/shared/track-models/
sudo chown -R 1000:1000 /volume1/docker/catalyst-coach/media/shared/track-models/vir
```

Routes: `GET /api/track-models` (each model with its files' versions) and
`GET /api/track-models/<id>/<file>`, only for files `track.json` names.
A `.glb` goes out as its precompressed sidecar when it has a current one
(`<file>.glb.br` for browsers that take brotli, else `<file>.glb.gz`; see
below), else gzipped from a copy made on first use (registration starts it)
in `track-models/.cache/<id>/`, else as it is; with `?v=<version>` the
response is cached for a year (`immutable`), without it the browser
revalidates (`ETag`). Desktop: `<data dir>/track-models/`, over IPC.
Draco and meshopt are not supported; `KHR_mesh_quantization`, WebP and
KTX2 (`KHR_texture_basisu`, from the compression step below) textures are.

#### Browser model cache

3D Replay and the Garage share a browser cache for track models, track
footprints and cars. Each visit checks the signed-in library listings. A
file's version comes from its size and modification time on the server.
Changing the Full Course layout, for example, keeps the shared VIR base
and other layouts. Updating a car's fit leaves its model file unchanged.

The web app reads Cache Storage directly on HTTPS and localhost. It saves
complete, versioned files and removes obsolete entries when the listing
changes. The loader counts only missing files toward download progress.
Even on a cache hit, the browser decodes the model and prepares the 3D view.
Clearing site data or browser eviction can cause a new download. If storage
is unavailable or full, playback still works through the normal HTTP cache.

#### Compressing models (offline)

The NAS never compresses a model itself (beyond the track gzip copy above,
made only when a file has no `.gz` beside it). Compress car and track models
once on a desktop with `scripts/compress-models.mjs`:

```bash
cd catalyst-app
npm run compress-models -- ~/models/vir ~/models/out/vir                 # every .glb in a folder
npm run compress-models -- ~/models/cars/*.glb ~/models/out/car-models   # or files
npm run compress-models -- ~/models/out/vir --sidecars-only ~/models/out/vir   # only .br/.gz, textures untouched
```

For each `.glb` it writes `<name>.glb` (same name) plus `<name>.glb.br`
(brotli 11) and `<name>.glb.gz` (gzip 9) to the output folder, and prints a
before/after table (file, gzip and brotli sizes, estimated GPU texture
memory) with the textures it left alone:

- Textures become KTX2 (`KHR_texture_basisu`): UASTC, zstd, full mip chains;
  the browser transcodes them to ASTC (iPad) or BC7 (desktop) at a quarter
  of the GPU memory of decoded PNG/JPEG/WebP. Colour slots are encoded as
  sRGB, normal maps in normal-map mode, metallic-roughness, occlusion and
  the like as linear; each is decoded back and its PSNR checked. Level 0 is
  resized up to a multiple of 4 when needed. `--keep <regex>` leaves
  textures by name uncompressed; `--rdo <λ>` trades a little quality for a
  smaller download (off by default).
- Unused texture coordinate sets (TEXCOORD_1…7 on the car models) are
  dropped (`--no-prune` keeps them); node, mesh and material names, extras
  and everything else are unchanged (checked after writing).
- It needs Node 22.15 or later (zstd) and the dev dependencies
  (`@gltf-transform/*`, `ktx2-encoder`, `sharp`). VIR's five files (~150
  textures) take about 10 minutes on a 12-core Mac: 3½ encoding on every
  core, most of the rest brotli 11 on the 94 MB base; the four cars, 3.
- The trade: textures stay near lossless (PSNR mostly 40–70 dB) and need a
  quarter of the GPU memory, but UASTC downloads larger than the WebP/PNG
  it replaces (VIR's files 27 → 94 MB brotli; the cars about the same).
  The browser can reuse each version across visits.

Then replace the originals on the NAS with all three files of each model,
keeping their times (`cp -p`; `mv` keeps them too). Stage them in
`/volume1/docker/catalyst-coach/*-incoming`, then:

```bash
sudo cp -p /volume1/docker/catalyst-coach/track-incoming/vir-*.glb* /volume1/docker/catalyst-coach/media/shared/track-models/vir/
sudo cp -p /volume1/docker/catalyst-coach/car-incoming/*.glb* /volume1/docker/catalyst-coach/media/shared/car-models/
sudo chown -R 1000:1000 /volume1/docker/catalyst-coach/media/shared/track-models/vir /volume1/docker/catalyst-coach/media/shared/car-models
```

A sidecar is served only while it is current: its mtime at least the
`.glb`'s (within 2 s) and, for the `.gz`, recording the `.glb`'s length (a
stale `.gz` retires the `.br` with it). Replacing a `.glb` without its
sidecars therefore serves the new file plainly (track models gzipped from
the cache) until it is compressed again (`--sidecars-only` will do). The
file's version changes with it, so browsers fetch it once. Compressed models
need the replay's KTX2 support (`replay/ktx2.ts`): three.js's `KTX2Loader`
with its Basis transcoder (WebAssembly), served from the app's own origin.
The transcoder builds functions from strings, which the renderer's CSP
forbids, so it runs in a worker of the app's own (`replay/basisWorker.ts`)
rather than KTX2Loader's `blob:` workers, which keep the page's policy; the
CSP itself is unchanged.

Models are third-party work under their own licences: never commit them, and
keep their credit lines. Terrain and models live with the media, not in the
database:

| | Server | Desktop (IPC) |
|---|---|---|
| Terrain | `<media dir or data dir>/shared/terrain/<key>/` | `<data dir>/terrain/<key>/` |
| Car models | `<media dir or data dir>/shared/car-models/` (`*.glb`, `models.json`) | `<data dir>/car-models/` |
| Track models | `<media dir or data dir>/shared/track-models/<id>/` (`*.glb`, `track.json`) | `<data dir>/track-models/<id>/` |

Both can be deleted at any time: terrain is downloaded again on the next
replay, and models must be added again.

## 3D replay: the page

**3D Replay** (sidebar, ⌘6) drives one lap on the track in three.js:
`/replay/<session>?lap=<index|optimal>&ghost=<session>:<lap|optimal>|driver:<name>:<session>:<lap>|none&view=chase|driver|garmin|both`.
Lap indices are the app's own (L3 is `lap=2`). Without a session it opens the
latest session with laps; without a lap, the session's best; without a ghost,
the best lap when you watch another (`ghost=none` turns it off). Session
Review links each lap and the video panel's lap here ("Watch in 3D"), and
the session itself (**3D Replay** in its header: the best lap).
three.js loads with this page (lazy route) and the Garage's 3D viewer only.

What you see: the car on the road with the speed-coloured racing line, an
optional ghost (translucent cyan, its own line, and the live gap at the same
distance: red when behind), the lap timer, speed, a g-meter oriented like
Analysis's G-G chart (the force the driver feels: braking up, a right-hander
to the left; with a 1.5 s trail), and with a
PDR video gear, RPM, throttle, brake and steering. The onboard video plays
picture in picture at the 3D car's distance (`car.videoT`, `replay/pipSync.ts`):
while playing it runs at the replay's rate and closes small drift by running
up to 25 % fast or slow, seeking only beyond 0.6 s; paused or scrubbed it
seeks directly. On iPhone and iPad (WebKit stalls the picture on every rate
change, and a seek decodes from the last keyframe) it keeps the replay's rate,
seeks only past 1 s of drift, aiming ahead by how long its recent seeks took,
and waits 1.5 s after a seek before another. It starts inside your tap on
Play; where the browser still refuses (Low Power Mode, an autoplay setting)
the video says "Tap the video to play it".

**Replay settings** sits directly below the player. Use it to show the
speed-coloured racing line, compare another lap's line, choose weather,
time of year and graphics quality, and switch coaching overlays on or off. The browser
remembers the line switches independently. **Controls** lists playback,
camera and comparison shortcuts.

**Racing another driver.** The Ghost picker has two lists: *My laps*, and
*Another driver*: a driver on this server (with telemetry; not you), then
their sessions on this course (the session library's rows, compact: date,
car, laps, video, best lap against their car's PB; Recent or Fastest), then a
lap (their best marked and focused). The choice goes in the URL
(`ghost=driver:<name>:<session>:<lap>`). Their lap is raced in their own car:
the shared library's model for their vehicle (as the Garage assigns it; the
placeholder from their preset without one), with their preset's size,
dynamics and data-collector position (`gpsM`), wheels rigged and the body on
its own springs, drawn solid with a faint tint and a name tag in their colour
(lavender, Analysis's second driver colour; **Tag … car** in **Replay settings**
turns both off). Where it overlaps your car (side by side on the same line)
it turns see-through until clear, so both lines stay visible. Their line is
drawn in that colour with its own Align to track fit; the timer shows the
live gap (the time between the laps at the same spot) and their speed, and
their onboard video plays as a second picture in picture when a video covers
their lap. The loading screen covers their lap and car; a lap that cannot be
loaded (a driver who is gone, a session no longer there or on another
course) leaves your replay running with a note and a warning on the picker.

**The compared car's own clock** (any ghost, yours or another driver's;
`replay/compare.ts`): its lap time is yours plus an offset. Its handle rides
above the scrub bar in its colour (a pin, with a band to yours): drag it
(or focus it and use ← →, ⇧ for a second) to move only that car along its
lap; your handle moves both and keeps the offset; play keeps it too. Under
the bar its clock reads, e.g., "Corvette −1.24 s · 3 m behind" (its car when
it is not yours, else the driver's name, or Ghost), with **Side by side**
(the offset that puts its centre level with yours on the track now: the
"two cars in turn 3" case in one click) and **Sync** (offset 0: both laps
from their starts). Before its start it waits on the line; past its finish
it leaves the track. [ and ] move it alone a tenth (⇧ a second).

**Both cars** opens automatically for a race against another driver. It
follows the pair along your car's heading, keeping both in frame and
moving higher as they part (near top-down 80 m apart). From about 90 m apart
it slides back to following your car, which it does alone past 150 m (or
with the other car off track). Drag to turn around them and tilt, wheel or
pinch to zoom.

**Trackside** follows your car from fixed cameras around the circuit. Each
shot lasts about four seconds. The camera pans and zooms through the pass,
leaving room ahead of the car. Its position depends on the lap time and the
ground profile. Seeking back to a pass brings back the same camera. There
are no drag and zoom controls in this view.

Space plays and pauses. ← → step a second (⇧ five). C cycles Chase,
Driver, Garmin, Both cars (when comparing) and Trackside. Scrub to any
point using the bar, which marks each corner's apex. The transport includes
the clock, camera selector and full-screen button. It overlays the bottom
of the view, with a second row when comparing. During playback it fades
when the pointer rests and returns on movement. On phones it sits just
below the view. The full-screen button (or F) uses the browser's own full
screen on desktop and iPad. Escape or F leaves. Where a page element
cannot go full screen (Safari on iPhone) the player fills the window.

While the replay loads, a loading screen covers the view: a ring that fills
as the session and lap, the track, the car and the GPU preparation finish,
with what each step is doing (only the current step on phones). The view
fades in once everything is placed and compiled (`engine.prepare()`), and a
new lap on the same track and car does not bring the loader back.

Drag the view to look around (mouse or one finger; the world follows the
pointer). From the driver's seat and the Garmin camera the head turns up to
±160° and tilts ±70°, relative to the car, so it stays turned through
corners. Chasing, the camera orbits the car (any direction, 5–80° above it)
and the wheel or a two-finger pinch sets its distance (3–40 m). A press
that moves under 5 px is a click, not a drag. Double-click (double-tap)
or **Reset view** goes back to the default camera; each camera keeps its
own offset when you switch. Drags start on the 3D view only (the HUD, the
scrub bar and the video are not part of it), never select text, and on a
phone the page still scrolls from outside the view.

**The track:** when a track model matches the session's layout (see track
models above) it is always used, with the lidar and aerial photo as the far
field around it. The car and ghost sit on the model's surface wheel by wheel
(kerbs too), and the racing and ghost lines follow it; its files stay in
memory while the app is open. Public data (the lidar, the aerial photo and
the road along Garmin's line) is only the fallback: for a layout without a
model, or when the model cannot be loaded (with a note).

**Coaching on the track** (RPC `replay:coaching`, `src/garmin/replayCoaching.ts`;
drawn by `replay/coachOverlay.ts`, page parts in `replay/ReplayCoaching.tsx`):
one point per coached corner, from the AI coach's Session Review report for
the session and the latest Analysis report that included it (priorities,
tips, focus items, apex and throttle targets, a suggested line), the
coach's previous focus measured on this session (its verdict), Session
Review's clear gains and regressions, and the session's own laps (the best
pass through a corner against the median, the largest few). Each point
carries every valid lap's brake, minimum-speed and throttle points and its
time through the corner, and the best pass's. On the track: a note floats
over each corner (only the next one or two along the track), stripes and
small boards mark where the best pass braked, reached its minimum and picked
up the throttle (cyan, green) and where this lap braked (orange, on the
other side of the road), the coached stretches light the road's edges in the
note's colour, and the best-sector line (your quickest lap through each of
Garmin's sectors; the coach's line in white when a report has one) runs
dashed in pink beside the racing line, with the lap's "Align to track"
shift. A callout shows each point as the car reaches it. The Coaching list
below **Replay settings** jumps the replay to 3 s before a corner. The
browser remembers the Coaching switch and the individual layers. If the
session has no coaching, follow the link to Session Review to request it.

The **Garmin camera** matches what the Catalyst's windscreen camera records,
so the 3D view and the onboard video compare frame for frame: the camera sits
at the top centre of the screen (per car), tilted slightly up, and the scene
is drawn through a 120° lens with barrel distortion (`replay/lens.ts`: drawn
wider into a texture, then remapped between rectilinear and fisheye), framed
16:9 like the video. The Exige's mount was tuned against a Catalyst frame on
VIR's front straight (horizon 58% down, the clam's humps 21% from the bottom).

How the world is built (`src/renderer/replay/`, framework-free; the page is
`pages/Replay.tsx`):

- `geo.ts`: local metres around the track (x east, y up, z south). The height
  grid is a vertex grid over the terrain box; the photo's UVs are linear in
  lat/lon.
- `road.ts`, `edges.ts`, `roadMesh.ts`: stations every metre along the mean
  line. Garmin's mean line is the average driven line, not the middle of the
  tarmac, so each station's edges are found in the aerial photo: along the
  normal, the run of grey tarmac (as grey as the tarmac under the line, not
  much darker; dry grass is nearly as light but never as grey), smoothed
  over ±12 m, with ±width/2 where the photo is unclear. At VIR the tarmac is
  found on about half the lap; its centre sits a median 0.4 m from Garmin's
  line and up to 3 m. Heights across the road come from `sampleTerrain`
  (the 1 m lidar), a running median (drops spikes such as a bridge deck)
  and smoothing. The generated road has aggregate, a worn groove, visible
  shoulders, edge lines, raised kerbs at the inside of each corner and a
  chequered start/finish line. VIR uses yellow and green kerbs.
- `terrain.ts`: the 1,400 px grid as one vertex buffer drawn in culled tiles,
  the photo draped on it, pressed just under the road and its verges and
  eased back to the lidar over a few metres, and a skirt down to a wide
  ground plane. `trees.ts` places four varieties of instanced trees over
  forest in the aerial photo, at least 15 m off the tarmac. Each canopy
  uses a pair of textured cutouts with a shared crown shape for lighting.
  `foliage.ts` colours leaves by species and position on both generated
  and converted circuits. `winterTrees.ts` loads bare branches on demand
  for known hardwoods and wide woodland backdrops. It keeps conifers
  green and retains the shape of unidentified trees and mixed shrubs.
  The same trees appear in the scene, shadows and local reflections.
- `lapPath.ts` and `engine.ts` preserve the lap time, position and heading
  along the measured line. The chase camera eases its heading and height.
  The driver's eyes stay with the seat, with some head stabilization over
  bumps. The Garmin camera moves with the windscreen.
  Resolution adapts to target 50–60 fps. WebGL context loss triggers a
  rebuild on constrained devices, which keep their textures on the GPU
  only. Leaving the replay releases the scene.
- `car.ts`: the model for the session's car is the one chosen for its
  vehicle key in the Garage (`carModelFor`: of several matching, the newest),
  else a generic coupe scaled to the preset. A model is centred, turned
  (yaw), scaled to its length and nudged (offset) by its fit, including the
  Garmin camera's mount, tilt and lens (`dashcamM`, `dashcamPitchDeg`,
  `dashcamFovDeg`) and the data collector's position (`gpsM`; absent, the
  car's preset, the passenger's dash). The lap's positions are where the
  Catalyst unit's GPS went, so the engine puts that point of the car on the
  line (`toCarCentre`): a unit on the passenger's dash draws the car beside
  its line, as it was; the racing and ghost lines stay on the GPS track.
  **Track debug** shows the vehicle model and links to the **Garage**
  (`/garage/<vehicle>`) for selection and fitting. Tinted glass becomes
  clearer in the onboard views.
- `contact.ts` shades the road, kerbs and grass under each car. A tyre's
  shadow follows the upright and fades as the wheel leaves the ground.
  Blades of grass flatten beneath the contact patch.
- `coupe.ts` builds the fallback car, including its cockpit, moving
  steering wheel, mirrors and speedometer. The ghost shares the main
  car's geometry and has its own wheel and body transforms.
- `suspension.ts` samples the surface at each wheel, including the raised
  kerbs on generated circuits. The tyre footprint can bridge a narrow
  groove. Four wheel masses, springs and dampers support a common body.
  Braking dive and cornering roll use some of the available travel, so
  the bump stops engage earlier at a loaded wheel. The car preset sets
  ride frequency, damping and lean per g. The Exige preset models the
  track car’s Nitron Race setup with separate front and rear springs,
  low-speed compression, high-speed compression and rebound. The 550 and
  700 lb/in springs and approximate motion ratios in the Lotus setup
  notes give estimated ride frequencies of 2.57 Hz front and 2.72 Hz rear.
  The damping curves, travel limits, tyre deflection and camber are visual
  estimates. Other cars keep their existing response, including cars that
  use the Exige’s dimensions as a fallback.
  The solver runs at 240 Hz in lap time
  and reconstructs up to two seconds of history when seeking. It changes
  neither the racing line nor the timing used for coaching.
- `wheels.ts` and `motion.ts` move the hub assemblies and turn the front
  wheels. Where the model has a distinct steering wheel, the rim and
  spokes rotate around its column. A recorded steering channel takes
  priority over the estimate from curvature and wheelbase. Brake lamps
  use the recorded pedal, including an explicit zero. Without a pedal
  channel, sustained deceleration triggers the lamps. Models without
  separable wheels still follow the sprung body over the road.
- `weather.ts` and `sun.ts` use the circuit location and the time ten minutes
  into the session to position the sun. A minimum elevation of 4° preserves
  visibility. Garmin's description, humidity and temperature determine
  cloud cover, rain and visibility. Recorded surface conditions take
  precedence over estimates from rain, drizzle or mist. In fall the leaves
  turn over about five weeks, by the date and the circuit's latitude
  (late October at VIR). Choosing Fall by hand shows the peak.
- `sky.ts`, `clouds.ts` and `atmosphere.ts` combine the Preetham sky model
  with drifting layers of cloud. Sunlight, cloud shading, height-dependent
  haze and the reflection environment share a sun direction. The renderer
  filters the sky over surrounding woodland and ground for ambient lighting
  and reflections. A car reflects tarmac below it, then grass and trees.
  A solid cloud deck takes away the sun's sharp highlights and raises the
  exposure. AgX tone mapping rolls off bright highlights.
- `precipitation.ts` draws wind-driven rain and tyre spray. A wet road can
  produce spray after the rain stops. In onboard views, `surfaces.ts`
  draws water beads on the outer panes of models with transparent glass.
  Droplets, wind and clouds follow the lap clock, including pause, slow
  motion and seeking.
- `reflections.ts` adds local reflections on High. Exterior views update
  one face of a cube around the car per moving frame, refreshing all six
  after large jumps. Driver view renders a wider view behind the car
  for reflective mirrors, including a solid rival. A wet road reflects
  nearby structures and cars across the contact plane under the tyres.
  The reflection fades where the road curves away from that plane.
- `occlusion.ts` works out, once per car model, how much sky and ground each
  vertex can see past the rest of the car, so wheel arches, ducts, sills and
  the cabin are shaded. It takes about 0.1–0.3 s at load and costs nothing
  per frame. Phones and tablets skip it.
- `trackside.ts` selects the camera positions. `photography.ts` adds
  contact shading, highlight glow and a short shutter effect on High.
  Trackside also focuses on the passing car. Pausing or enabling reduced
  motion stops motion blur. Garmin keeps its calibrated lens.
- `shadows.ts`: the sun's shadows in three maps. The sun's own map follows the
  car and holds only the cars (24 m, drawn every frame); a region map (300 m
  ahead of the camera, snapped to whole texels in the light's frame so edges
  never swim) holds the track's trees, buildings and barriers and is drawn
  again only when the camera has moved ~60 m; a far map covers the whole
  track once per sun. The region and far lights sit on a layer the view never
  draws, so no material lights with them: their maps are drawn by a pass of
  their own and read only by the world's shaders. Overcast shadows are soft
  and faint; under a full deck the maps stop drawing. Car glass casts and
  takes no shadow.
- `surfaces.ts` shades tarmac, paint, kerbs, grass, foliage and other objects
  by surface kind. The asphalt uses a packed relief and colour map, with
  patchy roughness, wear and ripples in pools on relatively flat ground.
  The grass draws its colour from the terrain, with clumps, short blades,
  dry tips and directional mowing stripes. See [material sources and
  renderer checks](docs/replay-materials.md).
  Car glass shows its reflections at full strength over a thin tint.
  `car.ts` corrects imported tyres and glass that are marked as metal.
- `racingLine.ts` finds the smoothest line round an imported circuit from its
  road edges. The road is darker and smoother along it, most where cars brake
  and turn, and paler with dust to either side. It is the same for every lap.
- `foliage.ts` treats the filtered transparency of wire fences as the fraction
  of each pixel covered by the mesh. This keeps the view through a fence
  continuous as its links become smaller than one pixel. The solid posts
  and the cut-off used for shadows stay as authored.
- `grass.ts`, `grassTiles.ts`: a dense field of grass blades around the
  camera on both generated and imported circuits, inspired by SimonDev's
  three.js grass and Ghost of Tsushima's grass. The ground around the camera is drawn from above
  into a small float map (height, how grassy, brightness), again before the
  field could reach past it (High: 1024² over 180 m): nothing grows on
  tarmac, kerbs, sand, clay or under buildings. A mask of it per 2 m tile
  (any turf, the ground's height range) is read back without waiting, so
  tiles without turf are never drawn and the rest are culled at their real
  height. Each frame the tiles in view are listed nearest first by tier, and
  each tier is one instanced draw of a tile's blades: on High six (to 4.5 m
  blades in three segments, to 13 m in two, then single triangles to 50 m),
  on Medium four (to 34 m). A tile's blades are blue noise (best candidate,
  every first n spread evenly), mirrored and turned by the tile, so no rows
  line up; each blade drops out by its rank as the density falls with
  distance (1,550 per m² close to the camera on High, fewer and slightly
  wider further out). A tile changing tier retains
  its blades, and each eases into the next tier's shape before it does.
  Blades take their height (4–14 cm), lean, turn and shade from hashes and
  two noise samples turned apart (tufts of 30–50 cm with no grid), turn
  partly to face the view so none thins to nothing edge on, are dark at the
  root and yellow-green at the tip in the ground's own turf colour, sway with
  the session's wind in gusts that roll across the field, take the shadows
  (one filtered tap a map) and cast none, and are drawn before the world so
  the turf behind them is never shaded. Low keeps the ground texture
  and colour variation without drawing individual blades.

**Align to track** is under **Track debug → Car placement**. It starts on
and the browser remembers the choice (`replay/align.ts`).
The Catalyst's GNSS is uncorrected, and its
position carries an offset that holds through a lap and drifts slowly over a
session. At VIR, over 394 laps of 60 Full Course sessions measured against
the Assetto Corsa road, the offset is a median 2.2 m and up to 5.8 m (laps of
one session agree to about 0.5 m), while the model's own error is a metre
at most (no stretch where every session runs off its road; the georef was
fitted to Garmin's mean line, RMS 2 m). Drawn as recorded, a lap runs onto the grass
where the driver used an edge. So each lap and the ghost are shifted, each
as a whole, by the smallest translation that keeps the line on the road:
Gauss–Newton on the distance past the edges less 0.8 m (half a car), Huber
past a metre, ignoring points more than 15 m off, then again without points
still 3 m off (real excursions and the pit lane stay as they were), with a
light pull toward no shift and at most 6 m. The road is the track model's
`edges`, else the generated road's (Garmin's line and the tarmac edges found
in the photo). One fit per lap (~25 ms), no cost per frame; the car, its
line and the ghost's read the same shifted positions (`LapPath.setOffset`),
and an overlay drawn from a session's lat/lon uses `LapPath.toLocal` and
redraws on `ReplayEngine.onAlignment`. The panel says how far the lap moved
and how much of it was off the road before and after. Turn both placement
options off to see recorded GPS. At VIR the off-road part of a lap drops from a median 263 m to
7 m, and the position across the road agrees better with Garmin's own
camera-based `lateral_position` (median difference 1.65 m → 1.02 m).

Without a track model or terrain data, the road follows the lap's GPS
altitude. The surrounding ground interpolates those elevations between
stretches of track. The view labels this estimate and the illustrative
distant tree line. The first visit to a circuit waits
for the server's terrain build ("Building VIR terrain from USGS elevation
data…", about 2 minutes); later visits load in a second or two.

**Use Garmin lane position** adds a local correction to **Align to track**.
Enable it under **Track debug → Car placement** for any camera.
It starts off and the browser remembers the selection. The **Garmin**
camera (`view=garmin`) only changes the viewpoint.

**Lane width** defaults to Garmin's fixed course width (10.64 m in the VIR
data). The other choices are the model's average (11.1 m on VIR Full)
and its width at each point. Replay interprets `lateral_position` as a
share from left to right and uses `(0.5 − share) × width` metres left of
the model's centre as the device's target. The fixed scale is an estimate
based on the recorded width. Garmin's exact calculation is unconfirmed.

`replay/trackFrame.ts` relates distances on Garmin's mean line to the
model's centre line, bridges isolated edge spikes and smooths across the
start/finish line. Even a fixed scale can move the target abruptly when
one side widens. For driven laps, `replay/lanePlacement.ts` therefore keeps
the recorded motion and smooths just the sideways correction in world
coordinates. It uses up to three seconds on either side of each sample.
Missing readings contribute no correction. Disagreements above 20% of
the course width have progressively less influence, reaching zero at 40%.
The path can still leave the road. With no lane channel or a poor match
between the two tracks, the usual GPS setting applies.

Garmin's optimal laps can join sections with different GPS offsets. Where
available, recorded acceleration supplies the short-term motion between
lane observations on these composite laps. Placement is computed separately
for each lap and ghost. Lap timing and video sync stay unchanged. Racing
lines follow the device, the car's mount offsets its body, and suggested
lines take the same correction at the same distance.

**Track debug** starts collapsed at the bottom of the replay page.
Expand it to inspect placement, compare the model with the recorded path,
or mark spots on the track (`replay/TrackDebugPanel.tsx`, `trackDebug.ts`,
`flyCamera.ts`).

- **Fly camera** (or N): a free camera over the track while the lap plays.
  W A S D move along the view, E and Q rise and sink, Shift is faster and Alt
  slower, the wheel sets the speed; a click on the view locks the pointer
  for looking (Esc frees it; a drag turns it on a touch screen). Picking a
  camera, or N again, leaves it.
- **Overlays**, lines a little above the ground (hills still hide them):
  the track model's road edges (track.json `edges`, what Align to track and
  the coaching marks use), its centre and a cross-section every 20 m
  (yellow); Garmin's centre line (cyan); each lap's GPS as recorded, before
  the shift (red, the compared lap's pink); the path of each car's centre
  including the device mount, coloured by the car's side against the model's
  edge: green inside, amber within 0.5 m, red over, magenta a car's width
  off; and the track model as wireframe.
- **Readout** on the view: metres along the lap, the model's road width
  there, the car's offset from its centre and how far its side is inside or
  over the edge, where Garmin's line sits across the model's road, and the
  total GPS correction at this point.
- **Flags** (Flag this spot, or M): marks where the car is, as a post on the
  track and a line in the panel (click to go there), kept on the device per
  track. **Copy report** puts them in words (corner, offsets, widths, shift)
  for fixing the data.

For a placement check, pause at a visible road edge and compare the onboard
footage with **Chase**. Switch lane placement on and off at the same time.
The readout estimates body clearance using half the car's width. It cannot
establish exact tyre contact or account for inaccuracies in the model's edges.

**Weather** in **Replay settings** defaults to **Auto**.
**Sunny**, **Overcast** and **Wet** preview conditions at the session's
time of day. **Golden hour** previews evening sunlight about 7° above
the horizon on the same date. Previews leave the recording unchanged.

**Time of year** defaults to **Auto**. It uses the main lap's local
session date at the track. In the northern hemisphere, spring starts on
March 1, summer on June 1, fall on September 1 and winter on December 1.
The southern hemisphere shifts these seasons by six months. A missing
date defaults to summer. Select a season to preview the trees, grass,
lighting and reflections without changing the weather, surface or sun
position. Choose **Auto** to follow the lap date again.

**Graphics** defaults to **Auto**, which starts on High on standard devices
and Low on constrained ones. As frame rate falls, Auto can lower
resolution and detail. **High** adds denser blades, distant shadows and,
on standard devices, local reflections and camera effects. **Medium**
keeps lighter grass and shadows with sky reflections. **Low** uses
textured ground, smaller shadows and no Garmin lens multisampling.
The browser remembers weather, time of year and graphics independently.

**iPhone and iPad** (`replay/budget.ts`): every browser there is WebKit, and a
tab over its memory budget is reloaded ("A problem repeatedly occurred"); the
AC track and the #313 car are about 1 GB of textures and render targets on the
GPU at 2 × resolution, plus two thirds of that again in CPU copies. So an
iPhone or iPad (an iPad asking for desktop sites included, by its touch
screen; or a device reporting 2 GB or less) gets a constrained profile: track
textures decoded straight to at most 1024 px (three at a time), the car's to
2048, the aerial photo to 2048; the CPU copies of textures and of the track's
geometry dropped once on the GPU, and the downloaded model files once parsed;
at most 1.5 × resolution; and Auto on Low. In Chrome at an iPad's 1366 × 1024
× 2 that takes the WebGL allocations from 0.94–1.11 GB to 0.53–0.55 GB and the
CPU copies from 670 MB to 8 MB (the page's process from 800 MB to 150 MB).
`localStorage['catalyst:replay-profile']` overrides it: `ios` (this profile
anywhere, for testing), `low` (without the iOS video handling) or `standard`.

Debugging: in `vite` dev, or after `localStorage['catalyst:replay-debug'] = '1'`,
the timer shows the frame rate, O toggles an orbit camera, and
`window.replay` is the engine.

## CLI scripts (run individually without the GUI)

```bash
npm run fetch        # pull all sessions from Garmin
npm run load         # load downloaded JSON+protobuf into DuckDB
npm run corners      # detect corners on a meanline
npm run brief -- --last 5         # write the coaching prompt (system prompt, context, packet) as Markdown
npm run brief -- --last 5 --csv   # also write sessions, laps and per-complex phases as CSV
```

## Package

```bash
npm run package      # build + electron-builder, output to release/
```

## Data location

By default the app reads from `../garmin/data/` and `../garmin/config.json`
(sibling to the Python project) so the existing data set is reused.
Override with the `CATALYST_DATA_DIR` env var.

## AI Coach providers

Choose Anthropic or OpenAI in **Overview → AI Coach**, select a model, and add
the API key for that provider, then click **Save AI settings**. Keys are stored
only in DuckDB. Server logins share one `ai_provider_keys` table in
`<server-data-dir>/catalyst-app.duckdb`, accessed through the existing DuckDB
helpers by the server process. Provider/model preferences remain per driver.
The UI shows whether each key is configured without returning the saved secret;
replacing or removing a key affects all server logins. Desktop fallback uses
the same table in its existing workspace database.

On startup, legacy keys are imported from driver `garmin/config.json` files and
removed from those files after a successful database write. Existing database
values take precedence; otherwise the most recently modified config with a key
wins per provider. Back up the entire server data directory, including the root
database, to preserve these shared keys.

Anthropic offers Fable 5.1 (`claude-fable-5-1`), Opus 5.5 (`claude-opus-5-5`),
Sonnet 5.5 (`claude-sonnet-5-5`), Opus 5 (`claude-opus-5`), Sonnet 5
(`claude-sonnet-5`), and Haiku 4.5 (`claude-haiku-4-5-20251001`). Older saved
Opus/Sonnet 4 selections are upgraded to the 5.5 models.
OpenAI supports Astra (`gpt-6-astra`), Sol (`gpt-5.6-sol`), and Terra
(`gpt-5.6-terra`) through the Responses API.

Every model that has an effort setting runs at x-high. Anthropic models with
adaptive thinking get auto tool choice (Fable 5.1, Opus 5.5 and Sonnet 5.5
reject forced tool use), a strict report schema, summarized thinking in the
progress log, and one retry if they answer in prose instead of calling the
report tool. Output is capped at 100K tokens for Anthropic (thinking included)
and 64K for OpenAI; a run may take up to 30 minutes.

## How AI coaching works

Code computes every number; the model interprets. `src/garmin/coachPacket.ts`
builds a packet from valid laps only (Garmin-flagged and Session Review
exclusions are dropped), narrowed by the lap filter: Top 10, 5 or 3 overall,
Session bests, or Top 3 per session:

- **Corner complexes** run from one braking zone to the next. They are derived
  from the layout's fastest valid lap and saved with the layout in the shared
  track library, editable on the Tracks page. A complex stores only its
  boundaries (and any name you type); its corner list and default name come
  from the current corners, so renaming a turn updates the coach immediately.
  Saving corners re-derives complexes the app derived, but keeps ones you edited.
- **Track layouts** (named corners, segments, complexes) are shared by every
  driver: one layout per course (Garmin's track configuration ID), in the
  track library (`src/garmin/trackLibrary.ts`). On a server it lives in the
  server's `catalyst-app.duckdb` and user workers reach it over private
  process IPC; the desktop app keeps it in the workspace database. Each
  Catalyst device records its own mean line for a course, so a layout's
  positions are stored along the line it was drawn on and moved onto each
  driver's own line on read and back on save (`src/garmin/trackStore.ts`,
  `src/garmin/meanLineAlign.ts`). `tracks/*.yaml` files are seeds only: a
  course with no layout is imported from its YAML once; after that the YAML
  is never read or written for it. Layouts that workspaces kept before the
  library are copied in once (on the server's first start after upgrading):
  the one with the most corners wins a course, and edits made since are never
  replaced.
- **Phases per complex:** braking point, peak deceleration, brake release,
  minimum speed and where it happens, throttle pickup, coasting distance, and
  speed 100/200 m after the minimum (`src/garmin/lapPhases.ts`; braking and
  throttle are inferred from longitudinal g).
- **References:** fastest lap, ideal lap (plausible complex bests), all-time PB
  for the car and layout, and Garmin's optimal lap.
- **Evidence IDs** label every figure. The report schema only accepts those
  IDs, complex IDs, metric IDs and lap IDs, so the app can render numbers and
  reject invented ones.

The model returns one to three focus items, each tied to a metric. The app
turns them into targets (halfway to, or matching, the driver's best pass) and
checks them automatically on later sessions: on Session Review, on the
Overview dashboard, and in the next coaching prompt. Garage documents reach the
coach only when enabled under Garage → AI coach context (Car.md, driver/coach
notes and the current track guide by default; research sections are
stripped). Session notes (tires, pressures, setup, traffic) from Session Review
are included too.
