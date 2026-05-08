import { useEffect, useState } from 'react'
import { APP_NAME, APP_TAGLINE } from '../../config/brand'

type Props = {
  onComplete: () => void
  minVisibleMs?: number
}

export function SplashLoader({ onComplete, minVisibleMs = 2200 }: Props) {
  const [phase, setPhase] = useState<'in' | 'out'>('in')

  useEffect(() => {
    const fade = window.setTimeout(() => setPhase('out'), minVisibleMs)
    const done = window.setTimeout(onComplete, minVisibleMs + 480)
    return () => {
      window.clearTimeout(fade)
      window.clearTimeout(done)
    }
  }, [minVisibleMs, onComplete])

  return (
    <div className={`splash-root splash-root--${phase}`} role="status" aria-live="polite">
      <div className="splash-grid" aria-hidden />
      <div className="splash-glow" aria-hidden />
      <div className="splash-brand">
        <p className="splash-kicker">Blueprint reconstructor</p>
        <h1 className="splash-title">{APP_NAME}</h1>
        <p className="splash-tagline">{APP_TAGLINE}</p>
        <div className="splash-bar" aria-hidden>
          <div className="splash-bar-fill" />
        </div>
      </div>
    </div>
  )
}
