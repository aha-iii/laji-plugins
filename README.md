# laji-plugins · 造梦 AI（Zaomeng）独立客户端插件

Laji Agent 的插件包：内嵌一份可独立启动的桌面客户端产物，安装时由宿主解盘到插件目录之外，登记可执行入口，脱离宿主进程树单独运行；卸载时连带清理。

## 插件信息

| 字段 | 值 |
| --- | --- |
| plugin id | `com.nerve.zaomeng` |
| 名称 | 造梦 AI |
| 版本 | 0.1.0 |
| 贡献点 | `standalone`（独立客户端 `zaomeng`） |
| 平台 | `darwin-arm64` |
| 磁贴图标 | `sparkles` |

详见 [`laji.plugin.toml`](./laji.plugin.toml)。

## 目录结构

```
laji.plugin.toml                 # 插件清单（贡献点、入口、平台、图标）

client/                          # 独立客户端源码工程（Electron 主进程 + React 渲染端）
  src/main/                      # 主进程：窗口、生命周期
  src/preload/                   # preload 桥
  src/renderer/
    studio/                      # 造梦AI 创作台视图（原宿主创造模式 studio 皮肤，整套迁入）
    components/                  # Sidebar / ChatView / provider-brand 独立端桩
    bridge.ts / studio-bridge.ts # 渲染端 IPC 桥与创作台执行嘴
    App.tsx / main.tsx          # 渲染端入口（当前仍为占位壳，待接 studio 视图）
  src/shared/                    # 协议类型、模型清单、品牌映射等本地模块
  package.json / vite.config.mts / esbuild.mjs / tsconfig*

standalone/
  darwin-arm64/
    bin/zaomeng                  # 独立客户端入口（当前为 DEV 启动器）
```

- `[[contributions.standalone]]` 的 `dir` 为 `standalone/${platform}`，`entry` 为相对 `dir` 的可执行入口。
- 平台目录 `darwin-arm64`（后续补 `win32-x64`）。

## 迁移进度

### 已完成

- 创作台整套视图从宿主创造模式迁入 `client/src/renderer/studio/`：创作舞台、分镜、画布、资产、工具、短剧工作室（v8）各页与本地状态层（store/specs/threads/format/binding/模型清单）。
- 本地 shared 模块迁入 `client/src/shared/`：媒体路径、模型能力表、模型清单、服务商目录、用户模型。
- 独立端桥接与组件桩：`studio-bridge`、`provider-brand`、`Sidebar`（类型桥到 client-core `RunListEntry`）、`ChatView`（对话页占位）。

### 待完成

1. **依赖自包含**：`client` 仍引用宿主仓的 `@laji/client-core`、`@laji/ui` 与 `scripts/lib/client-vite-aliases.mjs`；`vite.config.mts`、`esbuild.mjs` 里指向 `../../packages`、`../../scripts` 的路径需改成本仓 `vendor/` 或发布依赖。
2. **入口装配**：渲染端 `App.tsx`/`main.tsx` 仍是占位壳，尚未挂接 `StudioSessionView` + `StudioSidebar`，并注入桥的 dispatcher/attacher。
3. **样式引入**：创作台样式来自 `laji-ui/skins/studio/studio.css`、`studio-agent.css`，需随依赖一并带入。
4. **产物替换**：`standalone/darwin-arm64/bin/zaomeng` 是 DEV 启动器；正式分发时把 `standalone/<platform>/` 整体替换为打包出的 macOS `.app` / Windows `.exe`，清单 `entry` 指向产物内可执行文件。

## 开发联调（当前依赖宿主仓）

```sh
# 在宿主开发仓的 apps/zaomeng 下
npm install
npm run build
# 由宿主 dev 环境注入 LAJI_REPO_ROOT 后启动入口
```

## 忽略项

`node_modules/`、`dist/`、`release/`、平台二进制产物不纳入版本管理，见 [`.gitignore`](./.gitignore)。
