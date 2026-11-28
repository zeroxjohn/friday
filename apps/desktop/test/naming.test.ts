import { describe, expect, it } from 'vitest'
import { NAME_CHARS, NAMING_TURNS, namingPrompt, parseName } from '../src/main/coordinator/naming'

const turn = (question: string, headline = '') => ({ question, headline })

describe('the namer prompt', () => {
  it('asks for a name for a new thread, with each question and its headline', () => {
    const p = namingPrompt([turn('what does softmax do?', 'It turns logits into probabilities.')], null)
    expect(p).toContain('Q: what does softmax do?\nA: It turns logits into probabilities.')
    expect(p).toMatch(/Name this thread\.$/)
    expect(p).not.toContain('KEEP')
  })

  it('asks a named thread to KEEP its name unless the topic moved a lot, and marks the new reply', () => {
    const p = namingPrompt([turn('a'), turn('b')], 'Softmax basics')
    expect(p).toContain('named "Softmax basics"')
    expect(p).toContain('Q: a\nNew Q: b')
    expect(p).toContain('reply KEEP')
  })

  it('sends only the newest replies, and clips a long question', () => {
    const turns = Array.from({ length: NAMING_TURNS + 3 }, (_, i) => turn('question ' + i + ' ' + 'x'.repeat(400)))
    const p = namingPrompt(turns, 'n')
    expect(p).toContain('(3 earlier replies)')
    expect(p).not.toContain('question 2 ')
    expect(p.split('\n').filter((l) => /^(New )?Q: /.test(l)).every((l) => l.length < 220)).toBe(true)
  })
})

describe('the namer reply', () => {
  it('reads KEEP, a name, and nothing', () => {
    expect(parseName('KEEP')).toEqual({ keep: true })
    expect(parseName('keep.')).toEqual({ keep: true })
    expect(parseName('Cross-entropy vs NLL')).toEqual({ name: 'Cross-entropy vs NLL' })
    expect(parseName('  \n')).toBeNull()
  })

  it('takes off quotes, a "Name:" label, bold and a final period, and reads only the last line', () => {
    expect(parseName('Name: "Loss functions for makemore."')).toEqual({ name: 'Loss functions for makemore' })
    expect(parseName('The thread moved on to board export; the name no longer covers it.\n\nBoard PNG export')).toEqual({ name: 'Board PNG export' })
    expect(parseName('The thread is still about loss.\nKEEP')).toEqual({ keep: true })
    expect(parseName('**Softmax to sampling**')).toEqual({ name: 'Softmax to sampling' })
  })

  it('cuts a long name at a word, so a row overflows a little and never a lot', () => {
    const n = parseName('Understanding the negative log likelihood loss and cross entropy in PyTorch')
    expect('name' in n! && n.name).toBe('Understanding the negative log likelihood')
    expect(parseName('Plotting all data before training in a notebook cell')).toEqual({ name: 'Plotting all data before training' })
    const long = parseName('Supercalifragilisticexpialidocious-antidisestablishmentarianism')
    expect('name' in long! && long.name.length).toBeLessThanOrEqual(NAME_CHARS)
  })
})
