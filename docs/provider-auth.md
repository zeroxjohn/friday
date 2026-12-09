# friday's provider layer: the terms, t3code, and the design

Status: research done 2026-11-24 (FRID-21). The Providers panel was built in #8, removed in #9, and is back (redesigned) with bridge v6: Settings → Providers (⌘, or the plug button in the sidebar's bottom bar). The coordinator chat UI exists: the ask popover (⌘E) and the agent panel (⌘J).
Code: `apps/desktop/src/main/providers/` (registry, adapters, locate, terminal, bindings, ipc), `src/renderer/ui/Providers.tsx`.

## 1. Start with one sign-in

John opens friday and presses ⌘,. The Providers panel shows two rows.

1. friday looks for a program called `claude`. friday is a GUI app, so its PATH is only `/usr/bin:/bin:/usr/sbin:/sbin`. `claude` is not there. friday also reads the PATH of John's login shell and looks in the usual install folders. It finds `/Users/jxhn/.local/bin/claude`.
2. friday runs `claude --version`. The answer is `2.1.331 (Claude Code)`.
3. friday runs `claude auth status --json`. Claude Code reads its own login from the macOS keychain and answers: `{"loggedIn": true, "authMethod": "claude.ai", "email": "…", "planTier": "max_5x", "configDirectory": "/Users/jxhn/.claude"}`. No model runs, so no tokens are spent.
4. friday writes one row in `provider_bindings`: the path, the version, the config folder and the label "Claude Code". The row has no token. friday never saw one.
5. The row in the panel shows a green dot, `2.1.331`, `Max 5x` and "Signed in as …".

The Codex row says "Not installed", because jxhn-station has no `codex`. If Codex were installed and signed out, John would press **Sign in**. friday would run `codex login` (Codex's own sign-in) in a small terminal inside the panel. Codex opens the browser, gets its tokens and saves them in its own folder (`~/.codex`). When the command exits, friday asks Codex again who is signed in.

So the rule is simple: **the CLI owns the login; friday only asks the CLI about it.** The rest of this document explains why that rule matters for the terms, how t3code does the same job, and how friday will run sessions on top of it.

```mermaid
sequenceDiagram
  participant J as John
  participant F as friday (main process)
  participant C as claude CLI (unmodified)
  participant K as macOS keychain
  participant A as Anthropic sign-in page
  J->>F: ⌘, opens Providers
  F->>C: claude --version, claude auth status --json
  C->>K: read its own login
  C-->>F: loggedIn, email, plan (no token)
  F->>F: write provider_bindings: path, version, config_dir, label
  J->>F: Sign in (when signed out)
  F->>C: claude auth login, in a terminal inside friday
  C->>A: Anthropic's own sign-in flow, in the browser
  A-->>C: tokens
  C->>K: store tokens
  C-->>F: exit 0
  F->>C: claude auth status --json (check again)
```

## 2. Three ways a product can use someone's subscription

A subscription login is an OAuth token. Three designs differ in who holds it.

| Design | Who holds the token | Example |
| --- | --- | --- |
| **A. Run the CLI.** The product starts the person's own, unmodified CLI. The CLI signs in through its own flow and keeps its own token. | The CLI | friday (this branch). t3code for Codex (`codex app-server`). |
| **B. Embed the SDK.** The product calls the Claude Agent SDK. The SDK starts the Claude Code binary, which uses its own login. | The CLI, but the product's code is the "agent" | t3code for Claude (`@anthropic-ai/claude-agent-sdk` with `pathToClaudeCodeExecutable`). |
| **C. Own the OAuth.** The product runs the OAuth flow itself, stores the tokens and calls the model API directly. | The product | OpenCode and OpenClaw before 2026; Hermes Agent; OpenAI's "Sign in with ChatGPT". |

The terms treat these three differently. Anthropic forbids C for subscriptions, allows A in explicit words, and asks for approval for B. OpenAI allows A and C for open-source and local apps, and asks for approval for paid apps.

## 3. What the terms say

All pages were fetched on 2026-11-24. A page with no date says "no date"; then the fetch date is the only date.

### Anthropic

| # | Source | Exact text |
| --- | --- | --- |
| A1 | [Claude Code: Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) (no date) | "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications." |
| A2 | same | "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider. Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow." |
| A3 | same | "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code as described under Can customers offer Claude Code in their products? above." |
| A4 | same, "Can customers offer Claude Code in their products?" | "preinstalling or running Claude Code in your products or services … requires agreeing to our Commercial Terms of Service and complying with the conditions below: The Claude Code binary must not be modified. … customers may not remove, disable, or restrict any authentication method built into it … Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf. Each end user must authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference provider credential". Also: "you can't use the Claude Code or Anthropic names or logos as part of your own product, feature, or company name". |
| A5 | same | "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK." and "Anthropic reserves the right to take measures to enforce these restrictions and may do so without prior notice." |
| A6 | [Agent SDK overview](https://docs.claude.com/en/api/agent-sdk/overview) (no date) | "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. Use the API key authentication methods described in the Quickstart instead." and "Use of the Claude Agent SDK is governed by Anthropic's Commercial Terms of Service, including when you use it to power products and services that you make available to your own customers and end users". |
| A7 | [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) (effective Oct 8, 2025), §3 | "You may not access or use, or help another person to access or use, our Services in the following ways: … Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it, to access the Services through automated or non-human means, whether through a bot, script, or otherwise." Also §2: "You may not share your Account login information … or make your Account available to anyone else." |
| A8 | [Commercial Terms](https://www.anthropic.com/legal/commercial-terms) (effective Jun 17, 2025) | A.1: "Anthropic gives Customer permission to use the Services, including to power products and services Customer makes available to its own customers and end users". D.4: no "resell the Services except as expressly approved by Anthropic". |
| A9 | [Usage Policy](https://www.anthropic.com/legal/aup) | "Intentionally bypass or interfere with capabilities, restrictions, or guardrails established within our products, including by circumvention of the account sign-up or log-in process … without prior authorization from Anthropic". |
| A10 | [Help: Log in to your Claude account](https://support.claude.com/en/articles/13189465) (no date) | "The preferred way to access Anthropic services using third-party software, tools, or services ("third-party tools"), including open-source projects, is through API key authentication … or through linked billing in apps that offer it. Anthropic may at its discretion allow paid subscribers who have enabled usage credits to use certain third-party tools to access Anthropic services included in paid subscription plans, but reserves the right to draw use of such third-party tools from usage credits rather than subscription limits. … Use of third-party tools that misrepresent their identity to Anthropic's servers, attempt to route third-party traffic against subscription limits, or otherwise violate applicable terms or policies is prohibited". |
| A11 | [Help: Use the Claude Agent SDK with your Claude plan](https://support.claude.com/en/articles/15036540) | "Update October 7, 2026: … Nothing changes for your plan: when you're signed in with your Claude plan, the Claude Agent SDK and `claude -p` still draw from your subscription limits." and "Update June 15, 2026: We've paused the previously-announced changes to Claude Agent SDK usage. For now, nothing has changed: Claude Agent SDK, `claude -p`, and third-party app usage still draw from your subscription limits." |
| A12 | [Help: Offer linked billing](https://support.claude.com/en/articles/18467110) (beta) | "lets your customers link their own Claude Console organization to your app. We bill them directly, and you never hold their API key." But: "Claude subscription plans (Pro, Max, Ultra, Team, and Enterprise) can't be linked" and "Requests run in your platform's organization". |

Public statements, in date order:

- 2026-02-20, [The Register](https://www.theregister.com/software/2026/02/20/anthropic-clarifies-ban-on-third-party-tool-access-to-claude/5014546): the legal page then said "Using OAuth tokens obtained through Claude Free, Pro, or Max accounts in any other product, tool, or service — including the Agent SDK — is not permitted". **That sentence is no longer on the page.** A3 (the carve-out for the unmodified binary) replaced it.
- 2026-04-03/04: Boris Cherny (Claude Code) on X: "Starting tomorrow at 12pm PT, Claude subscriptions will no longer cover usage on third-party tools like OpenClaw. You can still use these tools with your Claude login via extra usage bundles … or with a Claude API key." An Anthropic spokesperson to The Register: "Using Claude subscriptions with third-party tools isn't permitted under our Terms of Service, and they put an outsized strain on our systems." (quoted by [vincentvandeth.nl](https://vincentvandeth.nl/blog/hermes-agent-claude-subscription-oauth); TechCrunch 2026-04-04 has the customer email.) OpenClaw is design C.
- 2026-04-04: Theo (t3code) on X: "T3 Code confirmed SAFE FOR CLAUDE SUBS … tools wrapping Claude Code for local use are allowed". This is Theo's reading. I found no Anthropic statement that names t3code.
- 2026-11-21: [pingdotgg/t3code#40285](https://github.com/pingdotgg/t3code/issues/40285): a Claude Max 20x account was suspended about 5 minutes after the person started to use T3 Code. The reporter says they cannot prove the cause. No reply yet.

### OpenAI

| # | Source | Exact text |
| --- | --- | --- |
| O1 | [Codex App Server, "Auth endpoints"](https://learn.chatgpt.com/docs/app-server.md) (no date) | "If you've built a local or open-source application using Codex app-server authentication, you can continue using it, though we recommend migrating to Sign in with ChatGPT so users have greater control over and visibility into their usage. … App-server authentication has never been permitted for commercial or hosted services. We launched Sign in with ChatGPT to support these use cases". |
| O2 | same | "Codex app-server is the interface Codex uses to power rich clients (for example, the Codex VS Code extension). Use it when you want a deep integration inside your own product". "Use `clientInfo.name` to identify your client". |
| O3 | [Codex: Authentication](https://learn.chatgpt.com/docs/auth.md) | "When you sign in with ChatGPT from the ChatGPT desktop app, Codex CLI, or IDE extension, the sign-in flow opens a browser window." and "Use API key authentication for programmatic Codex CLI workflows, such as CI/CD jobs. Don't expose Codex execution in untrusted or public environments." |
| O4 | [Cookbook: Sign in with ChatGPT in your open-source app](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt) (Sep 28, 2026) | "At launch, ChatGPT plan usage is available to open-source projects, personal projects that run locally, and selected private apps." |
| O5 | [SIWC: ChatGPT plan usage](https://developers.openai.com/siwc/token-sharing-open-source) | "These docs explain ChatGPT plan usage for open-source and locally hosted apps. If you're interested in offering it in a paid or remotely hosted app, complete the interest form." The app holds the OAuth tokens and passes `ACCESS_TOKEN` to `codex app-server` ([codex-app-server page](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server)). |
| O6 | [Help: Sign in with ChatGPT](https://learn.chatgpt.com/docs/sign-in-with-chatgpt.md) | Lists "Open-source integrations: OpenClaw, OpenCode, Pi, T3". |
| O7 | [Terms of Use](https://openai.com/policies/terms-of-use/) (effective Jan 1, 2026) | "You may not share your account credentials or make your account available to anyone else". Prohibited: "Automatically or programmatically extract data or Output". |

## 4. Verdicts

"Text" is what the pages say. "Reading" is my interpretation. I am not a lawyer; the terms change often (A2 changed between February and November 2026).

| Case | Claude Code | Codex |
| --- | --- | --- |
| **(a) friday for John only.** John's own CLI, his own login, his machine. | **Allowed.** Text: A3 does not prevent "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription". A11: `claude -p` signed in with a plan "still draw[s] from your subscription limits". Reading: low risk. The risk that is left is volume: A5 assumes "ordinary, individual usage", and enforcement can come "without prior notice". | **Allowed.** Text: O1 "a local … application using Codex app-server authentication, you can continue using it"; O4 "personal projects that run locally". |
| **(b) friday given to others.** Each person installs the CLI and signs in through it. friday never touches a token. | **Allowed by the current text, with conditions and some risk.** Text: A3 and A4 permit a product that runs the unmodified binary when each end user uses their own credentials. Conditions (A4): John accepts the Commercial Terms; the binary stays unmodified; friday removes no sign-in method; friday does not pay for or resell usage; "Claude Code" is not in friday's name or logo. Reading: friday's **Sign in** button runs Anthropic's own flow (`claude auth login`), so it does not "offer Claude.ai login" itself (A2), and it does not "collect, store, or intermediate" tokens. The risk: A10 lets Anthropic bill "certain third-party tools" to usage credits instead of plan limits, at its discretion, and the April 2026 statements show that it does change course fast. friday must never misrepresent itself (A10): no fake user agent, no "You are Claude Code" prompt. | **Depends on what friday is.** Text: O1 "never permitted for commercial or hosted services". If friday is open source, or free and local, it is allowed (O1, O4). If friday is a paid or closed product, Codex sign-in through app-server is **not** allowed. The paths then are "Sign in with ChatGPT" (O5: interest form, approval, and friday holds OAuth tokens, which breaks R8) or the person's own OpenAI API key. |
| **(c) friday embeds the Agent SDK, with a subscription login.** | **Not allowed for a product given to others, unless Anthropic approves.** Text: A6 "does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK"; A2 "including those using the Agent SDK, should use API key authentication". For John alone it is tolerated: A5 and A11 describe individual Agent SDK use on a plan. Reading: t3code ships exactly this and has no statement from Anthropic either way. That is luck, not permission. | Not applicable (no Codex SDK login of this kind; the Codex SDK wraps `codex exec`, and O3 says to use an API key for programmatic workflows). |

**What friday does with this.**

1. friday starts the person's own, unmodified `claude` binary as a subprocess (design A). It does **not** embed the Agent SDK. The difference from B is thin: the SDK also starts the binary. But A6 names the SDK, and A3 names the binary, so A is the side of the line the text draws.
2. friday ships an **API-key mode** for each provider from day one, so case (b) never depends on a subscription. friday still stores no key: Claude Code signs in to a Console account with `claude auth login --console` (billed to the person's API account), and Codex keeps an API key with `codex login --with-api-key`. The panel shows "Signed in with an API key" for that state.
3. If friday becomes a paid or closed product: Codex is API-key mode only, until OpenAI approves friday for Sign in with ChatGPT. Claude subscription mode stays, under the A4 conditions, with a visible note that Anthropic may bill it as extra usage.
4. Before distribution, ask Anthropic sales (A2 says "contact sales") for a written yes for "a desktop app that runs the user's own unmodified Claude Code CLI". That is the one action that removes the risk in (b).

## 5. How t3code does it

Source: `pingdotgg/t3code` at ccf6ef5 (2026-11-23). Paths are relative to the repo.

| Job | Claude | Codex |
| --- | --- | --- |
| **Find the CLI** | A `binaryPath` setting per provider, default the bare name `claude` (`packages/contracts/src/settings.ts:809`). PATH is repaired from the login shell (`execFile(shell, ["-ilc", …])`, `packages/shared/src/shell.ts:377-388`) and from `launchctl getenv PATH` (`:187`). | Same, `binaryPath` default `codex` (`settings.ts:733`), `resolveCommandPath("codex")` (`apps/server/src/provider/CodexInstallation.ts:500`). It can also install a managed Codex. |
| **Version** | `--version`, parsed in `packages/provider-core/src/server/snapshotProbe.ts:191`; ranges in `apps/server/src/provider/model-manifest.json` (recommended ≥2.1.301). | Same; recommended ≥0.159.0, <0.149.0 "broken". |
| **Auth status** | An Agent SDK `query()` whose prompt generator never yields, then `initializationResult()` for the account (`apps/server/src/provider/ClaudeProvider.ts:520-540`; the comment at `:523` says no prompt reaches the API). | `codex app-server`: `initialize` (`CodexProvider.ts:678`), then `account/read` (`:759`). |
| **Login** | An in-app PTY terminal runs `claude auth login` (`apps/web/src/onboarding/providerReadiness.logic.ts:77`, `apps/web/src/components/onboarding/WelcomePage.tsx:508-526`). When the command exits, t3code refreshes the provider (`WelcomePage.tsx:745-764`). t3code has no Claude OAuth code. | The same terminal with `codex login`. Also its own "Connect with ChatGPT" OAuth flow (`CodexChatGptAuth.ts`, scope `chatgpt.tokens.use.direct`), which stores tokens itself: this is OpenAI's SIWC (O5, O6). |
| **Sign out** | No sign-out for the CLI login. The Sign out button (`apps/web/src/components/settings/ProviderAuthenticationSection.tsx:334-355`) shows only when the provider reports `auth.canLogout` or `setup.canAuthenticate`, and the Claude driver sets neither (default `canAuthenticate: false`, `packages/provider-core/src/server/snapshotProbe.ts:329`). Its docs tell the person to run `/logout` in a Claude session (`docs/user/providers-claude.md:155`). | No `codex logout` and no app-server `account/logout`. t3code watches `auth.json` so a `codex login` or `codex logout` run elsewhere refreshes the row (`Drivers/CodexDriver.ts:406`). Its Disconnect button signs out only t3code's own ChatGPT connection: it revokes the refresh token at OpenAI and deletes the stored file (`CodexChatGptAuth.ts:884-918`, `CodexSetupSection.tsx:1046-1052`). Its confirm text: "Sign out of {provider} on {environment}? This stops running threads that share this sign-in. Thread history is kept." |
| **Talk to it** | Agent SDK with `pathToClaudeCodeExecutable` set to the person's binary (`orchestration-v2/Adapters/ClaudeAdapterV2.ts:1221`), `resume`/`resumeSessionAt`, `canUseTool`, a permission-mode map (`:3639-3660`). It sets `CLAUDE_CODE_ENTRYPOINT=t3-code` (`apps/server/src/provider/Drivers/ClaudeHome.ts:76`) and removes host-session variables; it does not remove `ANTHROPIC_API_KEY`. | `codex app-server` as a child, JSON-RPC over stdio (`CodexAdapterV2.ts:1961-2040`): `thread/start` (`:8270`), `thread/resume` (`:8329`), `turn/start` (`:7892`), `turn/interrupt`, approvals as server requests. One `initialize` per process (`:2201-2218`). |
| **Map sessions** | t3code makes the session id itself (uuid, `ClaudeAdapterV2.ts:14776`) and resumes with it (`:14809`). A missing session ("No conversation found with session ID:", `:410`) starts a fresh session with a summarised handoff (`ProviderTurnStartService.ts:1788-1800`). | The thread id from `thread/start` is the native ref; resume with `thread/resume`. |
| **Store** | One SQLite file, `~/.t3/userdata/statev2.sqlite`. The native ref is in `provider_session_runtime.resume_cursor_json` (`persistence/Migrations/004_ProviderSessionRuntime.ts`) and `orchestration_v2_projection_provider_sessions`. Its own full transcript. | Same. Plus SIWC tokens as plain files `~/.t3/…/secrets/*.bin`, mode 0600, not encrypted (`apps/server/src/auth/ServerSecretStore.ts`). |
| **Read back** | `<CLAUDE_CONFIG_DIR>/projects` to import old sessions (`ClaudeAdapterV2.ts:8245`). Never the keychain. | `~/.codex` rollouts and `state_5.sqlite` to import (`AgentSessionScanner.ts`). |
| **Two accounts** | One instance per account, each with its own `homePath` → `CLAUDE_CONFIG_DIR`. | `homePath` → `CODEX_HOME`, plus an "authOverlay" mode: a separate `auth.json` with shared sessions. |
| **Positioning** | "T3 Code uses those harnesses. It is not a harness" (`docs/user/faq.md`); "Bring your own subscription" (t3.codes); its terms make the user responsible for the providers' terms (`apps/marketing/src/pages/terms-of-service.astro:88-99`). | Listed by OpenAI as a SIWC open-source integration (O6). |

## 6. friday's design

### 6.1 The adapter

An adapter is everything friday knows about one harness. Today it has the "provider" half; the "session" half lands with the AI chat.

```ts
interface ProviderAdapter {
  id: 'claude' | 'codex'
  binary: string                       // 'claude', 'codex'
  configEnv: 'CLAUDE_CONFIG_DIR' | 'CODEX_HOME'
  defaultConfigDir(home): string       // ~/.claude, ~/.codex
  loginArgs: string[]                  // ['auth', 'login'], ['login']
  logoutArgs: string[]                 // ['auth', 'logout'], ['logout']
  status(exe, env): Promise<{ auth, account, configDir, problem }>   // built
  // next, with the chat:
  open(binding, opts: { cwd, resume?: string, model?, permissions }): Promise<ProviderSession>
}

interface ProviderSession {            // one live CLI process
  nativeRef: string                    // Claude session_id, Codex thread id
  send(turn: { text, attachments? }): AsyncIterable<ProviderEvent>
  interrupt(): Promise<void>
  answer(approvalId: string, allow: boolean): void
  close(): Promise<void>
}

type ProviderEvent =                   // the one stream friday stores
  | { type: 'text.delta', text }
  | { type: 'tool.started', callId, name, input }
  | { type: 'tool.finished', callId, output, status }
  | { type: 'approval.needed', approvalId, tool, input }
  | { type: 'turn.finished', status: 'completed' | 'failed' | 'interrupted', usage? }
```

How each adapter talks to its CLI:

- **Claude Code:** `claude -p --input-format stream-json --output-format stream-json --verbose` with `--session-id <uuid>` for a new session and `--resume <id>` to continue; friday tools come in through `--mcp-config` (a local MCP server for `board.patch` and friends); approvals through `--permission-prompt-tool`. This is the same protocol the Agent SDK uses, without the SDK.
- **Codex:** `codex app-server` over stdio, as in the status check: `initialize` with `clientInfo.name = "friday"` (O2), `thread/start` or `thread/resume`, `turn/start`, `turn/interrupt`, and approval requests from the server.

### 6.2 Rules the code keeps (built now)

1. **No secret in friday.** `provider_bindings` has no token column. `settings` holds only version, sign-in state, email, plan, method and a problem sentence. Terminal output passes through and is never written. Tests check the database for anything like a token.
2. **Find the binary like a terminal would.** Search order: the app's PATH, the login shell's PATH (`$SHELL -ilc`, 3 s at most, once per launch), then install folders (`~/.local/bin`, `~/.claude/local`, Homebrew, npm/pnpm/bun/volta globals, nvm and fnm Node versions newest first, mise/asdf shims). The child gets that whole list as PATH, because an npm CLI starts with `#!/usr/bin/env node`.
3. **Set the config folder only when it is not the default.** Claude Code names its keychain item after `CLAUDE_CONFIG_DIR`. I checked this on jxhn-station: `CLAUDE_CONFIG_DIR=~/.claude claude auth status` says `loggedIn: false`, while plain `claude auth status` says `true`. So friday passes the variable only for a second account in another folder.
4. **Status never runs a model.** Claude: `claude auth status --json`. Codex: `app-server` `initialize` + `account/read` with `refreshToken: false` (about 130 ms), with `codex login status` as the fallback for old versions.
5. **Sign-in is the CLI's own command,** in a node-pty terminal inside friday (xterm.js). The pty runs the CLI itself, not a shell. When node-pty cannot load, friday writes a `.command` file and Terminal.app runs it.
6. **Sign-out is the CLI's own command too,** and friday asks first. `claude auth logout` and `codex logout` remove the CLI's stored login, so the CLI is signed out for every app and terminal on the computer that uses that config folder, not only for friday. The confirm dialog says that in plain words and names the command. After the command, friday checks the status again; when the CLI still says "signed in", the row shows the CLI's own error. For Codex, friday runs `codex logout`, the command a person runs in a terminal, not the app-server's `account/logout`. t3code uses neither (section 5).
7. **friday says who it is.** Codex gets `clientInfo.name = "friday"`. friday never sets a user agent or a prompt that claims to be Claude Code.
8. **Plan usage comes from the CLI.** Claude Code: the Agent SDK's usage call. Antigravity (1.5.22 or newer): `agy usage --json`, run with stdin closed and `AGY_CLI_DISABLE_AUTO_UPDATE=true`. friday never checks for the CLI's token file and never reads its keychain item. Recent 1.5 CLIs keep a macOS sign-in in the keychain, so a flat-file check would hide the limits of a signed-in user. A signed-out CLI, an older CLI and a timeout each end in a sentence, never an error. friday shows the reading only for a CLI that its own status check found signed in.

### 6.3 The session lifecycle

```mermaid
stateDiagram-v2
  [*] --> idle: session row created (board coordinator, or independent)
  idle --> starting: John sends a message
  starting --> running: CLI process up; nativeRef known
  running --> awaiting_approval: approval.needed
  awaiting_approval --> running: John answers
  running --> idle: turn.finished (completed / failed / interrupted)
  idle --> starting: next message, with resume = nativeRef
  starting --> rehydrating: CLI says the native session is gone
  rehydrating --> running: new native session, friday's own transcript as handoff
  running --> interrupted_on_boot: friday quit or crashed mid-turn
  interrupted_on_boot --> idle: marked interrupted at next launch
```

### 6.4 Mapping to friday.db

The tables exist (`src/main/boards/schema.ts`). Nothing new is needed for the first chat.

| Provider fact | Table.column | Notes |
| --- | --- | --- |
| Which CLI and account | `sessions.provider_binding_id`, `runs.provider_binding_id` | A run can use another binding than its session (a Codex subagent under a Claude captain). |
| Claude `session_id` / Codex thread id | `sessions.provider_resume` | JSON: `{"kind":"claude","sessionId":"…","cwd":"…"}` or `{"kind":"codex","threadId":"…"}`. Opaque to everything but the adapter. |
| One turn, or one subagent | `runs` (`kind` turn / subagent, `parent_run_id` for the crew tree) | `runs.provider_ref`: the provider's turn id (Codex `turnId`; Claude the assistant message uuid). `base_rev`/`end_rev`: board revisions around the run. |
| Run outcome | `runs.status`, `runs.result` | `result` keeps the final usage numbers the CLI reports (tokens, cost if reported). |
| Text | `messages` (`role`, `content` JSON, `run_id`) | friday's own transcript is the truth. It never reads `~/.claude/projects` or `~/.codex/sessions` at run time, only for a one-time import. |
| Tool call | `tool_calls` (`name`, `input`, `output`, `status`, `scene_rev`) | A board tool records the scene revision it produced. Shell and file tools are stored as the CLI reports them. |

Resume rule: friday passes `provider_resume` back to the same CLI and binding. If the CLI says the session is gone (Claude: "No conversation found with session ID"; Codex: `thread/resume` error), friday starts a new native session, sends a short handoff built from its own `messages`, and replaces `provider_resume`. This is what t3code does (§5).

## 7. Decisions for John

1. **Is friday open source, free, or paid?** This decides Codex subscription mode (§4, case b). Default built now: subscription sign-in for both, as for a local and personal app.
2. **Ask Anthropic for a written yes before distribution** (§4, point 4)? Recommended.
3. **Entrypoint.** t3code sets `CLAUDE_CODE_ENTRYPOINT=t3-code`, and a t3code issue (#24649) says that changed how plan usage is metered. friday sets nothing today. Setting `friday` is honest; leaving the default is the "unmodified" path. Decide with the chat work.
4. **API-key mode in the panel** (a "Use an API key instead" action that runs `claude auth login --console` / `codex login --with-api-key`). Not built; recommended before any distribution.
