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
  src/main/                      # 主进程：窗口、生命周期、IPC 分发
  src/preload/                   # preload 桥（向渲染端暴露 window.nerve）
  src/renderer/
    studio/                      # 造梦AI 创作台视图（原宿主创造模式 studio 皮肤，整套迁入）
    components/                  # Sidebar / ChatView / provider-brand 独立端桩
    bridge.ts / studio-bridge.ts # 渲染端 IPC 桥与创作台执行嘴（桥缺失时兜底）
    App.tsx / main.tsx          # 渲染端入口：已挂接 StudioSidebar + StudioSessionView
  src/shared/                    # 协议类型、模型清单、品牌映射等本地模块
  vendor/                        # 自包含依赖闭包：client-core / ui 源码与样式表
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
- **依赖自包含**：`@laji/client-core`、`@laji/ui`、`@nerve-ext/webview` 的传递闭包（95 个源文件）vendor 到 `client/vendor/`；`vite.config.mts`、`esbuild.mjs`、两个 `tsconfig` 的别名与路径全部改指仓内 vendor，不再依赖宿主仓 `packages/` 与 `scripts/`。
- **入口装配**：`App.tsx` 挂接 `StudioSidebar` + `StudioSessionView`，会话/运行以空桩喂入；`main.tsx` 在 `<html>` 落 `data-workbench-skin="studio"` 并按宿主顺序引入基础表与四张 studio 样式表；`bridge.ts` 在 preload 未注入 `window.nerve` 时返回拒绝/空解绑，不再抛 `undefined`。
- **样式引入**：`studio.css`、`studio-v8.css`、`studio-timeline.css`、`studio-agent.css` 及 `styles.css`、`ui-styles.css`、`theme.css` 一并入仓。
- **本地出片栈移植**：媒体上传/扫描、出图/出片、MLX 分段、关键帧、ffmpeg 合成、串行队列、模型配置文件、模型探测、密钥存储等 15 个主进程模块迁入 `client/src/main/studio/`；精简版密钥存储 `client/src/main/secrets.ts`（加密落盘，无加密后端拒绝明文降级）。
- **主进程 IPC 装配**：`src/main/index.ts` 建默认工作区 `userData/Studio/default`、注入 `safeStorage` 密钥库、按工作区缓存队列、登记媒体 scheme；补齐 `studio:pickUpload/assets/generate/cancel/active/keyframes/concat/queue/space/models/models:save`、`secrets:setModelApiKey`、`model:probe` 全部 handler；生成心跳按 jobId 推 `studio:progress` 事件。
- **渲染端接线**：`App.tsx` 注册 dispatcher 槽（引擎未连时明确回「会话引擎尚未连接」，本地出图/出片不走该槽）；Agent 模式 `onSend` 经 dispatch 槽投递，失败记日志。本地生成记录由仓内 `store`（localStorage）维护，不依赖 daemon。
- **发布产物与索引**：`pluginhub/index.json` 市场清单（release 条目，mac-arm64 资产 + sha256/体积）；electron-builder 出 `Zaomeng AI.app`（arm64），打为 `zaomeng-<ver>-mac-arm64.zip`，解压根目录平铺 `laji.plugin.toml` + `standalone/darwin-arm64/`，宿主自动探测 `.app/Contents/MacOS/<bin>`。首版 `v0.1.0` 已发 GitHub Release。

### 待完成

1. **daemon 引擎复用**：多步推理 / Agent 会话链（runs 列表、chat 流式、dispatch、审批与计划卡）仍未接；`client-core` daemon 目录尚未 vendor，独立壳还不能读共享 endpoint 连宿主在线引擎。当前 Agent 模式按未就绪兜底，本地直接出图/出片已闭环。
2. **产物补全**：mac-arm64 首版已出 `.app` zip；Windows `win32-x64` `.exe` 待补。当前 `.app` 未做 macOS 代码签名 / 公证，首次打开可能被 Gatekeeper 拦；正式分发需补签名身份。
3. **vendor 类型基线**：renderer `tsc` 剩余报错全部位于 vendor（strict 推断、`events.ts` 既有基线、`Icon.tsx` 注册表缺键），不阻塞 Vite 打包；需对照主仓基线区分既有错与新引入错，并补全图标闭包。
4. **仓库可见性 / 市场源**：远程仓当前为 private。宿主远程下载走匿名镜像（无凭据），private 仓的清单与 Release 资产拉不到；要进公开市场需先把仓改为 public，或在本机用本地目录旁加载。索引源 URL：`https://cdn.jsdelivr.net/gh/aha-iii/laji-plugins@main/pluginhub/index.json`（仅公开仓可达）。

## 开发联调

```sh
cd client
npm install
npm run build:renderer   # Vite 打包渲染端
npx vite preview         # 浏览器预览（无 preload，桥接走兜底桩，首页可静态渲染）
npm run build:main       # esbuild 打包主进程 / preload
npm run start            # Electron 桌面窗（需先完成 build:main）
```

## 忽略项

`node_modules/`、`dist/`、`release/`、平台二进制产物不纳入版本管理，见 [`.gitignore`](./.gitignore)。
