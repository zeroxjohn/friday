import type { CSSProperties } from 'react'

/** Someone on a shared board: an account (id, name, image), or an open invite (email only). */
export type AvatarPerson = { id: string; name: string; image: string | null } | { id?: undefined; email: string }

const TONES = ['var(--fd-data-1)', 'var(--fd-data-3)', 'var(--fd-data-5)']

/** The same user id always gets the same tone: a 32-bit FNV-1a hash of the id. */
export function toneOf(id: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193)
  return TONES[(h >>> 0) % TONES.length]
}

/** The first letter a person reads as theirs: the first grapheme of the name, else of the email. */
export function initialOf(p: AvatarPerson) {
  const s = (('name' in p && p.name.trim()) || ('email' in p && p.email.trim()) || '?')
  const first = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)[Symbol.iterator]().next().value?.segment ?? '?'
  return first.toLocaleUpperCase()
}

export const nameOf = (p: AvatarPerson) => ('name' in p ? p.name.trim() || 'Someone' : p.email)

/**
 * One person as a circle, for the Share card, the Shared section and the top bar (docs/share-v2.md): the image, else
 * the initial on one of --fd-data-1/3/5 by the user id; an open invite on --fd-fill-3. here: a ring, for a person on
 * the board now.
 */
export function Avatar({ p, size = 24, here, title }: { p: AvatarPerson; size?: number; here?: boolean; title?: string }) {
  const invite = p.id === undefined
  const image = !invite && p.image
  return (
    <span className="avatar" data-invite={invite || undefined} data-here={here || undefined} title={title} aria-hidden={title ? undefined : true}
      style={{ '--av': size + 'px', '--av-tone': invite ? undefined : toneOf(p.id) } as CSSProperties}>
      {image ? <img src={image} alt="" draggable={false} referrerPolicy="no-referrer" /> : <span>{initialOf(p)}</span>}
    </span>
  )
}

/** Overlapping avatars, at most max, then +n. */
export function AvatarStack({ people, max = 3, size = 16, here, label }: { people: AvatarPerson[]; max?: number; size?: number; here?: ReadonlySet<string>; label?: string }) {
  if (!people.length) return null
  const shown = people.slice(0, max)
  const more = people.length - shown.length
  const names = label ?? people.map(nameOf).join(', ')
  return (
    <span className="avatar-stack" role="img" aria-label={names} title={names} style={{ '--av': size + 'px' } as CSSProperties}>
      {shown.map((p, i) => <Avatar key={p.id ?? ('email' in p ? p.email : i)} p={p} size={size} here={!!p.id && here?.has(p.id)} />)}
      {more > 0 && <span className="avatar avatar-more">+{more > 99 ? 99 : more}</span>}
    </span>
  )
}
