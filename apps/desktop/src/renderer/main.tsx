import './zod'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './boards/snapshot'
import './boards/agentImport'
import './styles/tokens.css'
import './styles/app.css'
import './styles/sidebar.css'
import './styles/agent.css'
import './styles/ask.css'
import './styles/answers.css'

try {
  document.documentElement.dataset.theme =
    localStorage.getItem('friday:theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
} catch {
  document.documentElement.dataset.theme = 'light'
}

createRoot(document.getElementById('root')!).render(<App />)
requestAnimationFrame(() => setTimeout(() => void import('./ui/glass'), 0))
