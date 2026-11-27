import type { Tool } from '../canvas/editor'

export interface ToolDef {
  id: Tool
  label: string
  key: string
}

export const TOOLS: ToolDef[] = [
  { id: 'hand', label: 'Hand', key: 'H' },
  { id: 'selection', label: 'Select', key: 'V' },
  { id: 'rectangle', label: 'Rectangle', key: 'R' },
  { id: 'diamond', label: 'Diamond', key: 'D' },
  { id: 'ellipse', label: 'Ellipse', key: 'O' },
  { id: 'arrow', label: 'Arrow', key: 'A' },
  { id: 'line', label: 'Line', key: 'L' },
  { id: 'freedraw', label: 'Draw', key: 'P' },
  { id: 'text', label: 'Text', key: 'T' },
  { id: 'eraser', label: 'Eraser', key: 'E' },
  { id: 'image', label: 'Insert image or file', key: '9' },
  { id: 'notebook', label: 'Notebook', key: 'N' },
]
