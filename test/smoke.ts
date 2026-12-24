import { strict as assert } from "node:assert"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../index.ts"

const ids = [
  "deepseek-flash",
  "deepseek-v4-flash",
  "deepseek-v4.1-flash",
  "glm-5.3",
  "glm-5.3-flash",
  "gpt-6-luna",
  "k3",
  "kimi-for-coding",
  "kimi-k3",
  "kimi-k3-256k",
  "qwen3.8-flash",
]

const catalog = {
  deepseek: {
    models: {
      "deepseek-flash": { name: "DeepSeek V4.1 Flash", limit: { context: 1_000_000, output: 384_000 }, modalities: { input: ["text", "image"], output: ["text"] } },
      "deepseek-v4-flash": { name: "DeepSeek V4 Flash", limit: { context: 1_000_000, output: 384_000 }, modalities: { input: ["text", "image"], output: ["text"] } },
      "deepseek-v4.1-flash": {
        name: "DeepSeek V4.1 Flash",
        limit: { context: 1_000_000, output: 384_000 },
        modalities: { input: ["text", "image"], output: ["text"] },
        reasoning_options: [{ type: "toggle" }, { type: "effort", values: ["low", "high", "max"] }],
      },
    },
  },
  zhipuai: {
    models: {
      "glm-5.3": {
        name: "GLM-5.3",
        family: "glm",
        tool_call: true,
        release_date: "2025-06-01T00:00:00Z",
        interleaved: { field: "reasoning_content" },
        cost: { input: 1, output: 2, cache_read: 0.1, cache_write: 0.2 },
        limit: { context: 1_000_000, output: 131_072 },
        modalities: { input: ["text"], output: ["text"] },
        reasoning_options: [{ type: "effort", values: ["low", "high", "max"] }],
      },
      "glm-5.3-flash": { name: "GLM-5.3-Flash", tool_call: true, limit: { context: 1_000_000, output: 131_072 }, modalities: { input: ["text", "image", "video", "pdf"], output: ["text"] } },
    },
  },
  "kimi-code-plan-global": {
    models: {
      "kimi-for-coding": { name: "Kimi for Coding", tool_call: true, limit: { context: 1_048_576, output: 32_768 }, modalities: { input: ["text", "image", "video"], output: ["text"] } },
      "k3-256k": { name: "Kimi K3-256K", tool_call: true, limit: { context: 262_144, output: 131_072 }, modalities: { input: ["text", "image"], output: ["text"] } },
      "k3": { name: "Kimi K3", family: "kimi", tool_call: true, release_date: "2025-04-01T00:00:00Z", cost: { input: 0.5, output: 1.5, cache_read: 0.05, cache_write: 0 }, limit: { context: 1_048_576, output: 131_072 }, modalities: { input: ["text", "image"], output: ["text"] } },
    },
  },
  openrouter: {
    models: {
      "openai/gpt-6-luna": { name: "GPT 6 Luna", tool_call: true, limit: { context: 1_050_000, output: 128_000 }, modalities: { input: ["text", "image", "pdf"], output: ["text"] } },
    },
  },
  "alibaba-cn": {
    models: {
      "qwen3.8-flash": {
        name: "Qwen3.8 Flash",
        tool_call: true,
        limit: { context: 1_000_000, output: 131_072 },
        modalities: { input: ["text", "image", "video"], output: ["text"] },
        reasoning_options: [{ type: "toggle" }, { type: "effort", values: ["low", "medium", "xhigh"] }, { type: "budget_tokens", max: 262_144 }],
      },
    },
  },
  "z-vendor": {
    models: {
      "tie-break-model": { name: "From Z", limit: { context: 16_000, output: 2_000 }, modalities: { input: ["text"], output: ["text"] } },
    },
  },
  "a-vendor": {
    models: {
      "tie-break-model": { name: "From A", limit: { context: 32_000, output: 4_000 }, modalities: { input: ["text"], output: ["text"] } },
    },
  },
  "llmgateway": {
    models: {
      "mimo-v2.6-flash": {
        name: "MiMo V2.6 Flash (LLMGateway)",
        limit: { context: 1_048_576, output: 65_536 },
        modalities: { input: ["text"], output: ["text"] },
        reasoning_options: [{ type: "effort", values: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      },
    },
  },
  "xiaomi-token-plan-ams": {
    models: {
      "mimo-v2.6-flash": {
        name: "MiMo V2.6 Flash",
        limit: { context: 1_048_576, output: 65_536 },
        modalities: { input: ["text"], output: ["text"] },
        reasoning_options: [{ type: "toggle" }],
      },
    },
  },
}

type FakeState = {
  stored: unknown
  storageRemovals: number
  replacedModels: Array<Record<string, any>>
  addedModels: Array<Record<string, any>>
  updatedProvider: Record<string, any> | undefined
  addedProviderID: string | undefined
  removedProviders: string[]
  reloads: number
  integration: Record<string, any> | undefined
  integrationMethods: Array<Record<string, any>>
  removedMethods: Array<{ integrationID: string; method: Record<string, any> }>
}

const originalFetch = globalThis.fetch
let lastAuth: string | undefined
let remoteCatalogFetches = 0
let gatewayIds = ids
let gatewayFetches = 0

globalThis.fetch = async (input, init) => {
  const url = String(input)
  if (url.includes("/v1/models")) {
    gatewayFetches++
    lastAuth = new Headers(init?.headers).get("authorization") ?? undefined
    return Response.json({ data: gatewayIds.map((id) => ({ id })) })
  }
  if (url.startsWith("https://models.dev/api.json")) {
    remoteCatalogFetches++
    return Response.json(catalog)
  }
  throw new Error(`Unexpected URL: ${url}`)
}

// The plugin reads OpenCode's models.dev cache from disk instead of the network.
const catalogDir = await mkdtemp(join(tmpdir(), "sailing3d-catalog-"))
const catalogFile = join(catalogDir, "models.json")
await writeFile(catalogFile, JSON.stringify(catalog), "utf8")

function createContext(options: {
  options?: Record<string, unknown>
  connectKey?: string
  configuredApiKey?: string
  cached?: unknown
  emitEvents?: string[]
  eventDelayMs?: number
  configuredOnly?: Record<string, Record<string, any>>
  failIntegrationRegistration?: boolean
} = {}) {
  const state: FakeState = {
    stored: undefined,
    storageRemovals: 0,
    replacedModels: [],
    addedModels: [],
    updatedProvider: undefined,
    addedProviderID: undefined,
    removedProviders: [],
    reloads: 0,
    integration: undefined,
    integrationMethods: [],
    removedMethods: [],
  }

  const configuredModel = {
    id: "deepseek-flash",
    name: "My DeepSeek alias",
    limit: { context: 12_000, output: 1_000 },
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    compatibility: { reasoningField: "reasoning_content" },
    settings: { temperature: 0.2 },
  }

  const removedProviders = new Set<string>()
  const transforms: Array<(editor: any) => void> = []
  let providerSettings: Record<string, unknown> = {
    customOption: true,
    ...(options.configuredApiKey ? { apiKey: options.configuredApiKey } : { apiKey: "{env:SAILING3D_API_KEY}" }),
  }
  let providerModels = new Map<string, Record<string, any>>([
    [configuredModel.id, configuredModel],
    ...Object.entries(options.configuredOnly ?? {}),
  ])

  const makeEditor = () => ({
    get: (providerID: string) =>
      removedProviders.has(providerID)
        ? undefined
        : {
            provider: { id: "sailing3d", settings: { ...providerSettings } },
            models: new Map(providerModels),
          },
    add: (input: { info: { id: string; settings?: Record<string, unknown> }; models: Array<Record<string, any>> }) => {
      removedProviders.delete(input.info.id)
      state.addedProviderID = input.info.id
      state.addedModels = input.models
      if (input.info.settings) providerSettings = { ...input.info.settings }
      providerModels = new Map(input.models.map((m) => [m.id, m]))
    },
    update: (_id: string, mutate: (provider: any) => void) => {
      const provider: Record<string, any> = {
        name: "old name",
        activation: "enabled",
        package: "old",
        settings: { ...providerSettings },
      }
      mutate(provider)
      providerSettings = { ...provider.settings }
      state.updatedProvider = provider
    },
    remove: (providerID: string) => {
      removedProviders.add(providerID)
      state.removedProviders.push(providerID)
    },
    models: {
      set: (_id: string, models: Array<Record<string, any>>) => {
        state.replacedModels = models
        providerModels = new Map(models.map((m) => [m.id, m]))
      },
      update: () => {},
      remove: () => {},
    },
  })

  const context = {
    options: { catalogFile, ...(options.options ?? {}) },
    provider: {
      // Reflect live mutated provider settings so literal apiKey overwrite bugs are caught.
      get: async () => ({ data: { settings: { ...providerSettings } } }),
      transform: async (callback: (editor: any) => void) => {
        transforms.push(callback)
        callback(makeEditor())
      },
      reload: async () => {
        state.reloads++
        // The real host re-applies every registered transform on reload.
        for (const callback of transforms) callback(makeEditor())
      },
    },
    integration: {
      transform: async (callback: (editor: any) => void) => {
        if (options.failIntegrationRegistration) throw new Error("integration transform unavailable")
        callback({
          list: () => [],
          get: () => undefined,
          update: (id: string, mutate: (integration: Record<string, any>) => void) => {
            const integration: Record<string, any> = { id, name: undefined }
            mutate(integration)
            state.integration = integration
          },
          remove: () => assert.fail("unexpected integration remove"),
          method: {
            list: () => [],
            update: (registration: Record<string, any>) => {
              state.integrationMethods.push(registration.method)
            },
            remove: (integrationID: string, method: Record<string, any>) => {
              state.removedMethods.push({ integrationID, method })
            },
          },
        })
      },
      connection: {
        active: async () => (options.connectKey ? { type: "credential", id: "cred_test", label: "Sailing3D Gateway", method: "key" } : undefined),
        resolve: async () => (options.connectKey ? { type: "key", key: options.connectKey } : undefined),
      },
    },
    event: {
      subscribe: (opts?: { signal?: AbortSignal }) => {
        const signal = opts?.signal
        return (async function* () {
          for (const type of options.emitEvents ?? []) {
            await new Promise((resolve) => setTimeout(resolve, options.eventDelayMs ?? 0))
            yield { type }
          }
          await new Promise<void>((resolve) => {
            if (!signal || signal.aborted) return resolve()
            signal.addEventListener("abort", () => resolve(), { once: true })
          })
        })()
      },
    },
    storage: {
      get: async () => options.cached,
      set: async (_key: string, value: unknown) => {
        state.stored = value
      },
      remove: async () => {
        state.storageRemovals++
      },
      scan: async () => ({ entries: [], next: undefined }),
    },
  } as any

  return { context, state }
}

// 1. An explicit provider key wins over /connect, survives transform + refresh,
//    and SAILING3D_API_KEY in the process environment is ignored entirely.
process.env.SAILING3D_API_KEY = "env-key"
{
  const { context, state } = createContext({
    connectKey: undefined,
    configuredApiKey: "literal-key",
    emitEvents: ["models-dev.refreshed"],
    eventDelayMs: 20,
  })
  const cleanup = await plugin.setup(context)
  assert.equal(lastAuth, "Bearer literal-key")
  assert.equal(state.addedProviderID, undefined)
  assert.deepEqual(state.replacedModels.map(({ id }) => id), ids)
  assert.equal(state.updatedProvider?.integrationID, "sailing3d")
  assert.equal(state.updatedProvider?.settings.apiKey, "literal-key", "explicit literal apiKey must not be overwritten by placeholder")
  assert.equal(state.updatedProvider?.settings.customOption, true)
  assert.ok(state.replacedModels.every((model) => model.limit.context > 0 && model.limit.output > 0))
  assert.ok(state.replacedModels.every((model) => model.capabilities.output.includes("text")))
  const deepseek = state.replacedModels.find(({ id }) => id === "deepseek-flash")!
  assert.equal(deepseek.name, "My DeepSeek alias")
  assert.equal(deepseek.limit.context, 1_000_000)
  assert.equal(deepseek.compatibility.reasoningField, "reasoning_content")
  assert.deepEqual(deepseek.settings, { temperature: 0.2 })
  const kimi = state.replacedModels.find(({ id }) => id === "kimi-k3-256k")!
  assert.equal(kimi.limit.context, 262_144)
  assert.deepEqual(kimi.capabilities.input, ["text", "image"])
  const glm = state.replacedModels.find(({ id }) => id === "glm-5.3")!
  assert.equal(glm.family, "glm")
  assert.equal(glm.time.released, Date.parse("2025-06-01T00:00:00Z"))
  assert.equal(glm.cost[0].output, 2)
  assert.equal(glm.cost[0].cache.read, 0.1)
  assert.equal(glm.compatibility.reasoningField, "reasoning_content")
  const k3 = state.replacedModels.find(({ id }) => id === "k3")!
  assert.equal(k3.limit.context, 1_048_576)
  assert.equal(k3.family, "kimi")
  assert.equal(k3.cost[0].output, 1.5)
  const kimiK3 = state.replacedModels.find(({ id }) => id === "kimi-k3")!
  assert.equal(kimiK3.limit.context, 1_048_576)
  assert.equal(kimiK3.cost[0].cache.read, 0.05)
  assert.ok(state.stored)
  assert.equal(state.reloads, 0)
  // Only the /connect key method is registered; the env method is not.
  assert.equal(state.integration?.id, "sailing3d")
  assert.equal(state.integration?.name, "Sailing3D Gateway")
  assert.deepEqual(state.integrationMethods, [{ type: "key", label: "Sailing3D API key" }])
  assert.deepEqual(state.removedMethods, [
    { integrationID: "sailing3d", method: { type: "env", names: ["SAILING3D_API_KEY"] } },
  ])
  // Subsequent refresh must still authenticate with the preserved literal key.
  lastAuth = undefined
  await new Promise((resolve) => setTimeout(resolve, 450))
  assert.equal(lastAuth, "Bearer literal-key")
  assert.equal(state.removedProviders.length, 0)
  await cleanup?.()
}

// 2. Falls back to the /connect credential when no explicit provider key exists.
{
  delete process.env.SAILING3D_API_KEY
  const { context, state } = createContext({ connectKey: "connect-key" })
  const cleanup = await plugin.setup(context)
  assert.equal(lastAuth, "Bearer connect-key")
  assert.equal(state.updatedProvider?.settings.apiKey, "{env:SAILING3D_API_KEY}")
  assert.deepEqual(state.replacedModels.map(({ id }) => id), ids)
  await cleanup?.()
}

// 3. Logging out removes the provider and drops the cached inventory; an
//    environment variable alone is not a credential anymore.
{
  process.env.SAILING3D_API_KEY = "env-key"
  lastAuth = undefined
  const cached = [{ id: "from-cache", name: "From Cache", limit: { context: 1, output: 1 }, capabilities: { tools: true, input: ["text"], output: ["text"] } }]
  const { context, state } = createContext({ cached })
  const cleanup = await plugin.setup(context)
  assert.equal(lastAuth, undefined, "an env var must not trigger discovery")
  assert.deepEqual(state.removedProviders, ["sailing3d"])
  assert.equal(state.storageRemovals, 1)
  assert.equal(state.addedProviderID, undefined)
  assert.equal(state.stored, undefined)
  assert.deepEqual(state.replacedModels, [])
  delete process.env.SAILING3D_API_KEY
  await cleanup?.()
}

// 4. Model filters and catalog opt-out options are honoured.
{
  const { context, state } = createContext({ options: { includeModels: ["^glm-5"], catalog: false }, connectKey: "connect-key" })
  const cleanup = await plugin.setup(context)
  assert.deepEqual(state.replacedModels.map(({ id }) => id), ["glm-5.3", "glm-5.3-flash", "deepseek-flash"])
  assert.equal(state.replacedModels[0].limit.context, 200_000)
  await cleanup?.()
}

// 5. A missing models.dev cache stays offline when catalogFallback is disabled.
{
  const { context, state } = createContext({
    options: { catalogFile: join(catalogDir, "missing.json"), catalogFallback: false },
    connectKey: "connect-key",
  })
  const cleanup = await plugin.setup(context)
  assert.deepEqual(state.replacedModels.map(({ id }) => id), ids)
  assert.equal(state.replacedModels[0].limit.context, 200_000)
  assert.equal(state.replacedModels[0].limit.output, 32_000)
  assert.ok(state.replacedModels[0].capabilities.input.includes("image"))
  await cleanup?.()
}

// 6. A models-dev.refreshed event triggers an immediate refresh.
{
  const { context, state } = createContext({ emitEvents: ["models-dev.refreshed"], connectKey: "connect-key" })
  const cleanup = await plugin.setup(context)
  await new Promise((resolve) => setTimeout(resolve, 450))
  assert.ok(state.reloads >= 1, "expected a provider reload after models-dev.refreshed")
  await cleanup?.()
}

// 7. Config-only models are preserved when discovery does not return them.
{
  const retired = {
    id: "retired-model",
    name: "Retired Model",
    limit: { context: 4096, output: 1024 },
    capabilities: { tools: false, input: ["text"], output: ["text"] },
  }
  const { context, state } = createContext({ configuredOnly: { "retired-model": retired }, connectKey: "connect-key" })
  const cleanup = await plugin.setup(context)
  const kept = state.replacedModels.find(({ id }) => id === "retired-model")
  assert.ok(kept, "expected the config-only model to be preserved")
  assert.equal(kept.name, "Retired Model")
  assert.equal(kept.limit.context, 4096)
  assert.deepEqual(state.replacedModels.filter(({ id }) => id !== "retired-model").map(({ id }) => id), ids)
  await cleanup?.()
}

// 8. catalogFallback is on by default and fetches models.dev when the cache is missing;
//    subsequent refreshes reuse the in-memory remote snapshot instead of refetching.
{
  const before = remoteCatalogFetches
  const { context, state } = createContext({
    options: {
      catalogFile: join(catalogDir, "missing-fallback.json"),
      catalogFallback: "https://models.dev/api.json?case=8",
    },
    connectKey: "connect-key",
    emitEvents: ["models-dev.refreshed"],
    eventDelayMs: 20,
  })
  const cleanup = await plugin.setup(context)
  assert.equal(remoteCatalogFetches, before + 1)
  const glm = state.replacedModels.find(({ id }) => id === "glm-5.3")!
  assert.equal(glm.cost[0].output, 2)
  assert.equal(glm.family, "glm")
  await new Promise((resolve) => setTimeout(resolve, 450))
  assert.equal(remoteCatalogFetches, before + 1, "expected in-memory cache to avoid redundant remote catalog fetch")
  await cleanup?.()
}

// 9. A failing integration registration never breaks discovery.
{
  const { context, state } = createContext({ connectKey: "connect-key", failIntegrationRegistration: true })
  const cleanup = await plugin.setup(context)
  assert.equal(lastAuth, "Bearer connect-key")
  assert.deepEqual(state.replacedModels.map(({ id }) => id), ids)
  assert.equal(state.integration, undefined)
  await cleanup?.()
}

// 10. A refresh that finds no credential tears the provider down again.
{
  const options = { connectKey: "connect-key" as string | undefined, emitEvents: ["credential.updated"], eventDelayMs: 30 }
  const { context, state } = createContext(options)
  const cleanup = await plugin.setup(context)
  assert.deepEqual(state.replacedModels.map(({ id }) => id), ids)
  assert.deepEqual(state.removedProviders, [])
  // Log out while the plugin is still running.
  options.connectKey = undefined
  await new Promise((resolve) => setTimeout(resolve, 450))
  assert.deepEqual(state.removedProviders, ["sailing3d"])
  assert.ok(state.reloads >= 1, "expected a provider reload after the credential disappeared")
  assert.ok(state.storageRemovals >= 1, "expected the cached inventory to be cleared")
  await cleanup?.()
}

// 11. Discovery failures with a live credential still fall back to the cache.
{
  const cached = [
    { id: "from-cache", name: "From Cache", limit: { context: 1, output: 1 }, capabilities: { tools: true, input: ["text"], output: ["text"] } },
  ]
  const { context, state } = createContext({ connectKey: "connect-key", cached, options: { catalog: false } })
  const failing = globalThis.fetch
  globalThis.fetch = async (input) => {
    if (String(input).includes("/v1/models")) throw new Error("network down")
    return failing(input)
  }
  const cleanup = await plugin.setup(context)
  globalThis.fetch = failing
  assert.deepEqual(state.replacedModels.map(({ id }) => id), ["from-cache", "deepseek-flash"])
  assert.deepEqual(state.removedProviders, [])
  await cleanup?.()
}

// 12. Connecting while the plugin runs (/connect -> credential.updated) exposes
//     models without a restart, matching the built-in providers.
{
  const options = { connectKey: undefined as string | undefined, emitEvents: ["credential.updated"], eventDelayMs: 30 }
  const { context, state } = createContext(options)
  const cleanup = await plugin.setup(context)
  // No credential yet: provider absent.
  assert.deepEqual(state.removedProviders, ["sailing3d"])
  assert.deepEqual(state.replacedModels, [])
  assert.equal(state.addedProviderID, undefined)
  // The user pastes a key through /connect.
  options.connectKey = "connect-key"
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal(state.addedProviderID, "sailing3d")
  assert.deepEqual(state.addedModels.map(({ id }) => id), ids)
  assert.ok(state.stored, "expected the inventory to be persisted after connecting")
  assert.ok(state.reloads >= 1, "expected a provider reload after connecting")
  await cleanup?.()
}

// 13. Reasoning variants are generated from the models.dev catalog.
{
  const { context, state } = createContext({ connectKey: "connect-key" })
  const cleanup = await plugin.setup(context)

  const deepseek = state.replacedModels.find(({ id }) => id === "deepseek-v4.1-flash")!
  assert.deepEqual(deepseek.variants, [
    { id: "off", body: { thinking: { type: "disabled" } } },
    { id: "low", body: { reasoning_effort: "low" } },
    { id: "high", body: { reasoning_effort: "high" } },
    { id: "max", body: { reasoning_effort: "max" } },
  ])

  // Effort-only models get no off variant.
  const glm = state.replacedModels.find(({ id }) => id === "glm-5.3")!
  assert.deepEqual(glm.variants, [
    { id: "low", body: { reasoning_effort: "low" } },
    { id: "high", body: { reasoning_effort: "high" } },
    { id: "max", body: { reasoning_effort: "max" } },
  ])

  // `budget_tokens` descriptors are not mapped to a request field.
  const qwen = state.replacedModels.find(({ id }) => id === "qwen3.8-flash")!
  assert.deepEqual(qwen.variants, [
    { id: "off", body: { thinking: { type: "disabled" } } },
    { id: "low", body: { reasoning_effort: "low" } },
    { id: "medium", body: { reasoning_effort: "medium" } },
    { id: "xhigh", body: { reasoning_effort: "xhigh" } },
  ])

  // Models without reasoning_options in the catalog stay variant-free.
  assert.deepEqual(state.replacedModels.find(({ id }) => id === "kimi-k3-256k")!.variants, [])
  await cleanup?.()
}

// 14. catalogVariants turns generation off, variantEfforts narrows it.
{
  const { context, state } = createContext({ options: { catalogVariants: false }, connectKey: "connect-key" })
  const cleanup = await plugin.setup(context)
  assert.ok(state.replacedModels.every((model) => (model.variants ?? []).length === 0))
  await cleanup?.()
}
{
  const { context, state } = createContext({ options: { variantEfforts: ["high", "off"] }, connectKey: "connect-key" })
  const cleanup = await plugin.setup(context)
  const deepseek = state.replacedModels.find(({ id }) => id === "deepseek-v4.1-flash")!
  assert.deepEqual(deepseek.variants, [
    { id: "off", body: { thinking: { type: "disabled" } } },
    { id: "high", body: { reasoning_effort: "high" } },
  ])
  // The allowlist also filters the toggle-derived off variant.
  const glm = state.replacedModels.find(({ id }) => id === "glm-5.3")!
  assert.deepEqual(glm.variants, [{ id: "high", body: { reasoning_effort: "high" } }])
  await cleanup?.()
}

// 15. Explicitly configured non-empty variants win, while default empty arrays do not block generated metadata.
{
  const { context, state } = createContext({
    connectKey: "connect-key",
    configuredOnly: {
      "deepseek-v4.1-flash": {
        id: "deepseek-v4.1-flash",
        variants: [{ id: "mine", body: { reasoning_effort: "high" } }],
      },
      "glm-5.3": {
        id: "glm-5.3",
        variants: [],
        cost: [],
      },
    },
  })
  const cleanup = await plugin.setup(context)
  const deepseek = state.replacedModels.find(({ id }) => id === "deepseek-v4.1-flash")!
  assert.deepEqual(deepseek.variants, [{ id: "mine", body: { reasoning_effort: "high" } }])
  const glm = state.replacedModels.find(({ id }) => id === "glm-5.3")!
  assert.equal(glm.variants.length, 3, "empty configured variants array must not block catalogVariants")
  assert.equal(glm.cost[0].output, 2, "empty configured cost array must not block catalog cost")
  await cleanup?.()
}

// 16. Removed gateway models are NOT resurrected on reload.
{
  gatewayIds = [...ids]
  const { context, state } = createContext({
    connectKey: "connect-key",
    emitEvents: ["credential.updated"],
    eventDelayMs: 20,
    options: { catalog: false },
  })
  const cleanup = await plugin.setup(context)
  assert.ok(state.replacedModels.some(({ id }) => id === "glm-5.3-flash"))

  gatewayIds = ids.filter((id) => id !== "glm-5.3-flash")
  await new Promise((resolve) => setTimeout(resolve, 450))
  assert.ok(state.reloads >= 1)
  assert.ok(
    !state.replacedModels.some(({ id }) => id === "glm-5.3-flash"),
    "removed gateway model must not be resurrected by reload",
  )
  gatewayIds = [...ids]
  await cleanup?.()
}

// 17. `dev-kb` (if returned by `/v1/models`) is treated as a normal discovered model
//     and does not trigger repeated remote models.dev fetches on subsequent refreshes.
{
  gatewayIds = [...ids, "dev-kb"]
  const before = remoteCatalogFetches
  const { context, state } = createContext({
    connectKey: "connect-key",
    emitEvents: ["models-dev.refreshed"],
    eventDelayMs: 20,
    options: { catalogFallback: "https://models.dev/api.json?case=17" },
  })
  const cleanup = await plugin.setup(context)
  const devKb = state.replacedModels.find(({ id }) => id === "dev-kb")
  assert.ok(devKb, "dev-kb should appear as a normal discovered model")
  assert.equal(devKb.name, "dev-kb")
  assert.equal(devKb.limit.context, 200_000)
  assert.equal(remoteCatalogFetches, before + 1)

  await new Promise((resolve) => setTimeout(resolve, 450))
  assert.equal(remoteCatalogFetches, before + 1, "custom model ID must not refetch models.dev on every refresh")
  gatewayIds = [...ids]
  await cleanup?.()
}

// 18. Non-positive or overflowing refreshMs/refreshHours do not cause a tight polling loop.
{
  const fetchesBefore = gatewayFetches
  const { context } = createContext({
    connectKey: "connect-key",
    options: { refreshMs: 0, refreshHours: 0, timeoutMs: 0, catalog: false },
  })
  const cleanup = await plugin.setup(context)
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.equal(gatewayFetches, fetchesBefore + 1, "refreshMs: 0 must fall back to default interval instead of polling tightly")
  await cleanup?.()
}

// 19. resolveCatalogModel breaks equal-rank provider ties deterministically.
{
  gatewayIds = ["tie-break-model"]
  const { context, state } = createContext({ connectKey: "connect-key", options: { catalogFallback: false } })
  const cleanup = await plugin.setup(context)
  const model = state.replacedModels.find(({ id }) => id === "tie-break-model")!
  assert.equal(model.name, "From A", "should pick a-vendor over z-vendor deterministically")
  assert.equal(model.limit.context, 32_000)
  gatewayIds = [...ids]
  await cleanup?.()
}

// 20. Forwarding aliases (`flash`, `flash-strict`, `pro`) receive default off/low/medium/high
//     variants and 1M context, non-thinking aliases (`local`, `dev-kb`) stay variant-free,
//     and `mimo-v2.6-flash` prefers the official provider record.
{
  gatewayIds = ["flash", "flash-strict", "pro", "local", "dev-kb", "mimo-v2.6-flash"]
  const { context, state } = createContext({ connectKey: "connect-key", options: { catalogFallback: false } })
  const cleanup = await plugin.setup(context)

  const expectedDefault = [
    { id: "off", body: { thinking: { type: "disabled" } } },
    { id: "low", body: { reasoning_effort: "low" } },
    { id: "medium", body: { reasoning_effort: "medium" } },
    { id: "high", body: { reasoning_effort: "high" } },
  ]
  const flash = state.replacedModels.find(({ id }) => id === "flash")!
  const flashStrict = state.replacedModels.find(({ id }) => id === "flash-strict")!
  const pro = state.replacedModels.find(({ id }) => id === "pro")!
  assert.deepEqual(flash.variants, expectedDefault)
  assert.deepEqual(flashStrict.variants, expectedDefault)
  assert.deepEqual(pro.variants, expectedDefault)
  assert.equal(flash.limit.context, 1_000_000)
  assert.equal(flashStrict.limit.context, 1_000_000)
  assert.equal(pro.limit.context, 1_000_000)
  assert.deepEqual(state.replacedModels.find(({ id }) => id === "local")!.variants, [])
  assert.deepEqual(state.replacedModels.find(({ id }) => id === "dev-kb")!.variants, [])

  const mimo = state.replacedModels.find(({ id }) => id === "mimo-v2.6-flash")!
  assert.equal(mimo.name, "MiMo V2.6 Flash")
  assert.deepEqual(mimo.variants, [{ id: "off", body: { thinking: { type: "disabled" } } }])

  gatewayIds = [...ids]
  await cleanup?.()
}

globalThis.fetch = originalFetch
await rm(catalogDir, { recursive: true, force: true })
console.log(
  JSON.stringify({
    provider: "sailing3d",
    scenarios: 20,
    modelCount: ids.length,
  }),
)
