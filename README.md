# OpenCode Sailing3D 模型发现插件

一个 OpenCode v2 插件：从 Sailing3D New API 网关发现模型 ID，并用 OpenCode 已缓存的
[models.dev](https://models.dev) 快照补充上下文长度、模态、价格、family 和推理档位变体等元数据。
插件不依赖 LLM，也不会修改 OpenCode 配置文件。

## 环境要求

- OpenCode v2.0.14 或更高
- 本地校验需要 Node.js 22+
- Sailing3D API Key，来源二选一：
  - 通过 `/connect` 保存的 **Sailing3D Gateway** 账号（推荐）
  - provider 配置里显式写的 `apiKey`

插件不从环境变量读取任何**凭据**（`OPENCODE_MODELS_PATH` / `XDG_CACHE_HOME` 仍会影响缓存路径，
见「工作原理」）。

## 安装

```sh
# 安装
opencode plugin add github:sailing3d/opencode-sailing3d-model-discovery
# 查看已安装的插件
opencode plugin list
# 更新到最新版本（改完插件后也用它生效）
opencode plugin update github:sailing3d/opencode-sailing3d-model-discovery
# 只改了配置没改插件时用这个
opencode reload
```

## 首次使用

装完插件**还不会有模型**——没有凭据时插件刻意不注册 provider（见「凭据」）。顺序是：

1. `opencode plugin add ...` 安装插件；
2. TUI 里 `/connect` → 选择 **Sailing3D Gateway** → 粘贴 key，
   或命令行 `opencode auth login sailing3d --method key`；
3. 模型选择器立刻出现 `sailing3d/...`，**不需要重启**（凭据事件触发重新发现）。

反过来，注销凭据后模型也会立即消失，这是预期行为而不是 bug。

## 凭据

插件按以下顺序解析用于「模型发现」的 key：

1. provider 配置里直接写的 `apiKey`（不是 `{env:...}` 占位符）。
2. 通过 `/connect` 为 **Sailing3D Gateway** 保存的凭据。

插件**不从环境变量读取凭据**：`SAILING3D_API_KEY` 既不是凭据来源，也不会被注册成 integration 的
`env` 方法，因此 `opencode auth list` 里不会再出现这一行。

两者都取不到时，插件不会再用旧清单兜底，而是**删除 `sailing3d` provider 并清空缓存的模型清单**，
模型选择器里的 Sailing3D 模型随之消失。之后用 `/connect` 连上（或写显式 `apiKey`）即可恢复，
不需要重启：插件监听凭据变更事件并立即重新发现。

### `/connect` 与 integration 注册

插件用 `@opencode/ai/providers/openai-compatible` 注册 `sailing3d` provider。OpenCode 只按
provider 的 `integrationID` **引用**凭据来源，integration 本身不会自动存在，所以插件在启动时用
`ctx.integration.transform` 注册 `sailing3d`（显示名 **Sailing3D Gateway**），只声明一种方法：

- `key`：在 TUI 里 `/connect` → 选择 **Sailing3D Gateway** 并粘贴密钥；也可用
  `opencode auth login sailing3d --method key`。凭据由 OpenCode 存进凭据库（SQLite），不写进配置。

启动时插件还会调用 `method.remove` 注销 0.3.0 遗留的 `env` 方法，避免残留的环境变量在
`opencode auth list` 里显示成一个连接。

注册是运行期行为，每次启动重新注册，不会改写配置文件。

未配置显式 `apiKey` 时，provider 设置里保留 `{env:SAILING3D_API_KEY}` 占位符：OpenCode 不会对
插件注入的 provider 设置做 `{env:...}` 替换，真实认证来自上面的 integration。若在配置里显式提供
了非占位符的 `apiKey`，插件会保留它，不会被占位符覆盖：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "sailing3d": { "settings": { "apiKey": "sk-..." } }
  }
}
```

## 工作原理

启动时插件请求网关的模型列表，并读取 OpenCode 缓存的 models.dev 快照
（`~/.cache/opencode/models.json`；兼容 `$XDG_CACHE_HOME` 与 `%USERPROFILE%`），然后合并进
`sailing3d` provider。它每 6 小时刷新一次，并在这几类事件后立即刷新：`models-dev.refreshed`
（重读缓存）、`credential.updated` / `credential.switched` / `integration.updated`。

如果需要立刻让新改的配置或刚上线的模型生效，直接执行 `opencode reload` 或重启 OpenCode 即可。

「上一次成功的清单」只在**凭据仍然可用、但某次发现请求失败**时作为兜底。凭据本身消失时
（注销 `/connect` 且没有显式 `apiKey`），插件会**立刻**删除 `sailing3d` provider 并清空缓存清单
——在启动、`opencode reload`、凭据事件触发的刷新这三条路径上都成立。

模型清单的缓存路径按顺序取：`catalogFile` 选项 → `OPENCODE_MODELS_PATH` →
`~/.cache/opencode/models.json` → 该目录下最新的 `models*.json`（仅在前面候选都未命中时才扫描目录）。

该缓存由 OpenCode 自行维护。`catalogFallback` **默认开启**：插件只在缓存缺失、过期、或缺少
某个已发现模型的元数据时，才去请求 `https://models.dev/api.json`，并对远程结果做内存缓存与失败冷却，
避免网关存在自定义模型 ID 时每次刷新都重复下载全量目录；设 `catalogFallback: false` 可完全离线
（此时退回 OpenCode 的文档默认值：tools 开启、text+image 输入、200k 上下文、32k 输出）。

发现结果里没有、但配置中显式定义的模型会被保留。网关的模型 ID 就是 OpenCode 的模型 ID
（包括 `dev-kb` 等自定义模型 ID，插件不再做特殊硬编码处理）；一个小型显式别名表把网关名称映射到
models.dev 的 slug（例如 `k3-256k`）。

同一个模型在 models.dev 里可能来自不同 provider 且记录不同。插件对已知模型使用确定的
provider 优先级，同优先级时按 provider 名称字典序稳定选择，并在记录冲突时告警。

## 选项

在 `opencode.json(c)` 中用对象形式传入选项：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:sailing3d/opencode-sailing3d-model-discovery",
      "options": {
        "refreshHours": 6,
        "catalog": true,
        "timeoutMs": 15000,
        "includeModels": ["^glm-"],
        "excludeModels": ["-preview$"],
        // 默认开启；设 false 可完全离线
        "catalogFallback": true,
        // 默认开启；按 models.dev 生成思考档位变体
        "catalogVariants": true,
        // 只保留网关真正认的档位（可选）
        "variantEfforts": ["off", "low", "high"]
      }
    }
  ]
}
```

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `baseURL` | `string` | `https://ai-api.sailing3d.cn/v1` | 网关基础 URL。 |
| `gatewayURL` | `string` | `${baseURL}/models` | 完整的网关模型列表端点。 |
| `catalogFile` | `string` | `~/.cache/opencode/models.json` | OpenCode 的 models.dev 缓存路径。 |
| `catalogFallback` | `boolean \| string` | `true` | 缓存缺失、过期或不完整时请求 models.dev（默认开启，含内存缓存与失败冷却）。设 `false` 则仅用缓存、完全离线；字符串可指定自定义 URL。 |
| `catalogMaxAgeMs` | `number` | `86400000` | 超过该缓存年龄后才会启用 `catalogFallback`（允许为 `0`）。 |
| `refreshMs` | `number` | `21600000` | 刷新间隔（毫秒，必须为正数，上限 24.8 天）。 |
| `refreshHours` | `number` | `6` | 刷新间隔（小时，必须为正数）。 |
| `timeoutMs` | `number` | `15000` | 单次请求超时（毫秒，必须为正数）。 |
| `catalog` | `boolean` | `true` | 设为 `false` 可跳过 models.dev 元数据补充。 |
| `includeModels` | `string[]` | `[]` | 只保留匹配任一正则的模型 id。 |
| `excludeModels` | `string[]` | `[]` | 丢弃匹配任一正则的模型 id。 |
| `catalogVariants` | `boolean` | `true` | 依据 models.dev 的 `reasoning_options` 为每个模型生成思考档位变体；设 `false` 则不生成。 |
| `variantEfforts` | `string[]` | `[]`（全部） | 只生成列出的档位，并按此顺序排列；`off` 也需显式列出才会保留。 |

## 变体（思考档位）

网关本身不提供档位信息（`/v1/models` 只返回 id），但 OpenCode 的变体可以从 models.dev 的
`reasoning_options` 推导出来。插件默认对每个模型生成对应变体：

| 变体 | 请求体字段 | 来源 |
| --- | --- | --- |
| `#off` | `{"thinking":{"type":"disabled"}}` | models.dev 有 `toggle` 类型（且没有 `none` 档） |
| `#none` `#low` `#medium` `#high` `#max` … | `{"reasoning_effort":"<档位>"}` | models.dev 的 `effort` 档位列表 |

用法：在 `/models` 里选择模型的变体，或直接 `-m sailing3d/deepseek-v4.1-flash#high`。
`budget_tokens` 类型的描述无法映射成请求字段，会被跳过（不会瞎猜）。

注意：

- **默认（不带变体）就是开启思考**，用的是网关/模型自己的默认档；`#off` 才是关闭。
- 网关对不认识的档位**静默忽略**：实测 deepseek 系列认 `none` / `low` / `high`，
  `minimal` / `medium` / `xhigh` / `max` 不报错但也无效。只想要可用档位时用 `variantEfforts`
  收窄，例如 `["off", "low", "high"]`。
- 配置里手写的非空 `variants` **优先**于自动生成的结果（按模型 id 覆盖）；空的 `[]` 不会挡住自动生成。
- 自动生成的变体只依赖 models.dev 元数据（`flash` / `flash-strict` / `pro` 这类网关转发别名在 catalog 无元数据时默认提供 `off` / `low` / `medium` / `high` 与 `1M` 上下文；`local` / `dev-kb` 等不思考模型不生成变体）：设 `catalog: false` 或其它模型在 models.dev 没有 `reasoning_options` 时，不会生成变体。

## 排查

插件只打印带 `[sailing3d-model-sync]` 前缀的诊断信息，走的是 OpenCode server 的 stdout。

| 现象 | 检查 / 结论 |
| --- | --- |
| 模型选择器里没有 `sailing3d/...` | ① `opencode plugin list` 确认插件已加载；② `opencode auth list` 应有 `Sailing3D Gateway … stored`——没有就是还没 `/connect`，连上后应立即出现，不用重启 |
| `auth list` 里出现以 `environment` 结尾的 Sailing3D 行 | 要么插件还是 0.3（`opencode plugin update`），要么配置里仍写着 `providers.sailing3d.env`——0.4 起已不参与模型发现，建议删掉 |
| 改了配置或想立刻重拉模型清单 | 只改配置/重拉清单 → `opencode reload`；改了插件 → `opencode plugin update` |
| 上下文长度 / 价格是默认值 | `~/.cache/opencode/models.json` 的 mtime 超过 24 小时即过期，`catalogFallback`（默认开启）会请求 models.dev；离线时设 `catalogFallback: false` 并接受默认值 |
| 某个模型调用报 `model id does not exist` | 网关自身不一致：`/v1/models` 给出 `kimi-k3-256k`，聊天接口却要求 `k3`。插件原样透传 ID、不做猜测，属网关侧问题 |

## 开发校验

```sh
npm ci
npm run check
npm test
```

仓库为单入口插件（`index.ts`，`exports["."]`），冒烟测试使用固定 fixture，不会请求网关。
插件只从 OpenCode 凭据存储或显式 provider 配置读取凭据，从不打印或持久化它。

### 本地测试

OpenCode 不会为「裸本地目录」加载的插件注入 `@opencode/plugin`，因此本地检出必须作为包安装：

```sh
opencode plugin add "git+file:///absolute/path/to/opencode-sailing3d-model-discovery"
opencode reload
```

改完代码用 `opencode reload` 重载即可；依赖或版本有变动时再跑一次 `opencode plugin update "git+file:///…"` 重新安装。
