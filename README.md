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
standalone/
  darwin-arm64/
    bin/zaomeng                  # 独立客户端入口（当前为 DEV 启动器）
```

- `[[contributions.standalone]]` 的 `dir` 为 `standalone/${platform}`，`entry` 为相对 `dir` 的可执行入口。
- 平台目录 `darwin-arm64`（后续补 `win32-x64`）。

## 当前状态（DEV 占位）

`standalone/darwin-arm64/bin/zaomeng` 是**开发联调用启动器**，不是可分发产物：

- 通过环境变量 `LAJI_REPO_ROOT` 指向宿主开发仓，用仓内 Electron 拉起 `apps/zaomeng` 已构建的主进程；
- 用于跑通「插件注册 → 解盘登记 → 脱离宿主独立唤起 → 卸载清理」整条链路。

正式分发时，把 `standalone/<platform>/` 整体替换为打包出的平台产物（macOS `.app` / Windows `.exe`），清单 `entry` 指向产物内可执行文件即可，本启动器随之被替换。

## 构建独立客户端

客户端源码目前在宿主开发仓 `apps/zaomeng`，随插件源码独立化迁移后会纳入本仓。本地联调：

```sh
# 在宿主开发仓 apps/zaomeng 下
npm install
npm run build
# 再由宿主 dev 环境注入 LAJI_REPO_ROOT 后启动入口
```

## 忽略项

`node_modules/`、`dist/`、`release/`、平台二进制产物不纳入版本管理，见 [`.gitignore`](./.gitignore)。
