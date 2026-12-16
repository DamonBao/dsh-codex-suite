# DSH Codex Suite

[![CI](https://github.com/DamonBao/dsh-codex-suite/actions/workflows/ci.yml/badge.svg)](https://github.com/DamonBao/dsh-codex-suite/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D24.22.3-green.svg)](#development)
[![pnpm](https://img.shields.io/badge/pnpm-11-orange.svg)](#development)

English | [简体中文](README.zh.md)

A suite of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugins that brings **ChatGPT/OpenAI Codex models** and a **Codex-style conversation experience** to the DSH Web UI. Built against DSH `0.3.0-rc.2` (peer range `>=0.3.0-rc.2 <0.4.0-0`).

The repository is a pnpm monorepo containing two independent runtime plugins and one pure bundle package:

| Package | Kind | What it does |
| --- | --- | --- |
| [`@jcy2387/dsh-codex-provider`](packages/codex-provider) | Runtime plugin | Registers the `openai-codex` provider with ChatGPT OAuth login, proactive token refresh, usage dashboard, proxy-aware networking, and a native Settings page. |
| [`@jcy2387/dsh-conversation-ui`](packages/conversation-ui) | Runtime plugin | Adds assistant reveal, auto-expanded thinking, and deliverables while preserving native DSH chat layout and controls. |
| [`@jcy2387/dsh-suite`](packages/all) | Pure bundle | No runtime code — a single profile patch that installs both plugins at once. |

The two plugins are fully decoupled: the Conversation UI works with any model, and the Codex Provider works with the stock chat UI.

---

## Why this suite

**Codex Provider — reliable ChatGPT access without an API key**

- **ChatGPT OAuth, both flows.** Browser-based login with device-code fallback. Login failures are classified into secret-free, localized reasons (region restrictions, callback port conflicts, token exchange errors, network issues…) instead of raw stack traces.
- **IPv6 loopback callback bridge.** pi-ai's OAuth listener only binds IPv4; on IPv6-preferred hosts the suite transparently relays the loopback callback, so login still works.
- **Proactive token refresh.** Access tokens rotate ~5 minutes before expiry with retry backoff; a dead refresh token is detected precisely and surfaces as *reconnect required* instead of failing mid-stream.
- **Usage dashboard.** Plan (shown under its user-facing name such as Plus, Pro 5x, or Pro 20x), credits, and primary/secondary rate-limit windows with used-percent bars and reset times, fetched from the account-scoped ChatGPT endpoint.
- **Banked rate-limit resets.** View how many resets the account has banked and their earliest expiry, then redeem one from a confirmation dialog to restore the 5-hour and weekly limit windows.
- **Proxy-aware networking.** Auto-detects environment and system proxies (macOS / Windows / Linux), routes only OpenAI traffic through them, keeps loopback direct, and exposes an explicit proxy mode (auto / environment / off).
- **Reliability-first defaults.** SSE transport by default (no partial-output duplication on WebSocket failure), 5-minute stream idle timeout, configurable retry policy.
- **Native Settings page** at *Plugins → DSH Codex Suite → codex-provider* localized in all eight DSH built-in languages (zh/en/ja/es/fr/de/ru/pt), with live status, and a loopback-only RPC boundary — credentials never leave the Host.

**Conversation UI — enhancements within native DSH chat**

- **Native presentation.** DSH owns tool groups, work-details modes, process folding, running status, and viewport restoration.
- **Two reveal modes.** `typewriter` (default) progressively reveals graphemes with three presets and a configurable rate; `teleprompter` displays current snapshots. After a turn settles, the remaining queue drains at a faster settle rate before switching to the full snapshot, including stopped, failed, and reduced-motion paths.
- **Thinking preference.** The persisted auto-expand setting opens native streaming reasoning; readers can still collapse it manually.
- **Native assistant features.** Markdown, images, file mentions, stopped markers, and final-answer actions retain DSH behavior.
- **Deliverables card.** Completed turns list file edits and websites with real added/removed line counts. When DSH’s native changed-files card is active, files belong to that card (including diff preview and review) and the plugin adds websites only, so one turn never shows two file cards. Relative and absolute spellings of one file are merged.

---

Plugin display metadata is exported as `locale/<language>.json` for the eight DSH built-in languages, using `meta.title` and `meta.description`. DSH localizes the plugin list, details, and component names; the ordinary package description remains English for npm.

The manifest declares a packaged SVG with `icon: "./icon.svg"`. The suite and both components use the teal code mark.

## Installation

Prerequisites: DeepSeek Harness (`dsh`) `>=0.3.0-rc.2 <0.4.0-0` with the `web` profile, Node.js `^24.22.3 || >=26.13.1`, pnpm 11.

**Install the whole suite (recommended):**

```sh
dsh plugin --profile web add @jcy2387/dsh-suite@0.3.0-rc.2
dsh web
```

**Or install plugins individually:**

```sh
dsh plugin --profile web add @jcy2387/dsh-codex-provider@0.3.0-rc.2
dsh plugin --profile web add @jcy2387/dsh-conversation-ui@0.3.0-rc.2
dsh web
```

**Local development** — link a workspace package instead of the published one:

```sh
dsh plugin --profile web add link:$PWD/packages/codex-provider
dsh plugin --profile web add link:$PWD/packages/conversation-ui
dsh web
```

Install **either** the suite **or** the individual plugins in a given profile. The suite registers `codex-provider` and `conversation-ui` directly; installing their standalone bundles alongside it declares duplicate loader entry ids and prevents startup. Restart dsh after any bundle-list change.

When upgrading from the grouped suite, remove overlays targeting `suite-plugins`; configure `codex-provider` and `conversation-ui` directly. Plugin ids, saved preferences, credentials, and session data remain unchanged.

## Quick start

1. Install the suite (see above) and open the Web UI (`dsh web`).
2. Go to **Plugins → DSH Codex Suite → codex-provider**, click **Connect**, and choose **Browser login** (or **Device login** on a headless/remote machine). Complete the ChatGPT authorization.
3. Back in the chat, pick an `openai-codex` model in the model selector and start talking.
4. Optional: review the usage panel in the same settings page, and tune the conversation stream in **Plugins → DSH Codex Suite (or Conversation UI)**.

## Configuration

Both plugins read deployment defaults from the profile's `cordis.patch.yml` overlay. Conversation UI's `mode`, `preset`, `revealCharsPerSec`, and auto-expand thinking are also live, durable preferences in the plugin settings card.

**Codex Provider** (profile patch ID: `codex-provider`)

| Option | Values | Default | Notes |
| --- | --- | --- | --- |
| `transport` | `sse` \| `websocket` \| `websocket-cached` \| `auto` | `sse` | SSE avoids duplicating partial output if a stream fails late. |
| `streamIdleTimeoutMs` | positive integer | `300000` | Max idle interval while reading one response stream. |
| `timeoutMs` / `websocketConnectTimeoutMs` | positive integer | — | Optional request-level timeouts. |
| `retryPolicy` | retry policy object | built-in | Request retry behavior. |
| `credentialRef` | credential reference | `OPENAI_CODEX_OAUTH` | Harness credential slot holding the OAuth state. |
| `ipv6CallbackBridge` | boolean | `true` | Relay the OAuth loopback callback for IPv6-only hosts. |
| `proactiveRefresh` | boolean | `true` | Refresh tokens ahead of expiry. |
| `proxyMode` | `auto` \| `environment` \| `off` | `auto` | Restart-applied; also editable in the Settings page. |

**Conversation UI** (profile patch ID: `conversation-ui`)

| Option | Values | Default | Notes |
| --- | --- | --- | --- |
| `mode` | `typewriter` \| `teleprompter` | `typewriter` | Deployment default reveal style; also editable live in Settings. |
| `preset` | `realtime` \| `balanced` \| `silky` | `balanced` | Deployment default smoothing cadence; also editable live in Settings. |
| `revealCharsPerSec` | 5–200 | `80` | Typewriter reveal rate; also editable live in Settings. |
| `scrollSpeedPxPerSec` | 1–200 | `48` | Deprecated compatibility field; DSH owns scrolling. |
| `maxScrollSpeedPxPerSec` | 1–2000 | `1000` | Deprecated compatibility field; DSH owns scrolling. |

To temporarily disable the Conversation UI without uninstalling it, apply the bundled [`conversation-ui-off.yml`](packages/conversation-ui/conversation-ui-off.yml) overlay:

```yaml
- id: conversation-ui
  disabled: true
```

### Settings surfaces

| Location | Controls |
| --- | --- |
| Plugins → DSH Codex Suite → codex-provider | Connect/disconnect account, login method, usage dashboard, banked-reset view and redemption, proxy mode. |
| Plugins → DSH Codex Suite (or Conversation UI) | Reveal mode, smoothing preset, reveal speed, auto-expand thinking (all live), plugin version, one-click update for npm installs. |

## Architecture

Each runtime plugin ships two halves:

- **Host half** (Node) — Cordis plugin: provider registration, OAuth lifecycle, networking, settings persistence. Loaded from the package root.
- **Web half** (browser) — React views discovered through the `dsh.client` manifest. The Codex Provider contributes the Settings section; the Conversation UI replaces the assistant node view and wraps tool rows.

The halves communicate through two narrow channels: an inline **boot-config global** (`window.__DSH_CONVERSATION_UI_CONFIG__`) injected into the served HTML carries validated plugin config to the browser, and the **authenticated Connection RPC** carries settings reads/writes back to the Host. Secrets (tokens, proxy URLs) never cross the RPC boundary.

Package-level docs: [codex-provider](packages/codex-provider/README.md) · [conversation-ui](packages/conversation-ui/README.en.md) · [suite](packages/all/README.md)

## DSH 0.3.0-rc.2 compatibility

The provider uses pi-ai `1.10.0` types, matching the DSH adapter, and the suite builds against the DSH `0.3.0-rc.2` closure (cordis `4.2.0`, loader `1.2.0`, schemastery `3.20.0`, React `19.3`). DSH 0.3 requires Node.js `^24.22.3 || >=26.13.1`. The Conversation UI leaves live status and scrolling to DSH and uses its localized duration units for completed Turns, including stopped and failed outcomes.

DSH `0.3.0-rc.2` keeps every contract these plugins bind. It retires the optional `@deepseek-ai/dsh-cua-bundle` in favor of a built-in Computer use profile setting (`ui-cua.enabled`, with automatic profile migration), adds the `plugins.item.control` keyed slot, row icons, and `pluginNavigation.openItem` to the plugin manager, adjusts the session panel's activity-fold budget, and makes the agent loop accept the deprecated `agents` profile config with a warning. None of these move the seats the Codex plugins occupy, so the rc.1 source needed only the closure and version bump; the rc.2 Web app adds the built-in computer-use packages.

The 0.3 client runtime turns every client UI package into a dynamic plugin: `@deepseek-ai/dsh-client-ui-slots` and `@deepseek-ai/dsh-client-ui-primitives` expose their browser factories only through their `/client` entry, so this suite loads them through the browser module table (and its Vitest alias). The assistant node hook context gained the required `usePresentation` factory, `ChatPresentationPolicy` gained `programCallsOpen`, and node renderers read `usePresentation` from their props. Media queries now come from the framework-provided `useMediaQuery` standard prop, so the client manifest injects `@deepseek-ai/dsh-client-ui-responsive`. Session surface helpers moved from `@deepseek-ai/dsh-session/surface` to `@deepseek-ai/dsh-session/types`, and the pi-ai resolved profile renamed `requestImageMaxBytes` to `maxImageBytes` beside the new `requestImageBudgetCount`.

On the Host side, 0.3 WebServer routes declare an auth policy, resolve it through Connection's synchronous `webserver/authorize` listener, and hand the admitted Peer to the route handler. Both plugin RPC channels keep the default `required` policy and use that Peer instead of admitting the request themselves; calling `connection.admit` from a plugin now reads the private `connection.authentication` sub-service. Built-in General Settings rows moved into group item slots and list slots wrap each winner in a `[data-slot-item]` root; neither seat the Codex plugins occupy moves.

Both plugins typecheck, pass their unit suites (127 + 61 tests), and boot in an isolated DSH `0.3.0-rc.2` Web profile: the boot graph serves both client bundles, the Conversation UI boot-config global is injected into the served HTML, and both plugin RPC channels answer through WebServer-admitted routes. A Playwright pass over that Web profile then confirmed the browser side end to end: both plugin pages and both settings cards render with live state, a saved setting persists across a reload, the eight DSH built-in languages switch live, and the console stays clean. Restart DSH after replacing an older plugin version.

## DSH 0.1.7-rc.2 startup

Upgrade the Suite to `0.1.7-rc.2` when running DSH `0.1.7-rc.2`. Suite `0.1.7-rc.1` installed DSH `dsh-settings` `0.1.7-rc.1` beside the host, and the newer host disables that incompatible copy, leaving Codex Provider waiting for Settings. The updated Suite uses the host's Settings service. Restart DSH after updating the plugin.

## Upgrading to DSH 0.1.7-rc.1

On the first start of each profile, the plugins import `openai-codex.proxyMode` and `conversation-ui.thinkAutoExpand` from `$DSH_HOME/settings.yaml`, falling back to `settings.yaml.imported` when the live file is absent. Values are written to that profile’s `cordis.patch.yml`; the compatibility import only fills missing profile values. A successful import records a `.plugin-settings-migrations/` marker so later resets are not undone. Failed imports retain the source and retry on restart. DSH’s own importer renames the old file to `.imported`; back up DSH_HOME before upgrading.

The provider keeps using `OPENAI_CODEX_OAUTH` in the original credential store; no credential is moved or deleted. Sessions and attachments remain owned by DSH and are not rewritten by this plugin. Keep the same DSH_HOME to retain them. Account and proxy controls live on the plugin’s `codex-provider` component page; conversation preferences live on the Suite or standalone Conversation UI configuration page.

## Development

Requirements: Node.js `^24.22.3 || >=26.13.1` and pnpm `11.7`.

```sh
pnpm install
pnpm run check        # typecheck + test + build + pack dry-run, same as CI
```

Per-package commands:

```sh
pnpm --filter @jcy2387/dsh-codex-provider check      # typecheck + test + build + publint
pnpm --filter @jcy2387/dsh-conversation-ui typecheck
pnpm --filter @jcy2387/dsh-conversation-ui test
pnpm --filter @jcy2387/dsh-conversation-ui build
pnpm --dir packages/all pack --dry-run
```

Tests run on [vitest](https://vitest.dev) — 19 suites covering the OAuth state machine, token refresh, network/proxy detection, usage and banked-reset parsing, the settings controllers, and the streaming client views. Client tests resolve the installed published DSH packages (a small module-table stand-in instantiates the shipped browser factory bundles). CI verifies release tags match all three package versions and audits the published tarball contents, then runs a consumer smoke test that installs the packed tarballs into a scratch project (resolving the published peer ranges against the real registry) and imports every Node-side entry point.

### Release

Publishing is automated by the **Release** workflow ([`.github/workflows/release.yml`](.github/workflows/release.yml)), which runs whenever a GitHub Release is published. It requires the release tag to equal the shared version of all three packages (an optional `v` prefix is stripped), re-runs the full quality gates, packs the three tarballs, verifies the suite bundle no longer carries `workspace:` ranges, and publishes to npm in dependency order (provider → conversation UI → suite) with **provenance** via **OIDC trusted publishing** — no long-lived `NPM_TOKEN` secret is involved.

One-time setup: configure [trusted publishing](https://docs.npmjs.com/trusted-publishing) on npmjs.com for `@jcy2387/dsh-codex-provider`, `@jcy2387/dsh-conversation-ui`, and `@jcy2387/dsh-suite`, each authorizing repository `DamonBao/dsh-codex-suite` with workflow `release.yml` (no environment).

The dist-tag follows the GitHub Release's pre-release flag: a full release (checkbox unchecked) publishes under `latest` — including rc versions — while a pre-release publishes under the channel tag derived from the version (`0.1.2-alpha.4` → `alpha`, `0.1.2-rc.1` → `rc`). The workflow is idempotent — a package whose version already exists on npm is skipped, so a re-run after a partial failure republishes only what is missing.

A typical release:

```sh
# bump the version in all three packages/*/package.json files, then:
pnpm run check
VERSION="$(node -p "require('./packages/codex-provider/package.json').version")"
git commit -am "release: $VERSION"
git tag "$VERSION"
git push origin main --tags
```

Then create and publish a GitHub Release for that tag. Dependabot checks GitHub Actions dependencies weekly. npm version updates are intentionally not enabled for Dependabot: it regenerates `pnpm-lock.yaml` without the workspace overrides, so its PRs cannot pass `pnpm install --frozen-lockfile` — bump dependencies manually with `pnpm update`.

### Repository layout

```text
.
├─ packages/
│  ├─ codex-provider/     # @jcy2387/dsh-codex-provider
│  │  ├─ src/             # Host half: OAuth, refresh, network, usage, banked resets, LLM adapter
│  │  ├─ src/client/      # Web half: Settings section UI
│  │  ├─ tests/           # 13 vitest suites
│  │  └─ cordis.patch.yml
│  ├─ conversation-ui/    # @jcy2387/dsh-conversation-ui
│  │  ├─ src/             # Host half: config bridge, settings RPC
│  │  ├─ src/client/      # Web half: stream views, cards, native-scroll bridge
│  │  ├─ tests/           # 6 vitest suites
│  │  └─ cordis.patch.yml
│  └─ all/                # @jcy2387/dsh-suite (pure bundle, no runtime code)
├─ .github/workflows/ci.yml       # validate + tarball audit + consumer smoke
├─ .github/workflows/release.yml  # npm publish on GitHub Release
├─ pnpm-workspace.yaml
└─ README.md / README.zh.md
```

## Troubleshooting

- **Browser login never completes** — the callback bridge listens on `127.0.0.1:1455`; make sure the port is free and the browser can reach loopback. The settings page classifies the exact failure (port conflict, timeout, state mismatch…).
- **Region not supported** — OpenAI rejects the login for unsupported regions; the settings page surfaces this as a distinct reason. A proxy (`proxyMode`) can change the egress route (restart required).
- **`reauth required` after some time** — the refresh token expired or was revoked (e.g. password change). Reconnect once from the settings page.

## License

[MIT](LICENSE) © jcy2387
