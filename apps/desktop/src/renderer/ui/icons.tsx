import type { ReactNode } from 'react'

export const Svg = ({ children, size = 20 }: { children: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
)

export const Icons = {
  hand: <Svg><path d="M18 11V6a2 2 0 0 0-4 0v5" /><path d="M14 10V4a2 2 0 0 0-4 0v6" /><path d="M10 10.5V6a2 2 0 0 0-4 0v8" /><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" /></Svg>,
  selection: <Svg><path d="M4.04 4.69a.5.5 0 0 1 .65-.65l16 6.5a.5.5 0 0 1-.06.95l-6.13 1.58a2 2 0 0 0-1.43 1.43l-1.58 6.13a.5.5 0 0 1-.95.06z" /></Svg>,
  rectangle: <Svg><rect x="3.5" y="5" width="17" height="14" rx="2.5" /></Svg>,
  diamond: <Svg><path d="M10.6 2.9a2 2 0 0 1 2.8 0l7.7 7.7a2 2 0 0 1 0 2.8l-7.7 7.7a2 2 0 0 1-2.8 0l-7.7-7.7a2 2 0 0 1 0-2.8z" /></Svg>,
  ellipse: <Svg><circle cx="12" cy="12" r="8.5" /></Svg>,
  arrow: <Svg><path d="M5 19 19 5" /><path d="M10 5h9v9" /></Svg>,
  line: <Svg><path d="M5 19 19 5" /></Svg>,
  freedraw: <Svg><path d="M21.17 6.81a1 1 0 0 0-3.98-3.98L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z" /><path d="m15 5 4 4" /></Svg>,
  text: <Svg><path d="M5 7V5h14v2" /><path d="M9 19h6" /><path d="M12 5v14" /></Svg>,
  eraser: <Svg><path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l9.6-9.6a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L13 21" /><path d="M22 21H7" /><path d="m5 11 9 9" /></Svg>,
  image: <Svg><rect x="3.5" y="3.5" width="17" height="17" rx="2.5" /><circle cx="9" cy="9" r="1.75" /><path d="m20.5 15-3.4-3.4a2 2 0 0 0-2.8 0L5 21" /></Svg>,
  // Lucide notebook: the Notebook tool (a Python notebook card)
  notebook: <Svg><path d="M2 6h4" /><path d="M2 10h4" /><path d="M2 14h4" /><path d="M2 18h4" /><rect x="4" y="2" width="16" height="20" rx="2" /><path d="M16 2v20" /></Svg>,
  lock: <Svg size={18}><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></Svg>,
  unlock: <Svg size={18}><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.75-1.4" /></Svg>,
  undo: <Svg size={18}><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></Svg>,
  redo: <Svg size={18}><path d="m15 14 5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></Svg>,
  map: <Svg size={18}><path d="M14.1 6.3 9.9 4.1a2 2 0 0 0-1.8 0L3.6 6.4A1 1 0 0 0 3 7.3v12.1a1 1 0 0 0 1.4.9l3.7-1.9a2 2 0 0 1 1.8 0l4.2 2.1a2 2 0 0 0 1.8 0l4.5-2.3a1 1 0 0 0 .6-.9V5.2a1 1 0 0 0-1.4-.9l-3.7 1.9a2 2 0 0 1-1.8 0z" /><path d="M15 6.5v14" /><path d="M9 3.5v14" /></Svg>,
  minus: <Svg size={18}><path d="M5 12h14" /></Svg>,
  plus: <Svg size={18}><path d="M5 12h14" /><path d="M12 5v14" /></Svg>,
  sun: <Svg size={18}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></Svg>,
  moon: <Svg size={18}><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></Svg>,
  toBack: <Svg size={18}><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M4 16V6a2 2 0 0 1 2-2h10" /></Svg>,
  toFront: <Svg size={18}><rect x="4" y="4" width="12" height="12" rx="2" /><path d="M20 8v10a2 2 0 0 1-2 2H8" /></Svg>,
  backward: <Svg size={18}><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></Svg>,
  forward: <Svg size={18}><path d="M12 19V5" /><path d="m5 12 7-7 7 7" /></Svg>,
  duplicate: <Svg size={18}><rect x="8" y="8" width="13" height="13" rx="2" /><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2" /></Svg>,
  trash: <Svg size={18}><path d="M3 6h18" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></Svg>,
  bindText: <Svg size={18}><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></Svg>,
  unbindText: <Svg size={18}><path d="m18.84 12.25 1.72-1.71h-.02a5 5 0 0 0-.12-7.07 5 5 0 0 0-6.95 0l-1.72 1.71" /><path d="m5.17 11.75-1.71 1.71a5 5 0 0 0 .12 7.07 5 5 0 0 0 6.95 0l1.71-1.71" /><path d="M8 2v3M2 8h3M16 19v3M19 16h3" /></Svg>,
  group: <Svg size={18}><rect x="3" y="3" width="8" height="8" rx="1.5" /><rect x="13" y="13" width="8" height="8" rx="1.5" /><path d="M7 15v2a2 2 0 0 0 2 2h2M17 9V7a2 2 0 0 0-2-2h-2" /></Svg>,
  search: <Svg size={18}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></Svg>,
  newBoard: <Svg size={18}><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" /><path d="M18.4 3.6a2 2 0 0 1 2.8 2.8L13 14.6l-3.6.9.9-3.6z" /></Svg>,
  chevronDown: <Svg size={16}><path d="m6 9 6 6 6-6" /></Svg>,
  folder: <Svg size={16}><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /></Svg>,
  alert: <Svg size={16}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></Svg>,
  more: <Svg size={18}><circle cx="5" cy="12" r="1.1" fill="currentColor" /><circle cx="12" cy="12" r="1.1" fill="currentColor" /><circle cx="19" cy="12" r="1.1" fill="currentColor" /></Svg>,
  close: <Svg size={16}><path d="M6 6l12 12M18 6 6 18" /></Svg>,
  importFile: <Svg size={18}><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></Svg>,
  sidebar: <Svg size={18}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9.5 4v16" /></Svg>,
  // Lucide settings: Settings (⌘,)
  settings: <Svg size={18}><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></Svg>,
  // Lucide chart-no-axes-column: what is left of the Claude plan
  usage: <Svg size={18}><path d="M5 21v-6" /><path d="M12 21V3" /><path d="M19 21V9" /></Svg>,
  refresh: <Svg size={16}><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /></Svg>,
  // AI step 1: the ask popover and the agent panel
  sparkle: <Svg size={18}><path d="M12 3.5 13.9 9a1.5 1.5 0 0 0 1 1l5.6 2-5.6 2a1.5 1.5 0 0 0-1 1L12 20.5 10.1 15a1.5 1.5 0 0 0-1-1L3.5 12l5.6-2a1.5 1.5 0 0 0 1-1z" /></Svg>,
  sliders: <Svg size={18}><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></Svg>,
  // Lucide share (square-arrow-up): the Share dialog's toggle; link, users, copy and snowflake are its tabs and rows
  share: <Svg size={18}><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" /><path d="m16 6-4-4-4 4" /><path d="M12 2v13" /></Svg>,
  link: <Svg size={16}><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></Svg>,
  users: <Svg size={16}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></Svg>,
  // Lucide file
  file: <Svg size={16}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></Svg>,
  // Lucide globe: "Anyone with the link" on the Share card
  globe: <Svg size={16}><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /><path d="M2 12h20" /></Svg>,
  copy: <Svg size={16}><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></Svg>,
  frozen: <Svg size={16}><path d="M12 2v20M4.9 7l14.2 10M4.9 17 19.1 7" /></Svg>,
  clock: <Svg size={16}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Svg>,
  panelRight: <Svg size={18}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M14.5 4v16" /></Svg>,
  machine: <Svg size={16}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></Svg>,
  agent: <Svg size={16}><rect x="4" y="7" width="16" height="12" rx="3" /><path d="M12 7V4" /><path d="M9 12.5v1M15 12.5v1" /></Svg>,
  stop: <Svg size={16}><rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" /></Svg>,
  check: <Svg size={16}><path d="m5 12.5 4.5 4.5L19 7.5" /></Svg>,
  chevronLeft: <Svg size={16}><path d="m15 6-6 6 6 6" /></Svg>,
  chevronRight: <Svg size={16}><path d="m9 6 6 6-6 6" /></Svg>,
  // Lucide app-window: turn a link into a live page
  embed: <Svg size={16}><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M10 4v4" /><path d="M2 8h20" /><path d="M6 4v4" /></Svg>,
  // Lucide external-link: open a web element's page in the browser
  external: <Svg size={16}><path d="M15 3h6v6" /><path d="M10 14 21 3" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></Svg>,
  // Lucide reply and message-square, for the answer cards
  reply: <Svg size={16}><path d="M20 18v-2a4 4 0 0 0-4-4H4" /><path d="m9 17-5-5 5-5" /></Svg>,
  // Lucide eye: show a hidden answer card again
  eye: <Svg size={16}><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" /><circle cx="12" cy="12" r="3" /></Svg>,
  // Lucide eye-off: an answer card hidden from the board
  eyeOff: <Svg size={16}><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" /><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" /><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" /><path d="m2 2 20 20" /></Svg>,
  message: <Svg size={16}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></Svg>,
  arrowUp: <Svg size={16}><path d="M12 19V5" /><path d="m5.5 11.5 6.5-6.5 6.5 6.5" /></Svg>,
  keyboard: <Svg size={18}><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M8 16h8M10 13h4" /></Svg>,
}

export const StrokeIcon = ({ w }: { w: number }) => (
  <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d="M4 11h14" stroke="currentColor" strokeWidth={w} strokeLinecap="round" /></svg>
)

export const DashIcon = ({ dash }: { dash: string }) => (
  <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d="M3 11h16" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeDasharray={dash} /></svg>
)

export const RoughIcon = ({ level }: { level: number }) => {
  const d = ['M3 15c4-6 8-8 16-8', 'M3 15c3-5 5-6 7-5s4 0 9-3', 'M3 15c2-4 3-3 5-5s2 3 4 0 3-4 4-2 2-1 3-3'][level]
  return <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d={d} stroke="currentColor" strokeWidth={1.75} fill="none" strokeLinecap="round" /></svg>
}

export const EdgeIcon = ({ round }: { round: boolean }) => (
  <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d={round ? 'M4 18V10a6 6 0 0 1 6-6h8' : 'M4 18V4h14'} stroke="currentColor" strokeWidth={1.75} fill="none" strokeLinecap="round" strokeDasharray={round ? undefined : undefined} /></svg>
)

export const FillIcon = ({ kind }: { kind: 'hachure' | 'cross-hatch' | 'solid' }) => (
  <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
    <defs><clipPath id={'c' + kind}><rect x="4" y="4" width="14" height="14" rx="3" /></clipPath></defs>
    <rect x="4" y="4" width="14" height="14" rx="3" stroke="currentColor" strokeWidth={1.5} fill={kind === 'solid' ? 'currentColor' : 'none'} />
    {kind !== 'solid' && <g clipPath={'url(#c' + kind + ')'} stroke="currentColor" strokeWidth={1.1}>
      {[0, 5, 10, 15, 20].map((o) => <path key={o} d={`M${o - 2} 22 L${o + 16} 4`} />)}
      {kind === 'cross-hatch' && [0, 5, 10, 15, 20].map((o) => <path key={'x' + o} d={`M${o - 14} 4 L${o + 4} 22`} />)}
    </g>}
  </svg>
)
