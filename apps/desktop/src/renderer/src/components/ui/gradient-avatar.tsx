// Fallback profile picture: a soft two-tone gradient picked from the name, with a fine film-grain
// noise on top (SVG feTurbulence), so every profile gets its own stable, non-generic avatar.
import { useId } from 'react'
import { cn } from '@/lib/utils'

const PALETTES: [string, string, string][] = [
  ['#FDBA74', '#F472B6', '#818CF8'],
  ['#67E8F9', '#818CF8', '#C084FC'],
  ['#FDE68A', '#FB923C', '#F43F5E'],
  ['#86EFAC', '#22D3EE', '#6366F1'],
  ['#FBCFE8', '#C4B5FD', '#7DD3FC'],
  ['#FCA5A5', '#FDBA74', '#FDE047'],
  ['#A5B4FC', '#F0ABFC', '#FDA4AF'],
  ['#5EEAD4', '#A3E635', '#FACC15']
]

function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}

export function GradientAvatar({ name, src, size = 32, className }: {
  name: string
  /** A user-chosen photo wins over the generated gradient. */
  src?: string | null
  size?: number
  className?: string
}): React.JSX.Element {
  const id = useId().replace(/:/g, '')
  const h = hash(name || 'Atlas')
  const [a, b, c] = PALETTES[h % PALETTES.length]
  const angle = (h >> 8) % 360
  const box = cn('relative inline-flex shrink-0 overflow-hidden rounded-full', className)
  if (src) {
    return <span className={box} style={{ width: size, height: size }}><img src={src} alt="" className="h-full w-full object-cover" /></span>
  }
  return (
    <span className={box} style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 100 100" className="h-full w-full">
        <defs>
          <linearGradient id={`g${id}`} gradientTransform={`rotate(${angle} .5 .5)`}>
            <stop offset="0" stopColor={a} />
            <stop offset=".55" stopColor={b} />
            <stop offset="1" stopColor={c} />
          </linearGradient>
          <radialGradient id={`r${id}`} cx={`${20 + (h % 60)}%`} cy={`${15 + ((h >> 4) % 50)}%`} r="65%">
            <stop offset="0" stopColor="#fff" stopOpacity=".55" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
          <filter id={`n${id}`} x="0" y="0" width="100%" height="100%">
            <feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="3" seed={h % 97} stitchTiles="stitch" />
            <feColorMatrix type="saturate" values="0" />
            <feComponentTransfer><feFuncA type="linear" slope=".55" /></feComponentTransfer>
            <feBlend in2="SourceGraphic" mode="overlay" />
          </filter>
        </defs>
        <rect width="100" height="100" fill={`url(#g${id})`} />
        <rect width="100" height="100" fill={`url(#r${id})`} />
        <rect width="100" height="100" fill="#fff" opacity=".9" filter={`url(#n${id})`} style={{ mixBlendMode: 'soft-light' }} />
      </svg>
    </span>
  )
}
