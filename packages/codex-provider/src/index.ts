/**
 * OpenAI Codex as an installable DeepSeek Harness LLM provider.
 * The Host half owns OAuth and provider registration; the browser half is
 * published from `./client` and discovered through the `dsh.client` manifest.
 */

import { importLegacySettings } from './legacy-settings.ts'
import { homedir } from 'node:os'
import { access } from 'node:fs/promises'
import { resolve as resolvePath } from 'node:path'
import { createModels } from '@earendil-works/pi-ai'
import type { AuthContext, Provider, Transport } from '@earendil-works/pi-ai'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-client-connection'
import { credentialRef, isCredentialRefName } from '@deepseek-ai/dsh-credentials'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { resolveRetryPolicy, RetryPolicySchema } from '@deepseek-ai/dsh-llm'
import type { ResolvedRetryPolicy, RetryPolicyConfig } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import type { ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
// Activates the ctx.settings Context merge used below.
import type {} from '@deepseek-ai/dsh-settings'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { CodexAuthService, codexAuthModels } from './auth-service.ts'
import { startCodexIpv6CallbackBridge } from './callback-bridge.ts'
import { mountRpcChannel } from './channel-bridge.ts'
import { CODEX_PROVIDER, CodexCredentialStore } from './credential-store.ts'
import { CodexNetworkManager } from './network.ts'
import { codexDispatchProvider } from './provider.ts'
import { CodexResetService } from './reset-service.ts'
import { CODEX_AUTH_RPC_CHANNEL, handleCodexAuthRpc } from './rpc.ts'
import { CodexTokenRefresher } from './token-resolver.ts'
import type { CodexNetworkState, CodexProxyMode } from './types.ts'
import { CodexUsageService } from './usage-service.ts'

export { CodexAuthService } from './auth-service.ts'
export type { CodexAuthModels } from './auth-service.ts'
export { CodexTokenRefresher } from './token-resolver.ts'
export type { CodexRefreshSink, CodexTokenRefresherOptions } from './token-resolver.ts'
export { CodexResetService, parseCodexResetCreditsPayload, parseCodexResetRedeemPayload } from './reset-service.ts'
export { CodexUsageService, parseCodexUsagePayload } from './usage-service.ts'
export type { CodexUsageModels } from './usage-service.ts'
export type * from './types.ts'
export { CODEX_PROVIDER, CodexCredentialStore } from './credential-store.ts'

/** Stable Cordis plugin name. */
export const name = 'codex-provider'
/** Required Host services. Connection is optional so headless profiles still work. */
export const inject = ['llm', 'credentials', 'settings']

/** Default Harness credential reference holding serialized Codex OAuth state. */
export const DEFAULT_CREDENTIAL_REF = 'OPENAI_CODEX_OAUTH'
/**
 * Reliability-first default transport. Upstream `auto` falls back to SSE only
 * before WebSocket stream events begin; a later WebSocket failure must remain
 * terminal because replaying the request could duplicate partial output.
 */
export const DEFAULT_CODEX_TRANSPORT: Transport = 'sse'
/** Default maximum idle interval while reading one Codex response stream. */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000
/** Default request-level base64 image payload bound required by dsh-llm-pi-ai. */
const DEFAULT_MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024
/** Default retained request-image occurrences per request required by dsh-llm-pi-ai. */
const DEFAULT_MAX_REQUEST_IMAGES = 50
/** Default oldest-image offload step per count overflow required by dsh-llm-pi-ai. */
const DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM = 10
/** Default total-pixel request-image budget required by dsh-llm-pi-ai. */
const DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET = 2048 * 2048
/** Default raw request-image byte target required by dsh-llm-pi-ai. */
const DEFAULT_REQUEST_IMAGE_MAX_BYTES = 1024 * 1024
/** Default divisor of the aggregate request-image budget required by dsh-llm-pi-ai. */
const DEFAULT_REQUEST_IMAGE_BUDGET_COUNT = 20

/** User-configurable provider settings. */
export interface Options {
  credentialRef?: string
  transport?: Transport
  timeoutMs?: number
  websocketConnectTimeoutMs?: number
  streamIdleTimeoutMs?: number
  retryPolicy?: RetryPolicyConfig
  ipv6CallbackBridge?: boolean
  proactiveRefresh?: boolean
  proxyMode?: CodexProxyMode
}

/** Resolved live configuration supplied by Cordis. */
export interface Config extends Omit<Options, 'proxyMode'> {
  proxyMode: Volatile<CodexProxyMode>
}

const CodexTransportSchema = z.union(['sse', 'websocket', 'websocket-cached', 'auto'])
const CodexProxyModeSchema = z.union(['auto', 'environment', 'off'])
const StreamIdleTimeoutSchema = z.number()
  .min(Number.MIN_VALUE)
  .max(MAX_TIMER_DELAY_MS)
  .default(DEFAULT_STREAM_IDLE_TIMEOUT_MS)

/** Persisted user setting for the next Host startup. */
export interface CodexProviderSettings {
  proxyMode: CodexProxyMode
}

/** Legacy section name used when importing pre-0.1.7 settings. */
export const CODEX_SETTINGS_NAMESPACE = 'openai-codex'
/** Restart-applied settings schema exposed to Harness configuration surfaces. */
export const CodexProviderSettings: z<CodexProviderSettings> = z.object({
  proxyMode: CodexProxyModeSchema.default('auto'),
})

/** Runtime schema for provider configuration. */
export const Config = z.object({
  credentialRef: z.string().role('credential-ref').default(DEFAULT_CREDENTIAL_REF),
  transport: CodexTransportSchema.default(DEFAULT_CODEX_TRANSPORT),
  timeoutMs: z.natural(),
  websocketConnectTimeoutMs: z.natural(),
  streamIdleTimeoutMs: StreamIdleTimeoutSchema,
  retryPolicy: RetryPolicySchema,
  ipv6CallbackBridge: z.boolean().default(true),
  proactiveRefresh: z.boolean().default(true),
  proxyMode: CodexProxyModeSchema.default('auto').volatile(),
})

/** Fully resolved provider profile settings. */
export interface ResolvedConfig {
  credentialRef: CredentialRef
  transport: Transport
  timeoutMs?: number
  websocketConnectTimeoutMs?: number
  streamIdleTimeoutMs: number
  retryPolicy: ResolvedRetryPolicy
  ipv6CallbackBridge: boolean
  proactiveRefresh: boolean
  proxyMode: CodexProxyMode
}

/** Resolve defaults and timer bounds before registering the route. */
export function resolveConfig(config: Options): ResolvedConfig {
  const streamIdleTimeoutMs = config.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
  if (!Number.isFinite(streamIdleTimeoutMs)
    || streamIdleTimeoutMs <= 0
    || streamIdleTimeoutMs > MAX_TIMER_DELAY_MS) {
    throw new Error(
      `@jcy2387/dsh-codex-provider: streamIdleTimeoutMs must be positive and no greater than ${MAX_TIMER_DELAY_MS}`,
    )
  }
  return {
    credentialRef: credentialRef(config.credentialRef ?? DEFAULT_CREDENTIAL_REF),
    transport: config.transport ?? DEFAULT_CODEX_TRANSPORT,
    ...config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs },
    ...config.websocketConnectTimeoutMs === undefined
      ? {}
      : { websocketConnectTimeoutMs: config.websocketConnectTimeoutMs },
    streamIdleTimeoutMs,
    retryPolicy: resolveRetryPolicy(config.retryPolicy, '@jcy2387/dsh-codex-provider: retryPolicy'),
    ipv6CallbackBridge: config.ipv6CallbackBridge ?? true,
    proactiveRefresh: config.proactiveRefresh ?? true,
    proxyMode: config.proxyMode ?? 'auto',
  }
}

/** Reject a catalog that cannot drive Harness context budgeting and compaction. */
export function assertCodexCatalog(provider: Provider): void {
  const models = provider.getModels()
  if (models.length === 0) throw new Error('Codex model catalog is empty')
  for (const model of models) {
    if (!Number.isSafeInteger(model.contextWindow) || model.contextWindow <= 0) {
      throw new Error(`Codex model ${JSON.stringify(model.id)} has no positive contextWindow`)
    }
    if (!Number.isSafeInteger(model.maxTokens) || model.maxTokens <= 0) {
      throw new Error(`Codex model ${JSON.stringify(model.id)} has no positive maxTokens`)
    }
  }
}

/** Register the provider, OAuth lifecycle, and optional loopback-only Web RPC. */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig({ ...config, proxyMode: config.proxyMode.get() })
  const settingsNs = ctx.fiber.entry?.options.id ?? 'codex-provider'
  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber))
  importLegacySettings(ctx, CODEX_SETTINGS_NAMESPACE, settingsNs)
  const activeProxyMode = resolved.proxyMode
  const network = new CodexNetworkManager(activeProxyMode)
  const networkSnapshot = (): CodexNetworkState => {
    const configuredProxyMode = config.proxyMode.get()
    return {
      ...network.status(),
      activeProxyMode,
      configuredProxyMode,
      restartRequired: configuredProxyMode !== activeProxyMode,
    }
  }
  const networkState = networkSnapshot()
  if (networkState.issue !== undefined) {
    ctx.logger('dsh-codex-provider').warn(
      `OpenAI Codex proxy auto-detection warning: ${networkState.issue}`,
    )
  }
  ctx.effect(
    () => () => network.dispose(),
    '@jcy2387/dsh-codex-provider: restore network dispatcher',
  )
  const credentials = new CodexCredentialStore(ctx.credentials, resolved.credentialRef)
  const piProvider = openaiCodexProvider()
  assertCodexCatalog(piProvider)
  const piOauth = piProvider.auth.oauth
  if (piOauth === undefined) {
    throw new Error('@jcy2387/dsh-codex-provider: Codex provider exposes no OAuth handler')
  }

  const authModels = createModels({ credentials })
  authModels.setProvider(piProvider)
  const auth = new CodexAuthService(
    codexAuthModels(authModels),
    credentials,
    () => startCodexIpv6CallbackBridge(
      undefined,
      undefined,
      resolved.ipv6CallbackBridge,
    ),
    (error, method) => {
      ctx.logger('dsh-codex-provider').warn(
        new Error(`OpenAI Codex ${method} login failed`, { cause: error }),
      )
    },
  )
  const refresher = new CodexTokenRefresher(authModels, credentials, auth, {
    // The same locked rotation pi-ai performs lazily, driven ahead of expiry.
    // pi-ai 0.84 requires a caller signal; proactive rotation has no deadline
    // of its own, so hand it one that never aborts.
    refresh: credential => piOauth.refresh(credential, new AbortController().signal),
    proactive: resolved.proactiveRefresh,
    onRefreshFailure: (error) => {
      ctx.logger('dsh-codex-provider').warn(
        new Error('OpenAI Codex token refresh failed', { cause: error }),
      )
    },
  })
  auth.setStateListener(state => refresher.observe(state))

  const profile: ResolvedPiAiProviderProfile = {
    provider: CODEX_PROVIDER,
    displayName: piProvider.name,
    piProvider: codexDispatchProvider(piProvider),
    // The catalog is materialized from pi-ai's own Codex provider and asserted
    // serviceable above, so no model carries a deferred diagnostic; dsh
    // >=0.1.5-alpha.2 requires the map to exist and reads it per request.
    modelErrors: new Map(),
    configuredMaxTokens: new Map(),
    streamIdleTimeoutMs: resolved.streamIdleTimeoutMs,
    maxRequestImageBytes: DEFAULT_MAX_REQUEST_IMAGE_BYTES,
    maxRequestImages: DEFAULT_MAX_REQUEST_IMAGES,
    imageOffloadCountQuantum: DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM,
    requestImagePixelBudget: DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET,
    requestImageBudgetCount: DEFAULT_REQUEST_IMAGE_BUDGET_COUNT,
    maxImageBytes: DEFAULT_REQUEST_IMAGE_MAX_BYTES,
    retryPolicy: resolved.retryPolicy,
    transport: resolved.transport,
    ...resolved.timeoutMs === undefined ? {} : { timeoutMs: resolved.timeoutMs },
    ...resolved.websocketConnectTimeoutMs === undefined
      ? {}
      : { websocketConnectTimeoutMs: resolved.websocketConnectTimeoutMs },
  }
  const profiles = new Map([[CODEX_PROVIDER, profile]])
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    resolveApiKey: async () => (await refresher.getAuth(CODEX_PROVIDER))?.auth.apiKey,
    auth: { credentials, authContext: codexAuthContext(ctx) },
    resolveAttachments: (): AttachmentStore | undefined => ctx.get('attachments'),
    onReplayDegrade: ({ provider, model, reason }) => {
      ctx.logger('dsh-codex-provider').warn(
        `codex-provider: unusable replay state on assistant history for route "${provider}/${model}";`
        + ` sending that message as provider-neutral content (${reason})`,
      )
    },
  })
  ctx.llm.registerAdapter([CODEX_PROVIDER], adapter)

  const usage = new CodexUsageService(refresher, credentials)
  const reset = new CodexResetService(refresher, credentials)
  const rpcService = {
    status: () => auth.status(),
    network: async () => networkSnapshot(),
    setProxyMode: async (mode: CodexProxyMode) => {
      await ctx.settings.update(settingsNs, { proxyMode: mode })
      return networkSnapshot()
    },
    usage: async () => {
      try {
        return await usage.load()
      } catch (error) {
        ctx.logger('dsh-codex-provider').warn(new Error('OpenAI Codex usage lookup failed', { cause: error }))
        throw error
      }
    },
    resetCredits: async () => {
      try {
        return await reset.list()
      } catch (error) {
        ctx.logger('dsh-codex-provider').warn(
          new Error('OpenAI Codex reset-credits lookup failed', { cause: error }),
        )
        throw error
      }
    },
    redeemResetCredit: async (creditId: string | null) => {
      try {
        return await reset.redeem(creditId)
      } catch (error) {
        ctx.logger('dsh-codex-provider').warn(
          new Error('OpenAI Codex reset redemption failed', { cause: error }),
        )
        throw error
      }
    },
    login: (method: Parameters<CodexAuthService['login']>[0]) => auth.login(method),
    cancel: () => auth.cancel(),
    logout: () => auth.logout(),
  }
  ctx.effect(() => () => auth.dispose(), '@jcy2387/dsh-codex-provider: drain OAuth')
  ctx.effect(
    () => () => { refresher.dispose() },
    '@jcy2387/dsh-codex-provider: drain token refresher',
  )
  // Arm proactive refresh from a credential stored before this Host started.
  void refresher.start()
  // dsh 0.1.5: the connection Host registry no longer mounts dedicated channel
  // routes for external callers, so the plugin serves its own prefix route with
  // the identical trust fence and wire envelope (see channel-bridge.ts).
  mountRpcChannel(
    ctx,
    CODEX_AUTH_RPC_CHANNEL,
    (endpoint, payload) => handleCodexAuthRpc(rpcService, endpoint, payload),
    '@jcy2387/dsh-codex-provider: account RPC',
  )
}

/**
 * Ambient auth resolution for pi-ai collections: credential references first,
 * then the frozen launch environment, plus file probes for provider-native
 * credential files. Mirrors the Harness pi-ai adapter's own context.
 */
function codexAuthContext(ctx: Context): AuthContext {
  return {
    async env(name) {
      if (isCredentialRefName(name)) {
        const hit = await ctx.credentials.resolve(credentialRef(name))
        if (hit !== undefined) return hit.value
      }
      return launchEnvironmentOf(ctx).get(name)?.value
    },
    async fileExists(path) {
      const expanded = path.startsWith('~/') || path === '~'
        ? resolvePath(homedir(), path.slice(1).replace(/^\//, ''))
        : path
      try {
        await access(expanded)
        return true
      } catch {
        return false
      }
    },
  }
}
