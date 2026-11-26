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
