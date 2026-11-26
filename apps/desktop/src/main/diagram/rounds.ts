// The fixer's round cap, in code: each board_apply_patch the fixer makes is one round, and a patch after the last
// round is refused. The layout check's next step says so too, so the model stops and lists what is left.
export type RoundGate = { allowed: true; round: number } | { allowed: false; message: string }

/** May the fixer patch again? used: the rounds it has had. */
export function fixRound(used: number, cap: number): RoundGate {
  if (used >= cap) {
    return { allowed: false, message: 'Refused: the ' + cap + ' fix rounds are used. Do not patch again. Stop, and reply with the layout problems that are left, one line each.' }
  }
  return { allowed: true, round: used + 1 }
}

/** What the layout check tells the fixer to do after round of cap, when problems are left. */
export function afterRound(round: number, cap: number): string {
  return round >= cap
    ? 'That was fix round ' + round + ' of ' + cap + ', the last. Stop now: do not patch again. Reply with the problems that are left, one line each.'
    : 'Fix round ' + round + ' of ' + cap + '. Fix what is left in one more board_apply_patch.'
}
