// What the sky and the track look like for a session: the sun where it stood
// at the session's start, the cloud and haze Garmin's weather text implies,
// and how wet the surface was. Pure: the atmosphere (atmosphere.ts) turns a
// look into lights, a sky and fog.

import { estimateUtcOffsetMin, type ReplayConditions, type ReplayScene } from '../../shared/replay'
import { sunPosition, type SunPosition } from './sun'

/** The weather to show: the session's own, or one of the looks to check. */
export const WEATHER_CHOICES = ['auto', 'sunny', 'golden', 'overcast', 'wet'] as const
export type WeatherChoice = typeof WEATHER_CHOICES[number]

export const SEASON_CHOICES = ['auto', 'spring', 'summer', 'fall', 'winter'] as const
export type SeasonChoice = typeof SEASON_CHOICES[number]
export type Season = Exclude<SeasonChoice, 'auto'>

export interface Look {
  /** What it is, for the page ("Cloudy", "Sunny"). */
  label: string
  season: Season
  /** How far the leaves have turned, 0 (green) – 1 (peak colour); only in fall. */
  autumn: number
  sun: SunPosition
  /** Fair-weather cumulus over a clear sky, 0–1 of it. */
  cumulus: number
  /** A grey deck over the whole sky, 0 (none) – 1 (solid). */
  overcast: number
  /** Rain cloud: the deck darker and lower, 0–1. */
  rain: number
  /** The surface: 0 dry, 0.5 damp, 1 wet with standing water. */
  wetness: number
  /** Meteorological visibility, km (haze and mist). */
  visibilityKm: number
  /** Aerosol turbidity of the clear sky (2 crisp – 6 hazy). */
  turbidity: number
  /** Wind in m/s and where it blows towards (degrees from north). */
  windMps: number
  windToDeg: number
}

const CLEAR = { cumulus: 0.14, overcast: 0, rain: 0 }
// Garmin's weather texts (as at VIR: Fair, Mostly Clear, Partly Cloudy,
// Mostly Cloudy, Cloudy, Mist, Light Rain) to sky cover.
function skyFor(text: string): { cumulus: number; overcast: number; rain: number } {
  const t = text.toLowerCase()
  if (/thunder|storm|heavy rain|downpour/.test(t)) return { cumulus: 0, overcast: 1, rain: 1 }
  if (/rain|shower|drizzle|sleet|snow/.test(t)) return { cumulus: 0, overcast: 1, rain: /light|drizzle/.test(t) ? 0.55 : 0.8 }
  if (/fog|mist|haze|smoke/.test(t)) return { cumulus: 0, overcast: 1, rain: 0.15 }
  if (/overcast|^cloudy/.test(t)) return { cumulus: 0, overcast: 1, rain: 0 }
  if (/mostly cloudy|considerable cloud/.test(t)) return { cumulus: 0.7, overcast: 0.62, rain: 0 }
  if (/partly (cloudy|sunny)|scattered/.test(t)) return { cumulus: 0.42, overcast: 0, rain: 0 }
  if (/mostly (clear|sunny)|few clouds/.test(t)) return { cumulus: 0.2, overcast: 0, rain: 0 }
  return CLEAR // fair, clear, sunny, or unknown
}

/** Visibility from the text and humidity: humid summer air at VIR is hazy; mist is a kilometre or two. */
function visibilityFor(text: string, humidity: number | null, temperatureC: number | null, rain: number): number {
  const t = text.toLowerCase()
  if (/fog/.test(t)) return 0.8
  if (/mist/.test(t)) return 2.5
  if (/haze|smoke/.test(t)) return 6
  let km = 32
  if (humidity != null) km *= 1 - 0.65 * Math.min(1, Math.max(0, (humidity - 35) / 65)) ** 1.5
  if (temperatureC != null && temperatureC > 26) km *= 0.8 // summer haze
  if (rain > 0) km = Math.min(km, 9 - 4 * rain)
  return Math.max(1, km)
}

const where = (scene: ReplayScene) => {
  const { line } = scene.track
  const mid = line.lat.length >> 1
  return { lat: line.lat[mid] ?? (scene.track.area.south + scene.track.area.north) / 2, lon: line.lon[mid] ?? (scene.track.area.west + scene.track.area.east) / 2 }
}

/** The session's start as a UTC instant (ms), from its conditions or, on an older server, its local start. */
function startUtc(scene: ReplayScene): number | null {
  const c = scene.conditions
  if (c?.utcStart && Number.isFinite(Date.parse(c.utcStart))) return Date.parse(c.utcStart)
  const local = c?.localStart ?? scene.sessionStart
  if (!local) return null
  const { lat, lon } = where(scene)
  const offset = estimateUtcOffsetMin(lat, lon, local)
  const wall = Date.parse(`${local.replace(' ', 'T').slice(0, 19)}Z`)
  return offset == null || !Number.isFinite(wall) ? null : wall - offset * 60000
}

/** Day on the track's clock. A viewer on the other side of midnight sees the same trees. */
export function trackDate(scene: ReplayScene): string | null {
  const c = scene.conditions
  for (const local of [c?.localStart, scene.sessionStart]) {
    const day = local?.slice(0, 10)
    if (!day || !/^\d{4}-\d\d-\d\d$/.test(day)) continue
    const ms = Date.parse(day)
    if (Number.isFinite(ms) && new Date(ms).toISOString().startsWith(day)) return day
  }
  if (!c?.utcStart) return null
  const { lat, lon } = where(scene)
  const offset = c.utcOffsetMin ?? estimateUtcOffsetMin(lat, lon, c.utcStart) ?? 0
  const localMs = Date.parse(c.utcStart) + offset * 60_000
  return Number.isFinite(localMs) ? new Date(localMs).toISOString().slice(0, 10) : null
}

// Three-month meteorological seasons. Without a date keep the original, leafy track.
const QUARTERS: Season[] = ['winter', 'spring', 'summer', 'fall']
function seasonFor(scene: ReplayScene, lat: number): Season {
  const day = trackDate(scene)
  if (!day) return 'summer'
  const month = Number(day.slice(5, 7))
  return QUARTERS[Math.floor((month + (lat < 0 ? 6 : 0)) % 12 / 3)]
}

// The leaves turn over about five weeks, not on the first of September. The
// peak is near 28 October at Virginia International Raceway's latitude, and
// earlier towards the pole.
const PEAK_COLOUR_DAY = 301, PEAK_LATITUDE = 36.6, EARLIER_PER_DEGREE = 1.2, TURNING_DAYS = 36
export function autumnColour(day: string | null, lat: number): number {
  if (!day) return 1
  const year = Number(day.slice(0, 4))
  let n = Math.floor((Date.parse(day.slice(0, 10) + 'T00:00:00Z') - Date.UTC(year, 0, 1)) / 86_400_000) + 1
  if (lat < 0) n += 182
  const peak = PEAK_COLOUR_DAY - (Math.abs(lat) - PEAK_LATITUDE) * EARLIER_PER_DEGREE
  const t = Math.min(1, Math.max(0, (n - peak + TURNING_DAYS) / TURNING_DAYS))
  return t * t * (3 - 2 * t)
}

export function lookFor(scene: ReplayScene, choice: WeatherChoice, timeOfYear: SeasonChoice = 'auto'): Look {
  const c: Partial<ReplayConditions> = scene.conditions ?? {}
  const { lat, lon } = where(scene)
  const season = timeOfYear === 'auto' ? seasonFor(scene, lat) : timeOfYear
  // A chosen fall is its peak.
  const autumn = season !== 'fall' ? 0 : timeOfYear === 'auto' ? autumnColour(trackDate(scene), lat) : 1
  // A few minutes into the session: laps start after the out lap.
  const utc = startUtc(scene)
  const sun = choice === 'golden' ? eveningSun(utc, lat, lon)
    : utc != null ? sunPosition(utc + 10 * 60_000, lat, lon) : { elevationDeg: 38, azimuthDeg: 215 }
  // Keep a little daylight: a dusk session still reads.
  sun.elevationDeg = Math.max(sun.elevationDeg, 4)
  const text = choice === 'sunny' ? 'Fair' : choice === 'golden' ? 'Mostly clear' : choice === 'overcast' ? 'Cloudy' : choice === 'wet' ? 'Light Rain' : (c.description ?? '')
  const sky = skyFor(text)
  const surface = choice === 'auto' ? c.surface ?? 'unknown' : choice === 'wet' ? 'wet' : 'dry'
  // Respect an explicit surface correction even if it is raining.
  let wetness = surface === 'wet' ? 1 : surface === 'damp' || surface === 'mixed' ? 0.5 : 0
  if (choice === 'auto' && surface === 'unknown') {
    if (/mist|drizzle|fog/i.test(text)) wetness = 0.45
    else if (sky.rain >= 0.5) wetness = 1
  }
  const humidity = choice === 'auto' ? c.humidityPct ?? null : choice === 'wet' ? 95 : choice === 'overcast' ? 70 : 50
  const temperature = choice === 'auto' ? c.temperatureC ?? null : null
  const visibilityKm = visibilityFor(text, humidity, temperature, sky.rain)
  const turbidity = 2.2 + 4 * Math.min(1, Math.max(0, 1 - visibilityKm / 32))
  // Garmin's wind field is labelled m/s but reads like km/h (4.83, 9.66, 12.87: whole mph); either way a breeze.
  const wind = c.windMps ?? null
  const windMps = choice === 'auto' && wind != null ? Math.min(12, wind / 3.6) : choice === 'wet' ? 4 : 2
  const windToDeg = ((c.windFromDeg ?? 250) + 180) % 360
  const label = choice === 'auto' ? c.description || 'Weather unknown' : { sunny: 'Sunny', golden: 'Golden hour', overcast: 'Overcast', wet: 'Wet' }[choice]
  return { label, season, autumn, sun, ...sky, wetness, visibilityKm, turbidity, windMps, windToDeg }
}

// Find the evening light on this date at this circuit. At extreme latitudes
// where the sun never crosses 7°, keep the closest evening direction.
function eveningSun(utc: number | null, lat: number, lon: number): SunPosition {
  if (utc == null) return { elevationDeg: 7, azimuthDeg: 270 }
  const day = 86_400_000
  let lo = (Math.floor(utc / day + lon / 360) + 0.5 - lon / 360) * day
  let hi = lo + day / 2
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2
    if (sunPosition(mid, lat, lon).elevationDeg > 7) lo = mid
    else hi = mid
  }
  return sunPosition(hi, lat, lon)
}
