// The "Maths for ML" demo board: one plan, laid out by the layout engine like any draw. scripts/math-demo-board.mjs
// writes it into a friday library. Every graph and matrix here is a spec the agent tools accept as well.
const softmaxP = (s: number) => 'e^(' + s + '/x) / (e^(2/x) + e^(1/x) + e^(0.1/x))'
const loss = Array.from({ length: 41 }, (_, k) => Math.round((2.3 * Math.exp(-k / 8) + 0.25 + 0.09 * Math.sin(k * 1.7) * Math.exp(-k / 30)) * 1000) / 1000)

export const MATH_DEMO = {
  title: 'Maths for ML, live',
  sections: [
    {
      id: 'slope', title: '0 · A function and its slope',
      nodes: [{
        id: 'exp', label: 'e^x', subtitle: 'Its slope is itself', role: 'key',
        note: 'At x = 0 the value and the slope are both 1. At x = 1 both are e ≈ 2.72. Drag the orange point: the tangent follows. To the left, e^x comes close to 0 but never reaches it.',
        graph: {
          title: '$y = e^x$ and its derivative', x: [-3, 2.5], y: [-0.8, 8],
          plots: [{ kind: 'function', id: 'f', y: 'e^x', color: 'blue', label: 'e^x', derivative: { color: 'orange', label: "(e^x)' = e^x" }, tangentAt: 'p' }],
          points: [{ x: 0, y: 1, label: '(0, 1)' }, { x: 1, y: 'e', label: '(1, e)' }, { id: 'p', x: 1.5, on: 'f', draggable: true, label: 'auto', color: 'orange' }],
          lines: [{ y: 0, style: 'dashed', color: 'gray', label: 'y = 0' }],
        },
      }],
    },
    {
      id: 'act', title: '1 · Activations and their slopes',
      nodes: [
        {
          id: 'sigmoid', label: 'Sigmoid', subtitle: 'Any number into 0 to 1', role: 'mechanism',
          note: 'The slope is largest at 0, where it is 0.25. Far from 0 the slope is almost 0, so the gradient vanishes.',
          graph: { title: '$\\sigma(x)$ and $\\sigma\'(x)$', x: [-6, 6], y: [-0.2, 1.2], plots: [{ kind: 'function', y: 'sigmoid(x)', label: '\\sigma(x)', derivative: { label: "\\sigma'(x)" } }], lines: [{ y: 1, style: 'dashed', color: 'gray' }] },
        },
        {
          id: 'tanh', label: 'Tanh', subtitle: 'Any number into −1 to 1', role: 'mechanism',
          note: 'Like sigmoid, but centred on 0. The slope at 0 is 1, four times the slope of sigmoid.',
          graph: { title: '$\\tanh(x)$ and its slope', x: [-4, 4], y: [-1.3, 1.3], plots: [{ kind: 'function', y: 'tanh(x)', color: 'purple', label: '\\tanh(x)', derivative: { label: "\\tanh'(x)" } }] },
        },
        {
          id: 'relu', label: 'ReLU', subtitle: 'max(0, x)', role: 'build',
          note: 'The slope is 0 below 0 and 1 above 0. It is cheap, and for positive inputs the gradient does not shrink.',
          graph: { title: '$\\mathrm{ReLU}(x)$ and its slope', x: [-3, 3], y: [-0.5, 3], plots: [{ kind: 'function', y: 'relu(x)', color: 'green', label: '\\mathrm{ReLU}(x)', derivative: { label: "\\mathrm{ReLU}'(x)" } }] },
        },
      ],
    },
    {
      id: 'descent', title: '2 · Gradient descent',
      nodes: [
        {
          id: 'gd1', label: 'One weight', subtitle: 'x ← x − lr · f′(x)', role: 'mechanism',
          note: 'Each step moves against the slope. A small lr is slow. A large lr jumps over the minimum. Drag the start point and move the slider.',
          graph: {
            title: 'Descent on $f(x)$, 12 steps', x: [-3, 3], y: [-0.2, 5],
            params: [{ name: 'lr', label: '\\text{learning rate}', min: 0.05, max: 1.9, step: 0.05, value: 0.3 }],
            plots: [{ kind: 'function', id: 'f', y: 'x^2/2 + sin(2x)/4 + 0.6', label: 'f(x)' }],
            points: [{ id: 's', x: -2.5, on: 'f', draggable: true, label: 'start', color: 'orange' }],
            descents: [{ f: 'x^2/2 + sin(2x)/4 + 0.6', from: 's', rate: 'lr', steps: 12, color: 'orange' }],
          },
        },
        {
          id: 'gd2', label: 'Two weights', subtitle: 'The loss seen from above', role: 'mechanism',
          note: 'The rings are levels of the loss. The arrows point downhill (−∇f). The valley is steeper in y, so a large lr zig-zags across it.',
          graph: {
            title: '$f(x, y) = x^2 + 3y^2$', x: [-3, 3], y: [-2, 2],
            params: [{ name: 'lr', label: '\\text{learning rate}', min: 0.02, max: 0.36, step: 0.01, value: 0.1 }],
            fields: [{ gradient: 'x^2 + 3y^2', descent: true, contours: true, step: 0.5, color: 'gray' }],
            points: [{ id: 'w', x: -2.5, y: 1.5, draggable: true, label: 'w_0', color: 'orange' }],
            descents: [{ f: 'x^2 + 3y^2', from: 'w', rate: 'lr', steps: 30, color: 'orange' }],
          },
        },
      ],
    },
    {
      id: 'attn', title: '3 · Softmax and attention',
      nodes: [
        {
          id: 'softmax', label: 'Softmax', subtitle: 'Scores into probabilities', role: 'mechanism',
          note: 'Scores [2, 1, 0.1] become probabilities that add up to 1. A low temperature T sharpens them toward the top score. A high T flattens them toward 1/3 each.',
          graph: {
            title: '$\\mathrm{softmax}(s / T)$, $s = [2, 1, 0.1]$', x: [0, 5], y: [0, 1.05],
            params: [{ name: 'T', label: '\\text{temperature } T', min: 0.2, max: 5, step: 0.1, value: 1 }],
            plots: [
              { kind: 'function', id: 'p1', y: softmaxP(2), domain: [0.2, 5], color: 'blue', label: 'p_1' },
              { kind: 'function', id: 'p2', y: softmaxP(1), domain: [0.2, 5], color: 'purple', label: 'p_2' },
              { kind: 'function', id: 'p3', y: softmaxP(0.1), domain: [0.2, 5], color: 'green', label: 'p_3' },
            ],
            points: [{ x: 'T', on: 'p1', label: 'auto', color: 'blue' }, { x: 'T', on: 'p2', color: 'purple' }, { x: 'T', on: 'p3', label: 'auto', color: 'green' }],
            lines: [{ y: 1 / 3, style: 'dashed', color: 'gray', label: '1/3' }],
          },
        },
        {
          id: 'heat', label: 'Attention', subtitle: 'Who looks at whom', role: 'key',
          note: 'A row is the token that looks; a column is the token it looks at. Each row adds up to 1. A token sees only itself and the tokens before it.',
          matrix: {
            title: 'Causal attention weights', rowTitle: 'query', colTitle: 'key', scale: 'sequential', min: 0, max: 1,
            rows: ['the', 'cat', 'sat', 'down'], cols: ['the', 'cat', 'sat', 'down'],
            values: [[1, 0, 0, 0], [0.3, 0.7, 0, 0], [0.1, 0.6, 0.3, 0], [0.05, 0.25, 0.5, 0.2]],
          },
        },
      ],
    },
    {
      id: 'train', title: '4 · Training',
      nodes: [{
        id: 'loss', label: 'Loss curve', subtitle: 'The loss per step', role: 'build',
        note: 'The loss falls fast, then flattens. The noise comes from each mini-batch. The dashed line is the trend.',
        graph: {
          title: 'Training loss', x: [0, 40], y: [0, 2.8],
          plots: [
            { kind: 'series', y: loss, color: 'blue', label: '\\text{loss}', dots: true },
            { kind: 'function', y: '2.3 e^(-x/8) + 0.25', domain: [0, 40], style: 'dashed', color: 'gray', label: '\\text{trend}' },
          ],
        },
      }],
    },
  ],
}
