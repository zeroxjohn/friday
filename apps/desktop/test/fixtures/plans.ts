// Two plans the way the planner writes them: John's 4-node fully connected graph, and the "Foundations" explainer with
// a small picture for each of its six concepts (friday-diagramming, "Show it, don't only say it").
import type { z } from 'zod'
import type { DiagramPlan } from '../../src/main/diagram/plan'

type PlanInput = z.input<typeof DiagramPlan>

export const K4: PlanInput = {
  title: 'Four nodes, every pair connected',
  layout: 'network',
  sections: [{ id: 'graph', nodes: ['A', 'B', 'C', 'D'].map((n) => ({ id: n.toLowerCase(), label: 'Node ' + n })) }],
  edges: [['a', 'b'], ['a', 'c'], ['a', 'd'], ['b', 'c'], ['b', 'd'], ['c', 'd']].map(([from, to]) => ({ from, to })),
}

export const FOUNDATIONS: PlanInput = {
  title: 'Foundations: six ideas under every language model',
  layout: 'flow',
  sections: [{
    id: 'foundations',
    title: '0 · Foundations',
    nodes: [
      { id: 'token', label: 'Token', subtitle: 'a piece of text', role: 'key', note: 'The model reads tokens, not words. "eating" is two tokens.', picture: { kind: 'token', pieces: ['eat', 'ing'], ids: [1203, 278] } },
      { id: 'embedding', label: 'Embedding', subtitle: 'a token as numbers', role: 'mechanism', note: 'Each token id maps to a vector. Similar words get similar vectors.', picture: { kind: 'vector', rows: [{ label: 'cat', values: [0.2, -1.1, 0.7] }, { label: 'dog', values: [0.3, -1.0, 0.6] }] } },
      { id: 'layer', label: 'Neural network layer', subtitle: 'weights mix the inputs', role: 'mechanism', note: 'Each output is a weighted sum of the inputs, then a bend (activation).', picture: { kind: 'network', layers: [3, 4, 2] } },
      { id: 'dot', label: 'Dot product', subtitle: 'how alike two vectors are', role: 'mechanism', note: 'Multiply each pair, then add. A big result means the vectors point the same way.', picture: { kind: 'dot', a: [1, 3, -1], b: [2, 0, 4] } },
      { id: 'softmax', label: 'Softmax', subtitle: 'scores to percentages', role: 'mechanism', note: 'Big scores get most of the share. The shares add up to 100%.', picture: { kind: 'bars', scores: [2, 1, 0.1] } },
      { id: 'training', label: 'Training', subtitle: 'adjust weights to cut loss', role: 'build', note: 'Predict, measure the loss, find the gradient, update the weights. Repeat.', picture: { kind: 'loop', steps: ['predict', 'loss', 'gradient', 'update'], losses: [2.3, 1.4, 0.9, 0.6] } },
    ],
  }],
  edges: [['token', 'embedding'], ['embedding', 'layer'], ['layer', 'dot'], ['dot', 'softmax'], ['softmax', 'training']].map(([from, to]) => ({ from, to })),
}

/** An explainer with the full side text (FRID-72): definition and source, 3 to 6 sentences, the worked example. */
export const INFO_GAIN: PlanInput = {
  title: 'How a decision tree picks its question',
  sections: [{
    id: 's4',
    title: '4 · How do we measure the best attribute?',
    nodes: [
      {
        id: 'entropy', label: 'Entropy', subtitle: 'uncertainty, in bits', role: 'mechanism',
        definition: { text: 'Entropy quantifies the average level of uncertainty or information associated with the variable\'s potential states or possible outcomes.', source: 'Wikipedia: Entropy (information theory)' },
        explain: ['For a Yes/No node, q is the share of Yes examples.', 'B(q) = −(q log₂ q + (1−q) log₂(1−q)).', 'A 50/50 node has the most uncertainty: B(0.5) = 1 bit.', 'A pure node has no uncertainty: B(1) = 0 bits.'],
        example: 'The 12 restaurant examples are 6 Yes and 6 No, so q = 0.5 and B = 1 bit.',
      },
      {
        id: 'gain', label: 'Information gain', subtitle: 'entropy before − after', role: 'accent',
        definition: { text: 'The expected reduction in entropy from a test on an attribute.', source: 'AIMA 4e, slide 16' },
        explain: ['Remainder(A) is the entropy that is left after the split on A.', 'Each branch counts by its share of the examples, so a small pure branch counts less than a big mixed one.', 'Gain(A) = B(before) − Remainder(A).', 'The learner splits on the attribute with the largest gain.'],
        example: 'Patrons: None 0Y/2N (B = 0), Some 4Y/0N (B = 0), Full 2Y/4N (B(1/3) = 0.918). Remainder = (2/12)·0 + (4/12)·0 + (6/12)·0.918 = 0.459. Gain = 1 − 0.459 = 0.541 bits. Type: every branch is 50/50, so Gain = 0 bits.',
      },
    ],
  }],
  edges: [{ from: 'entropy', to: 'gain' }],
}
