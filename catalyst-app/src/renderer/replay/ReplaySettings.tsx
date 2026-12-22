import { useId, useState } from 'react'
import type { ReplayScene } from '../../shared/replay'
import { speedFromMps, speedUnitLabel, tempFromC, tempUnitLabel } from '../../shared/units'
import { SPEED_RAMP } from '../components/chartTheme'
import { replayProfile } from './budget'
import type { FrameState, ReplayEngine, ReplayView } from './engine'
import { useFrameValue } from './Hud'
import type { LapPath } from './lapPath'
import { CoachingToggles, type ReplayCoachingState } from './ReplayCoaching'
import { SEASON_CHOICES, WEATHER_CHOICES, trackDate, type Look, type SeasonChoice, type WeatherChoice } from './weather'

export const GRAPHICS_CHOICES = ['auto', 'high', 'medium', 'low'] as const
export type GraphicsChoice = typeof GRAPHICS_CHOICES[number]
const GRAPHICS_NAMES: Record<GraphicsChoice, string> = { auto: 'Auto', high: 'High', medium: 'Medium', low: 'Low' }
const GRAPHICS_TITLES: Record<GraphicsChoice, string> = {
  auto: replayProfile().constrained ? `Low on this device (${replayProfile().reason})` : 'Adjusts detail to keep playback smooth',
  high: replayProfile().constrained ? 'Dense grass and sharp shadows' : 'Local reflections and camera effects',
  medium: 'Lighter grass and softer shadows',
  low: 'Textured grass and simpler lighting',
}
const WEATHER_NAMES: Record<WeatherChoice, string> = { auto: 'Auto', sunny: 'Sunny', golden: 'Golden hour', overcast: 'Overcast', wet: 'Wet' }
const SEASON_NAMES: Record<SeasonChoice, string> = { auto: 'Auto', spring: 'Spring', summer: 'Summer', fall: 'Fall', winter: 'Winter' }
const SEASON_TITLES: Record<SeasonChoice, string> = {
  auto: 'Match the lap date at the track',
  spring: 'Fresh leaves and bright green grass',
  summer: 'Full canopies and sunlit meadows',
  fall: 'Copper, gold and red foliage',
  winter: 'Bare branches, evergreens and pale grass',
}
const EARLY_FALL = 'The leaves are only starting to turn'
const dateLabel = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
const ramp = `linear-gradient(to right, ${SPEED_RAMP.map(([t, color]) => `${color} ${t * 100}%`).join(', ')})`
const frameQuality = (state: FrameState) => state.quality

function WeatherIcon({ choice }: { choice: WeatherChoice }) {
  const cloud = 'M6 16a4 4 0 1 1 .7-7.94A6 6 0 0 1 18 9a3.5 3.5 0 1 1 .5 7Z'
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {choice === 'auto' && <><circle cx="12" cy="12" r="9" /><path d="M12 6.5V12l3.5 2" /></>}
    {choice === 'sunny' && <><circle cx="12" cy="12" r="4.5" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>}
    {choice === 'golden' && <path d="M2 16h20M5 20h14M7 16a5 5 0 1 1 10 0M12 4v3M4 8l2 2m12 0 2-2" />}
    {choice === 'overcast' && <path transform="translate(0 2)" d={cloud} />}
    {choice === 'wet' && <path d={cloud + 'M8 19l-1 2m6-2-1 2m6-2-1 2'} />}
  </svg>
}

function SeasonIcon({ choice }: { choice: SeasonChoice }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {choice === 'auto' && <><rect x="3" y="5" width="18" height="16" rx="2.5" /><path d="M7.5 3v4m9-4v4M3 10h18m-12.5 5 2.5 2.5 4.5-4.5" /></>}
    {choice === 'spring' && <path d="M12 21v-9C12 6 16 3 22 3c0 6-3 9-10 9Zm0 5C12 11 8 8 2 8c0 6 3 9 10 9Z" />}
    {choice === 'summer' && <path d="M9 17H7a5 5 0 0 1-1-9.9A6 6 0 0 1 18 7a5 5 0 0 1-1 10h-2M12 21V10m0 5 3-3m-3 2-3-3" />}
    {choice === 'fall' && <path d="M12 22v-8m0 4-7 1 1-3-4-4 3-1-.5-4 5 3L8 5l2 .5L12 2l2 3.5 2-.5-1.5 5 5-3-.5 4 3 1-4 4 1 3-7-1Z" />}
    {choice === 'winter' && <path d="M12 2v20M3.34 7l17.32 10M3.34 17 20.66 7M9 4l3 3 3-3m0 16-3-3-3 3M3.6 10.6 7.7 9.5 6.6 5.4m10.8 13.2-1.1-4.1 4.1-1.1M3.6 13.4l4.1 1.1-1.1 4.1M17.4 5.4l-1.1 4.1 4.1 1.1" />}
  </svg>
}

interface ReplayLines { racing: boolean; ghost: boolean }

interface ReplaySettingsProps {
  engine: ReplayEngine
  scene: ReplayScene
  lap: LapPath | null
  view: ReplayView
  lines: ReplayLines
  onLines: (lines: ReplayLines) => void
  compared: { label: string; rival: boolean; marked: boolean; onMark: (on: boolean) => void } | null
  coaching: ReplayCoachingState
  look: Look
  weather: WeatherChoice
  onWeather: (value: WeatherChoice) => void
  season: SeasonChoice
  onSeason: (value: SeasonChoice) => void
  graphics: GraphicsChoice
  onGraphics: (value: GraphicsChoice) => void
}

export function ReplaySettings({ engine, scene, lap, view, lines, onLines, compared, coaching, look, weather, onWeather, season, onSeason, graphics, onGraphics }: ReplaySettingsProps) {
  const [help, setHelp] = useState(false)
  const id = useId()
  const { conditions: c, units } = scene
  const session = [
    c?.description || 'Weather not recorded',
    c?.temperatureC != null && `${Math.round(tempFromC(c.temperatureC, units))}${tempUnitLabel(units)}`,
    c?.humidityPct != null && `${Math.round(c.humidityPct)}% humidity`,
    c && c.surface !== 'unknown' && `${c.surface} track`,
  ].filter(Boolean).join(' · ')
  const preview = {
    sunny: 'Clear skies · Dry track',
    golden: 'Evening light · Dry track',
    overcast: 'Cloud cover · Dry track',
    wet: 'Light rain · Standing water',
  }
  const direction = COMPASS[Math.round((look.sun.azimuthDeg + 360) / 45) % 8]
  const time = weather !== 'golden' && c?.localStart?.slice(11, 16)
  const day = trackDate(scene)
  // Subscribe only to quality changes, never re-render the controls per frame.
  const quality = useFrameValue<FrameState['quality'] | null>(engine, frameQuality, null)
  const speed = (mps: number) => `${Math.round(speedFromMps(mps, units))} ${speedUnitLabel(units)}`

  return <section className="replay-settings" aria-labelledby={id}>
    <header>
      <h2 id={id}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M3 7h3m5 0h10M3 17h10m5 0h3" /><circle cx="8.5" cy="7" r="2.5" /><circle cx="15.5" cy="17" r="2.5" />
        </svg>
        Replay settings
      </h2>
      <button type="button" aria-expanded={help} aria-controls={id + '-help'} onClick={() => setHelp(!help)}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <rect x="2" y="5" width="20" height="14" rx="2" /><path d="M6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8" />
        </svg>
        Controls
      </button>
    </header>
    <div id={id + '-help'} className="replay-help" hidden={!help}>
      <span><kbd>Space</kbd> Play or pause</span>
      <span><kbd>←</kbd> <kbd>→</kbd> Step 1 s · hold Shift for 5 s</span>
      <span><kbd>C</kbd> Cycle cameras</span>
      <span><kbd>F</kbd> Full screen</span>
      {compared && <span><kbd>[</kbd> <kbd>]</kbd> Move {compared.rival ? compared.label : 'the ghost'} by 0.1 s · hold Shift for 1 s</span>}
      <span>{view === 'trackside' ? 'Trackside follows the car automatically.' : 'Drag to look around. Scroll or pinch to zoom in chase. Double-click to reset.'}</span>
    </div>
    <div className="replay-options">
      <div className="replay-lines">
        <label className="replay-setting-title">Racing line
          <input type="checkbox" role="switch" checked={lines.racing} onChange={e => onLines({ ...lines, racing: e.target.checked })} />
        </label>
        <div className="replay-legend" aria-hidden={!lines.racing}>
          <div className="replay-legend-bar" style={{ background: ramp }} />
          <div><span>{lap ? speed(lap.minSpeed) : 'Slow'}</span><span>Speed</span><span>{lap ? speed(lap.maxSpeed) : 'Fast'}</span></div>
        </div>
        {compared && <div className="replay-compare-layers">
          <label className="replay-check"><input type="checkbox" checked={lines.ghost} onChange={e => onLines({ ...lines, ghost: e.target.checked })} />
            <i className={`replay-swatch ${compared.rival ? 'rival' : 'ghost'}`} />{compared.rival ? `${compared.label}’s line` : `Ghost line · ${compared.label}`}</label>
          {compared.rival && <label className="replay-check" title="Show a name tag and tint the other car">
            <input type="checkbox" checked={compared.marked} onChange={e => compared.onMark(e.target.checked)} />Tag {compared.label}’s car</label>}
        </div>}
      </div>
      <div className="replay-weather">
        <div className="replay-setting-title">Weather
          <small>Sun {Math.round(look.sun.elevationDeg)}° {direction}{time && ` · ${time}`}</small>
        </div>
        <div className="replay-options-group" role="radiogroup" aria-label="Weather">
          {WEATHER_CHOICES.map(v => <label key={v} title={v === 'auto' ? session : WEATHER_NAMES[v]}>
            <input type="radio" name={id + '-weather'} value={v} checked={weather === v} onChange={() => onWeather(v)} />
            <WeatherIcon choice={v} /><span>{WEATHER_NAMES[v]}</span>
          </label>)}
        </div>
        <p>{weather === 'auto' ? session : preview[weather]}</p>
      </div>
      <div className="replay-season">
        <div className="replay-setting-title">Time of year
          {season === 'auto' && day && <small>{dateLabel.format(new Date(day))}</small>}
        </div>
        <div className="replay-options-group" role="radiogroup" aria-label="Time of year" aria-describedby={id + '-season-info'}>
          {SEASON_CHOICES.map(v => <label key={v} title={SEASON_TITLES[v]}>
            <input type="radio" name={id + '-season'} value={v} checked={season === v} onChange={() => onSeason(v)} />
            <SeasonIcon choice={v} /><span>{SEASON_NAMES[v]}</span>
          </label>)}
        </div>
        <p id={id + '-season-info'}>{season === 'auto'
          ? day ? `${SEASON_NAMES[look.season]} · ${look.season === 'fall' && look.autumn < 0.5 ? EARLY_FALL : SEASON_TITLES[look.season]}` : 'No lap date · Summer by default'
          : SEASON_TITLES[season]}</p>
      </div>
      <div className="replay-graphics">
        <div className="replay-setting-title">Graphics
          {graphics === 'auto' && quality && <small>Using {GRAPHICS_NAMES[quality]}</small>}
        </div>
        <div className="replay-options-group" role="radiogroup" aria-label="Graphics">
          {GRAPHICS_CHOICES.map(v => <label key={v} title={GRAPHICS_TITLES[v]}>
            <input type="radio" name={id + '-graphics'} value={v} checked={graphics === v} onChange={() => onGraphics(v)} />
            {GRAPHICS_NAMES[v]}
          </label>)}
        </div>
        <p>{GRAPHICS_TITLES[graphics]}</p>
      </div>
    </div>
    <CoachingToggles coaching={coaching} />
  </section>
}
