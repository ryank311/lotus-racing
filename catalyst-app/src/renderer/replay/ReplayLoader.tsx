import { useEffect, useState } from 'react'
import { humaniseBytes } from '../api'
import type { DownloadGroup, DownloadStatus } from './downloads'

export interface LoaderStep {
  label: string
  state: 'done' | 'active' | 'pending'
  detail?: string | null
  note?: string | null
  downloads?: DownloadGroup[]
}

function estimate({ waiting, secondsLeft }: DownloadStatus) {
  if (waiting) return `Waiting for data · ${waiting}s`
  if (!secondsLeft) return null
  if (secondsLeft < 60) return `~${secondsLeft}s left`
  return `~${Math.floor(secondsLeft / 60)}m ${secondsLeft % 60}s left`
}

/** Keep frequent updates inside the cover, away from the replay and its controls. */
function useDownload(active: boolean, steps: LoaderStep[]) {
  const [status, setStatus] = useState<DownloadStatus | null>(null)
  useEffect(() => {
    const groups = steps.flatMap(step => step.state === 'active' ? step.downloads ?? [] : [])
    if (!active || !groups.length) { setStatus(null); return }
    // The track starts early, often alongside the lap, terrain and car. Keep
    // its total stable even if other jobs start or finish in the meantime.
    const sample = () => {
      for (const group of groups) {
        const current = group.sample()
        if (current) { setStatus(current); return }
      }
      setStatus(null)
    }
    sample()
    const timer = window.setInterval(sample, 250)
    return () => window.clearInterval(timer)
  }, [active, steps])
  return active ? status : null
}

export function ReplayLoader({ active, title, subtitle, steps }: { active: boolean; title: string; subtitle: string | null; steps: LoaderStep[] }) {
  const [shown, setShown] = useState(active)
  useEffect(() => {
    if (active) { setShown(true); return }
    // Reduced motion can skip the opacity transition entirely.
    const timer = window.setTimeout(() => setShown(false), 750)
    return () => window.clearTimeout(timer)
  }, [active])
  const download = useDownload(active, steps)
  if (!shown) return null
  const current = steps.find(s => s.state === 'active')
  const cached = steps.flatMap(s => s.downloads ?? []).map(group => group.cachedAsset).filter(Boolean)
  const label = !active ? 'Replay ready' : download?.label ?? current?.detail ?? current?.label ?? 'Preparing replay'
  const fraction = download?.total ? download.received / download.total : null
  const percent = fraction === null ? undefined : Math.min(99, Math.floor(fraction * 100))
  const amount = download && (download.total
    ? `${humaniseBytes(download.received)} / ${humaniseBytes(download.total)}`
    : `${humaniseBytes(download.received)} received`)

  return <div className={`replay-loader${active ? '' : ' leaving'}`}>
    <div className="replay-loader-card">
      <div className="replay-loader-title">
        <strong>{title}</strong>
        {subtitle && <span>{subtitle}</span>}
      </div>
      <div className="replay-loader-job">
        <div className="replay-loader-current">
          <span role="status">{label}</span>
          {percent != null && <strong aria-hidden="true">{percent}%</strong>}
        </div>
        <div className="replay-loader-bar" role="progressbar" aria-label={label} aria-valuenow={percent}
          aria-valuetext={percent != null ? `${percent}%, ${amount}` : amount ?? undefined}>
          <i style={fraction != null ? { transform: `scaleX(${fraction})` } : undefined} />
        </div>
        {download ? <div className="replay-loader-bytes">
          <span>{amount}</span>
          <span>{estimate(download)}</span>
        </div> : cached.length > 0 && <div className="replay-loader-bytes">Loaded from cache · {cached.join(' + ')}</div>}
      </div>
      <ol className="replay-loader-steps">
        {steps.map(step => <li key={step.label} className={step.state} aria-label={`${step.label}, ${step.state}`}>
          <i aria-hidden="true">{step.state === 'done' ? '✓' : ''}</i>{step.label}
        </li>)}
      </ol>
      {current?.note && <p className="replay-loader-note">{current.note}</p>}
    </div>
  </div>
}
