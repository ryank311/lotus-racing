// A short circle, with no recorded data or downloaded assets.
import type { ReplayLap, ReplayScene, ReplayTrack } from '../../src/shared/replay'
import { latAt, lonAt, makeFrame } from '../../src/renderer/replay/geo'

export function circuit() {
  const area = { north: 36.56, south: 36.54, west: -79.22, east: -79.2 }
  const frame = makeFrame(area)
  const count = 480, radius = count / (Math.PI * 2)
  const dist = Array.from({ length: count + 1 }, (_, i) => i)
  const lat = dist.map(d => latAt(frame, radius * Math.sin(d / radius)))
  const lon = dist.map(d => lonAt(frame, radius * Math.cos(d / radius)))
  const track: ReplayTrack = {
    trackName: 'Test circuit', configName: null, meanLineGuid: 'circle',
    totalDistM: count, widthM: 10, line: { dist, lat, lon }, area, sectorsM: [0],
    corners: [{ name: 'Bend', turn: '1', startM: 35, apexM: 65, endM: 100, direction: 'right' }],
  }
  const scene: ReplayScene = {
    sessionGuid: 'test', sessionStart: '2025-06-20 12:30:00', units: 'metric', track,
    vehicle: { guid: null, make: null, model: null, year: null, key: null },
    laps: [], ghostCandidates: [],
    conditions: {
      description: 'Partly Cloudy', temperatureC: 23, humidityPct: 50, windMps: 7.2, windFromDeg: 280,
      surface: 'unknown', localStart: '2025-06-20 12:30:00', utcStart: '2025-06-20T16:30:00Z',
      utcOffsetMin: -240, utcOffsetEstimated: false,
    },
  }
  const lap: ReplayLap = {
    sessionGuid: 'test', lap: 1, label: 'One lap', durationMs: count * 40,
    dist, lat, lon, timeMs: dist.map(d => d * 40), altM: dist.map(() => 100),
    speedMps: dist.map(() => 25), accelX: dist.map(() => 0), accelY: dist.map(() => 625 / radius),
    headingDeg: dist.map(() => null), car: null,
  }
  return { track, frame, scene, lap }
}
