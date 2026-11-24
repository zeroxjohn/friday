// The Codex adapter: `codex app-server` over JSON-RPC (stdio), as t3code's CodexAdapterV2 does. Being written.
import type { ProviderSessionFactory } from './protocol'

export const codexFactory: ProviderSessionFactory = {
  id: 'codex',
  async open() { throw new Error('The Codex adapter is not built yet') },
  async models() { return [{ id: null, label: 'Default', description: null }] },
}
