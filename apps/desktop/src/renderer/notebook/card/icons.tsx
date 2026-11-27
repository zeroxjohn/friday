// The notebook card's own icons, drawn like ui/icons.tsx (24 grid, 1.75 stroke, round caps) so they sit beside its set.
import type { ReactNode } from 'react'

const Svg = ({ children, size = 16 }: { children: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
)

export const NbIcons = {
  play: <Svg><path d="M7 5.5v13a1 1 0 0 0 1.5.86l10.8-6.5a1 1 0 0 0 0-1.72L8.5 4.64A1 1 0 0 0 7 5.5Z" fill="currentColor" /></Svg>,
  runAll: <Svg><path d="M4 6v12l7-6z" fill="currentColor" /><path d="M13 6v12l7-6z" fill="currentColor" /></Svg>,
  up: <Svg><path d="M12 19V5" /><path d="m6 11 6-6 6 6" /></Svg>,
  down: <Svg><path d="M12 5v14" /><path d="m6 13 6 6 6-6" /></Svg>,
  box: <Svg><path d="M21 8 12 3 3 8v8l9 5 9-5z" /><path d="m3 8 9 5 9-5" /><path d="M12 13v8" /></Svg>,
  terminal: <Svg><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="m7.5 10 2.5 2-2.5 2" /><path d="M12.5 15h4" /></Svg>,
}
