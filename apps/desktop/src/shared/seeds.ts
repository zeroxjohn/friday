/**
 * The built-in boards (src/renderer/boards/seeds). Bump a version when its builder changes what the board says:
 * at the next launch, a library whose copy nobody edited gets the new one in place, and a library whose copy was
 * edited keeps it and gets the new one beside it. The store records the version per library in its settings table.
 */
export const SEEDS = {
  architecture: { title: 'friday architecture', version: 2 },
} as const

export type SeedName = keyof typeof SEEDS
