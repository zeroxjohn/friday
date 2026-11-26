// The two plans friday's planner wrote for John's "Intelligence" board on 2026-11-26 (AIMA chapter 19, decision trees),
// copied from the plan_submit calls in his library, and the first items of the drawer's patch that drew the tree's
// missing branches by hand. The first draw timed out in Claude Code after 60 s, so the coordinator drew again: both
// drawings landed on one spot, right of the slides.
import type { z } from 'zod'
import type { DiagramPlan } from '../../src/main/diagram/plan'

type PlanInput = z.input<typeof DiagramPlan>

/** The first draw: 8 sections, the restaurant tree cut in two (sections 2 and 2b) by the 10-box cap. */
export const INTELLIGENCE_1: PlanInput = {
  "title": "Decision trees: learn a tree of tests from examples",
  "layout": "flow",
  "sections": [
    {
      "id": "s0",
      "title": "0 · What is the whole idea?",
      "nodes": [
        {
          "id": "examples",
          "label": "Training examples",
          "subtitle": "Attributes + a label",
          "role": "plain",
          "note": "Each example lists attribute values and the right answer. The restaurant data has 12 examples."
        },
        {
          "id": "learner",
          "label": "Tree learner",
          "subtitle": "Picks the best test, then recurses",
          "role": "mechanism",
          "note": "The learner puts the most useful attribute at the root. Then it does the same for each branch."
        },
        {
          "id": "tree",
          "label": "Decision tree",
          "subtitle": "Tests at nodes, answers at leaves",
          "role": "key"
        },
        {
          "id": "predict",
          "label": "Prediction",
          "subtitle": "Follow one path to a leaf",
          "role": "build",
          "note": "A new example goes down the tree. The leaf it reaches gives the decision."
        }
      ]
    },
    {
      "id": "s1",
      "title": "1 · What is a decision tree?",
      "nodes": [
        {
          "id": "inode",
          "label": "Internal node",
          "subtitle": "Tests one attribute",
          "role": "mechanism",
          "shape": "diamond",
          "note": "Example: the node 'Patrons?' tests how many people are in the restaurant."
        },
        {
          "id": "branch",
          "label": "Branch",
          "subtitle": "One value of that attribute",
          "role": "mechanism",
          "note": "Patrons? has three branches: None, Some, Full."
        },
        {
          "id": "leaf",
          "label": "Leaf",
          "subtitle": "Returns the decision",
          "role": "build",
          "shape": "ellipse",
          "note": "Example: the leaf under Some returns Yes."
        },
        {
          "id": "boolean",
          "label": "Tree = logic formula",
          "subtitle": "Output ⇔ (Path1 ∨ Path2 ∨ …)",
          "role": "key",
          "note": "Each path to a Yes leaf is an AND of tests. The tree says Yes when any one path is true."
        }
      ]
    },
    {
      "id": "s2",
      "title": "2 · What tree fits the restaurant data? (top)",
      "nodes": [
        {
          "id": "problem",
          "label": "Restaurant problem",
          "subtitle": "Output: WillWait (Yes / No)",
          "role": "plain",
          "note": "10 attributes: Alternate, Bar, Fri/Sat, Hungry, Patrons, Price, Raining, Reservation, Type, WaitEstimate. The tree uses only 4."
        },
        {
          "id": "patrons",
          "label": "Patrons?",
          "role": "mechanism",
          "shape": "diamond"
        },
        {
          "id": "pnone",
          "label": "No",
          "subtitle": "Patrons = None",
          "role": "cost",
          "shape": "ellipse"
        },
        {
          "id": "psome",
          "label": "Yes",
          "subtitle": "Patrons = Some",
          "role": "build",
          "shape": "ellipse"
        },
        {
          "id": "hungry",
          "label": "Hungry?",
          "subtitle": "Patrons = Full",
          "role": "mechanism",
          "shape": "diamond"
        },
        {
          "id": "hno",
          "label": "No",
          "subtitle": "Hungry = No",
          "role": "cost",
          "shape": "ellipse"
        },
        {
          "id": "type",
          "label": "Type?",
          "subtitle": "Hungry = Yes; continues in 2b",
          "role": "mechanism",
          "shape": "diamond"
        }
      ]
    },
    {
      "id": "s2b",
      "title": "2b · What tree fits the restaurant data? (Type)",
      "nodes": [
        {
          "id": "type2",
          "label": "Type?",
          "subtitle": "Full and hungry",
          "role": "mechanism",
          "shape": "diamond",
          "note": "This subtree continues the Type? node from section 2."
        },
        {
          "id": "tfrench",
          "label": "Yes",
          "subtitle": "Type = French",
          "role": "build",
          "shape": "ellipse"
        },
        {
          "id": "titalian",
          "label": "No",
          "subtitle": "Type = Italian",
          "role": "cost",
          "shape": "ellipse"
        },
        {
          "id": "tburger",
          "label": "Yes",
          "subtitle": "Type = Burger",
          "role": "build",
          "shape": "ellipse"
        },
        {
          "id": "frisat",
          "label": "Fri/Sat?",
          "subtitle": "Type = Thai",
          "role": "mechanism",
          "shape": "diamond"
        },
        {
          "id": "fno",
          "label": "No",
          "subtitle": "Fri/Sat = No",
          "role": "cost",
          "shape": "ellipse"
        },
        {
          "id": "fyes",
          "label": "Yes",
          "subtitle": "Fri/Sat = Yes",
          "role": "build",
          "shape": "ellipse",
          "note": "Example: Full, hungry, Thai, Friday → Yes, wait."
        }
      ]
    },
    {
      "id": "s3",
      "title": "3 · How is a tree learned?",
      "nodes": [
        {
          "id": "recurse",
          "label": "Choose best attribute",
          "subtitle": "Make it the root, then recurse",
          "role": "mechanism",
          "note": "The aim is a small tree that agrees with all examples. Each branch gets only its own examples."
        },
        {
          "id": "plurality",
          "label": "PLURALITY-VALUE",
          "subtitle": "Fallback: the majority label",
          "role": "mechanism",
          "note": "Use it when no examples are left, or no attributes are left. It returns the most common label."
        },
        {
          "id": "splittype",
          "label": "Old: split on Type",
          "subtitle": "Every branch stays mixed",
          "role": "cost",
          "picture": {
            "kind": "vector",
            "rows": [
              {
                "label": "French",
                "values": [
                  1,
                  1
                ]
              },
              {
                "label": "Thai",
                "values": [
                  2,
                  2
                ]
              },
              {
                "label": "Burger",
                "values": [
                  2,
                  2
                ]
              }
            ]
          },
          "note": "Cells are [Yes, No]. Each branch is still half Yes, half No. This split makes no progress."
        },
        {
          "id": "splitpatrons",
          "label": "Better: split on Patrons",
          "subtitle": "Two branches become pure",
          "role": "key",
          "picture": {
            "kind": "vector",
            "rows": [
              {
                "label": "None",
                "values": [
                  0,
                  2
                ]
              },
              {
                "label": "Some",
                "values": [
                  4,
                  0
                ]
              },
              {
                "label": "Full",
                "values": [
                  2,
                  4
                ]
              }
            ]
          },
          "note": "Start: 6 Yes, 6 No. None is all No. Some is all Yes. Only Full needs more tests."
        }
      ]
    },
    {
      "id": "s4",
      "title": "4 · How do we measure the best attribute?",
      "nodes": [
        {
          "id": "entropy",
          "label": "Entropy H",
          "subtitle": "H(V) = −Σ P(v_k) log₂ P(v_k)",
          "role": "mechanism",
          "graph": {
            "title": "Binary entropy $B(q)$",
            "x": [
              0,
              1
            ],
            "y": [
              0,
              1.1
            ],
            "plots": [
              {
                "kind": "function",
                "id": "B",
                "y": "-(x*log(x) + (1-x)*log(1-x)) / log(2)",
                "domain": [
                  0.001,
                  0.999
                ],
                "color": "blue",
                "label": "B(q)"
              }
            ],
            "points": [
              {
                "id": "q",
                "x": 0.5,
                "on": "B",
                "draggable": true,
                "label": "auto",
                "color": "orange"
              }
            ],
            "lines": [
              {
                "y": 1,
                "style": "dashed",
                "color": "gray",
                "label": "1\\text{ bit}"
              }
            ]
          },
          "note": "Entropy measures uncertainty. A 50/50 node has H = 1 bit. A pure node has H = 0."
        },
        {
          "id": "gain",
          "label": "Information gain",
          "subtitle": "Gain(A) = H(before) − Σ weighted H(after)",
          "role": "accent",
          "picture": {
            "kind": "dot",
            "a": [
              0.17,
              0.33,
              0.5
            ],
            "b": [
              0,
              0,
              0.92
            ]
          },
          "note": "Patrons: weights 2/12, 4/12, 6/12 times H of None, Some, Full. Sum ≈ 0.459. Gain = 1 − 0.459 ≈ 0.541 bits."
        },
        {
          "id": "gaintype",
          "label": "Gain(Type) = 0 bits",
          "subtitle": "Every branch is still 50/50",
          "role": "cost",
          "note": "Choose the attribute with the highest gain. Patrons (0.541) wins over Type (0)."
        }
      ]
    },
    {
      "id": "s5",
      "title": "5 · What if the tree grows too big?",
      "nodes": [
        {
          "id": "overfit",
          "label": "Overfitting",
          "subtitle": "Tree learns noise in the data",
          "role": "cost",
          "note": "A large tree can fit every training example. It then fails on new examples."
        },
        {
          "id": "prune",
          "label": "χ² pruning",
          "subtitle": "Remove tests that are not clearly relevant",
          "role": "mechanism",
          "note": "Null hypothesis: the test finds no pattern. Keep the test only if its deviation is unlikely (below 5%). Else prune it."
        },
        {
          "id": "select",
          "label": "Choose tree size",
          "subtitle": "Lowest validation error",
          "role": "build",
          "graph": {
            "title": "Error vs tree size (illustrative)",
            "x": [
              0,
              14
            ],
            "y": [
              0,
              0.6
            ],
            "plots": [
              {
                "kind": "series",
                "x": [
                  1,
                  3,
                  5,
                  7,
                  9,
                  11,
                  13
                ],
                "y": [
                  0.5,
                  0.33,
                  0.17,
                  0.08,
                  0.03,
                  0,
                  0
                ],
                "color": "blue",
                "label": "\\text{training}",
                "dots": true
              },
              {
                "kind": "series",
                "x": [
                  1,
                  3,
                  5,
                  7,
                  9,
                  11,
                  13
                ],
                "y": [
                  0.5,
                  0.38,
                  0.27,
                  0.2,
                  0.24,
                  0.29,
                  0.33
                ],
                "color": "red",
                "label": "\\text{validation}",
                "dots": true
              }
            ],
            "lines": [
              {
                "x": 7,
                "style": "dashed",
                "color": "gray",
                "label": "7\\text{ nodes}"
              }
            ]
          },
          "note": "Training error keeps going down. Validation error is lowest at about 7 nodes for the restaurant data."
        }
      ]
    },
    {
      "id": "s6",
      "title": "6 · What else must we know?",
      "nodes": [
        {
          "id": "inputs",
          "label": "Messy inputs",
          "subtitle": "Missing, continuous, many values",
          "role": "build",
          "note": "Continuous inputs use split points, such as WaitEstimate < 30. Attributes with many values need a gain correction."
        },
        {
          "id": "regtree",
          "label": "Regression trees",
          "subtitle": "Continuous output at the leaves",
          "role": "build",
          "note": "Each leaf holds a number or a small linear model, not a class."
        },
        {
          "id": "unstable",
          "label": "Trees are unstable",
          "subtitle": "One new example can change the root",
          "role": "cost"
        },
        {
          "id": "forests",
          "label": "Bagging and random forests",
          "subtitle": "Many trees vote",
          "role": "key",
          "note": "Averaging many trees reduces the instability of one tree."
        }
      ]
    }
  ],
  "edges": [
    {
      "from": "examples",
      "to": "learner"
    },
    {
      "from": "learner",
      "to": "tree"
    },
    {
      "from": "tree",
      "to": "predict"
    },
    {
      "from": "inode",
      "to": "branch"
    },
    {
      "from": "branch",
      "to": "leaf"
    },
    {
      "from": "leaf",
      "to": "boolean"
    },
    {
      "from": "problem",
      "to": "patrons"
    },
    {
      "from": "patrons",
      "to": "pnone",
      "label": "None"
    },
    {
      "from": "patrons",
      "to": "psome",
      "label": "Some"
    },
    {
      "from": "patrons",
      "to": "hungry",
      "label": "Full"
    },
    {
      "from": "hungry",
      "to": "hno",
      "label": "No"
    },
    {
      "from": "hungry",
      "to": "type",
      "label": "Yes"
    },
    {
      "from": "type2",
      "to": "tfrench",
      "label": "French"
    },
    {
      "from": "type2",
      "to": "titalian",
      "label": "Italian"
    },
    {
      "from": "type2",
      "to": "tburger",
      "label": "Burger"
    },
    {
      "from": "type2",
      "to": "frisat",
      "label": "Thai"
    },
    {
      "from": "frisat",
      "to": "fno",
      "label": "No"
    },
    {
      "from": "frisat",
      "to": "fyes",
      "label": "Yes"
    },
    {
      "from": "recurse",
      "to": "plurality"
    },
    {
      "from": "plurality",
      "to": "splittype"
    },
    {
      "from": "splittype",
      "to": "splitpatrons",
      "label": "replaced by"
    },
    {
      "from": "entropy",
      "to": "gain"
    },
    {
      "from": "gain",
      "to": "gaintype"
    },
    {
      "from": "overfit",
      "to": "prune"
    },
    {
      "from": "prune",
      "to": "select"
    },
    {
      "from": "inputs",
      "to": "regtree"
    },
    {
      "from": "regtree",
      "to": "unstable"
    },
    {
      "from": "unstable",
      "to": "forests"
    }
  ]
}

/** The second draw, the coordinator's retry: 3 sections, the tree whole. */
export const INTELLIGENCE_2: PlanInput = {
  "title": "Decision trees (AIMA Ch. 19)",
  "layout": "flow",
  "sections": [
    {
      "id": "tree",
      "title": "1 · What does a decision tree look like?",
      "nodes": [
        {
          "id": "patrons",
          "label": "Patrons?",
          "shape": "diamond",
          "role": "mechanism",
          "note": "The restaurant tree. It predicts WillWait: Yes or No. Internal nodes test an attribute. Branches are its values. Leaves are decisions."
        },
        {
          "id": "pnone",
          "label": "No",
          "role": "cost",
          "shape": "ellipse"
        },
        {
          "id": "psome",
          "label": "Yes",
          "role": "build",
          "shape": "ellipse"
        },
        {
          "id": "hungry",
          "label": "Hungry?",
          "shape": "diamond",
          "role": "mechanism"
        },
        {
          "id": "hno",
          "label": "No",
          "role": "cost",
          "shape": "ellipse"
        },
        {
          "id": "type",
          "label": "Type?",
          "shape": "diamond",
          "role": "mechanism"
        },
        {
          "id": "tfrench",
          "label": "Yes",
          "role": "build",
          "shape": "ellipse"
        },
        {
          "id": "titalian",
          "label": "No",
          "role": "cost",
          "shape": "ellipse"
        },
        {
          "id": "tburger",
          "label": "Yes",
          "role": "build",
          "shape": "ellipse"
        },
        {
          "id": "frisat",
          "label": "Fri/Sat?",
          "subtitle": "No → No · Yes → Yes",
          "shape": "diamond",
          "role": "mechanism",
          "note": "Last test, on the Thai branch. Fri/Sat No gives No. Fri/Sat Yes gives Yes."
        }
      ]
    },
    {
      "id": "split",
      "title": "2 · How does the learner pick a split?",
      "nodes": [
        {
          "id": "entropy",
          "label": "Entropy H",
          "subtitle": "Uncertainty, in bits",
          "role": "key",
          "note": "12 examples: 6 Yes, 6 No. So p = 0.5 and H = 1 bit. A pure set has H = 0.",
          "graph": {
            "title": "Binary entropy $H(p)$",
            "x": [
              0,
              1
            ],
            "y": [
              0,
              1.1
            ],
            "plots": [
              {
                "kind": "function",
                "id": "H",
                "y": "-(x*log(x) + (1-x)*log(1-x))/log(2)",
                "domain": [
                  0.001,
                  0.999
                ],
                "color": "blue",
                "label": "H(p)"
              }
            ],
            "points": [
              {
                "x": 0.5,
                "on": "H",
                "label": "(0.5, 1)",
                "color": "orange"
              }
            ]
          }
        },
        {
          "id": "gain",
          "label": "Information gain",
          "subtitle": "H before − weighted H after",
          "role": "mechanism",
          "note": "Gain measures how much a split reduces uncertainty. A higher gain is a better split."
        },
        {
          "id": "typesplit",
          "label": "Split on Type",
          "subtitle": "Gain = 0 bits",
          "role": "cost",
          "note": "Every branch stays 50/50. The split tells us nothing.",
          "matrix": {
            "title": "Type: counts per branch",
            "values": [
              [
                1,
                1
              ],
              [
                1,
                1
              ],
              [
                2,
                2
              ],
              [
                2,
                2
              ]
            ],
            "rows": [
              "French",
              "Italian",
              "Thai",
              "Burger"
            ],
            "cols": [
              "Yes",
              "No"
            ],
            "rowTitle": "value",
            "colTitle": "WillWait",
            "scale": "sequential",
            "decimals": 0
          }
        },
        {
          "id": "patsplit",
          "label": "Split on Patrons",
          "subtitle": "Gain ≈ 0.541 bits",
          "role": "accent",
          "note": "None is all No. Some is all Yes. Only Full is mixed (H ≈ 0.918). Gain = 1 − (6/12)·0.918 ≈ 0.541.",
          "matrix": {
            "title": "Patrons: counts per branch",
            "values": [
              [
                0,
                2
              ],
              [
                4,
                0
              ],
              [
                2,
                4
              ]
            ],
            "rows": [
              "None",
              "Some",
              "Full"
            ],
            "cols": [
              "Yes",
              "No"
            ],
            "rowTitle": "value",
            "colTitle": "WillWait",
            "scale": "sequential",
            "decimals": 0
          }
        },
        {
          "id": "recurse",
          "label": "Recurse",
          "subtitle": "Best gain at each node",
          "role": "build",
          "note": "Pick the attribute with the highest gain. Split the examples. Repeat on each impure branch."
        }
      ]
    },
    {
      "id": "overfit",
      "title": "3 · Why prune the tree?",
      "nodes": [
        {
          "id": "bigtree",
          "label": "Overfitting",
          "subtitle": "Tree learns noise",
          "role": "cost",
          "note": "A deep tree can fit every training example. It then fails on new data."
        },
        {
          "id": "prune",
          "label": "χ² pruning",
          "subtitle": "Significance test at 5%",
          "role": "mechanism",
          "note": "Test each node. If its split is not significant, remove it."
        },
        {
          "id": "size",
          "label": "Best size ≈ 7 nodes",
          "subtitle": "On validation data",
          "role": "key",
          "note": "Training error keeps falling. Validation error is lowest near 7 nodes.",
          "graph": {
            "title": "Error vs tree size",
            "x": [
              0,
              16
            ],
            "y": [
              0,
              0.6
            ],
            "plots": [
              {
                "kind": "series",
                "x": [
                  1,
                  3,
                  5,
                  7,
                  9,
                  11,
                  13,
                  15
                ],
                "y": [
                  0.5,
                  0.32,
                  0.2,
                  0.12,
                  0.08,
                  0.05,
                  0.02,
                  0
                ],
                "color": "blue",
                "label": "\\text{train}",
                "dots": true
              },
              {
                "kind": "series",
                "x": [
                  1,
                  3,
                  5,
                  7,
                  9,
                  11,
                  13,
                  15
                ],
                "y": [
                  0.5,
                  0.35,
                  0.24,
                  0.18,
                  0.21,
                  0.26,
                  0.3,
                  0.34
                ],
                "color": "red",
                "label": "\\text{validation}",
                "dots": true
              }
            ],
            "lines": [
              {
                "x": 7,
                "style": "dashed",
                "color": "gray",
                "label": "7"
              }
            ]
          }
        },
        {
          "id": "unstable",
          "label": "Unstable",
          "subtitle": "One example can change the root",
          "role": "cost",
          "note": "A small change in the data can change the best first split. Then the whole tree changes."
        }
      ]
    }
  ],
  "edges": [
    {
      "from": "patrons",
      "to": "pnone",
      "label": "None"
    },
    {
      "from": "patrons",
      "to": "psome",
      "label": "Some"
    },
    {
      "from": "patrons",
      "to": "hungry",
      "label": "Full"
    },
    {
      "from": "hungry",
      "to": "hno",
      "label": "No"
    },
    {
      "from": "hungry",
      "to": "type",
      "label": "Yes"
    },
    {
      "from": "type",
      "to": "tfrench",
      "label": "French"
    },
    {
      "from": "type",
      "to": "titalian",
      "label": "Italian"
    },
    {
      "from": "type",
      "to": "tburger",
      "label": "Burger"
    },
    {
      "from": "type",
      "to": "frisat",
      "label": "Thai"
    },
    {
      "from": "entropy",
      "to": "gain"
    },
    {
      "from": "gain",
      "to": "typesplit"
    },
    {
      "from": "typesplit",
      "to": "patsplit",
      "label": "better"
    },
    {
      "from": "patsplit",
      "to": "recurse"
    },
    {
      "from": "bigtree",
      "to": "prune"
    },
    {
      "from": "prune",
      "to": "size"
    },
    {
      "from": "size",
      "to": "unstable"
    }
  ],
  "groups": []
}

/** The drawer's own arrows for the branches the table layout left out (its first patch, first 3 items; ids without the prefix). */
export const DRAWER_ARROWS: Record<string, unknown>[] = [
  {
    "id": "x-some",
    "type": "arrow",
    "x": 3696,
    "y": 456,
    "points": [
      [
        0,
        0
      ],
      [
        64,
        0
      ],
      [
        64,
        572
      ],
      [
        2,
        572
      ]
    ],
    "strokeColor": "#495057"
  },
  {
    "id": "x-some-label",
    "type": "text",
    "x": 3772,
    "y": 730,
    "text": "Some",
    "fontFamily": "normal"
  },
  {
    "id": "x-full",
    "type": "arrow",
    "x": 3348,
    "y": 456,
    "points": [
      [
        0,
        0
      ],
      [
        -128,
        0
      ],
      [
        -128,
        887
      ],
      [
        -74,
        887
      ]
    ],
    "strokeColor": "#495057"
  }
]
