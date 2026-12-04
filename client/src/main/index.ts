// Standalone Zaomeng AI client entry point.
//
// Wires the local creative stack (media import/assets, generation, keyframes,
// concat, queue, per-workspace model config, provider probe) into the typed
// IPC bridge. Session/agent dispatch against the host daemon is attached on
// the renderer side when an engine endpoint is available; handlers here that
// depend on the daemon are left to report not-ready rather than pretending.

import { app, BrowserWindow, ipcMain, nativeTheme, dialog, protocol, safeStorage } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";

import type {
  AppInfo,
  DesktopEvent,
  InvokeMethod,
  InvokeParams,
  InvokeResponse,
} from "../shared/desktop-messages";
import { IPC_CHANNELS } from "../shared/desktop-messages";
import { SECRETS_FILE_NAME, STUDIO_SPACE_DIR_NAME } from "../shared/user-data-layout";
import { createMainWindow, type Logger } from "./window";
import { SecretStore } from "./secrets";

import {
  importStudioMedia,
  listStudioAssets,
  studioUploadFilters,
} from "./studio/studio-media";
import { studioGenerate } from "./studio/studio-generate";
import { drawKeyframes } from "./studio/studio-keyframes";
import { concatShots } from "./studio/studio-concat";
import { StudioQueue } from "./studio/studio-queue";
import { framesFor } from "./studio/studio-generate-mlx";
import {
  readStudioModels,
  writeStudioModels,
  studioSpaceDir,
} from "./studio/studio-models-file";
import { probeModelProvider } from "./studio/model-probe";
import {
  STUDIO_MEDIA_SCHEME_REGISTRATION,
  handleStudioMediaProtocol,
} from "./studio/studio-media-protocol";

const APP_ROOT = path.resolve(__dirname, "..", "..");
const DIST_DIR = path.join(APP_ROOT, "dist");
// Never adopt a dev server URL inside a packaged build: the standalone .app
// can otherwise inherit VITE_DEV_SERVER_URL from a host dev process and load
// the host's dev page instead of its own bundled renderer.
const DEV_SERVER_URL = app.isPackaged ? null : process.env.VITE_DEV_SERVER_URL ?? null;

const log: Logger = {
  info: (msg) => console.info(`[zaomeng] ${msg}`),
  warn: (msg) => console.warn(`[zaomeng] ${msg}`),
  error: (msg) => console.error(`[zaomeng] ${msg}`),
};

let mainWindow: BrowserWindow | null = null;
let userDataDir = "";
let workspace = "";
let secrets: SecretStore | null = null;

let queueCache: { ws: string; queue: StudioQueue } | null = null;
const studioJobs = new Map<string, AbortController>();

function appInfo(): AppInfo {
  return {
    name: "Zaomeng AI",
    version: app.getVersion(),
    platform: process.platform,
  };
}

function pushDesktop(event: DesktopEvent): void {
  mainWindow?.webContents.send(IPC_CHANNELS.desktopEvent, event);
}

/** Environment copy with the stored global key filled in when the env lacks one. */
function studioEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const globalKey = secrets?.apiKey()?.trim() ?? "";
  if (globalKey !== "" && !env.OPENROUTER_API_KEY) env.OPENROUTER_API_KEY = globalKey;
  return env;
}

async function queueFor(ws: string): Promise<StudioQueue> {
  if (queueCache?.ws !== ws) {
    queueCache = { ws, queue: await StudioQueue.open(ws) };
  }
  return queueCache.queue;
}

type InvokeHandler = (params: never) => unknown;

function buildHandlers(): Partial<Record<InvokeMethod, InvokeHandler>> {
  return {
    "app:info": () => appInfo(),

    "studio:pickUpload": async ({ accept }: { accept?: Parameters<typeof importStudioMedia>[2] }) => {
      const win = mainWindow;
      if (win) {
        if (!win.isVisible()) win.show();
        if (!win.isFocused()) win.focus();
      }
      const options = {
        properties: ["openFile" as const, "multiSelections" as const],
        title: "选择参考素材",
        filters: studioUploadFilters(accept),
      };
      const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      if (res.canceled || res.filePaths.length === 0) return { canceled: true, items: [], failed: [] };
      const { items, failed } = await importStudioMedia(workspace, res.filePaths, accept);
      log.info(`studio:pickUpload: ${items.length} imported, ${failed.length} failed`);
      return { canceled: false, items, failed };
    },

    "studio:assets": async () => listStudioAssets(workspace),

    "studio:generate": async (p) => {
      const params = p as InvokeParams<"studio:generate">;
      const wanted = (params.jobId ?? "").trim();
      const jobId = wanted !== "" ? wanted : `studio-${Date.now().toString(36)}`;
      const gate = new AbortController();
      studioJobs.set(jobId, gate);
      const startedAt = Date.now();
      const kind = params.kind === "image" ? "image" : "video";
      const queue = await queueFor(workspace);
      let running = false;
      const beat = setInterval(() => {
        const ahead = Math.max(0, queue.snapshot().queued.length - (running ? 0 : 1));
        const stage = running ? (kind === "image" ? "绘制中" : "渲染中") : `排队中（前面还有 ${ahead} 单）`;
        pushDesktop({ type: "studio:progress", jobId, stage, elapsedMs: Date.now() - startedAt });
      }, 1000);
      try {
        const res = await queue.run(jobId, kind, kind === "image" ? 1 : framesFor(params.duration ?? 5), async () => {
          running = true;
          return studioGenerate(workspace, params, studioEnv(), fetch, undefined, gate.signal);
        });
        if (res === undefined) return { ok: false, canceled: true, error: "已取消", jobId };
        return { ...res, jobId };
      } finally {
        clearInterval(beat);
        studioJobs.delete(jobId);
      }
    },

    "studio:cancel": async ({ jobId }: { jobId: string }) => {
      const gate = studioJobs.get(jobId);
      if (gate === undefined) return { ok: true, canceled: false };
      gate.abort();
      await queueFor(workspace).then((q) => q.cancel(jobId)).catch(() => undefined);
      return { ok: true, canceled: true };
    },

    "studio:active": () => [...studioJobs.keys()],

    "studio:keyframes": async (p) => {
      const params = p as InvokeParams<"studio:keyframes">;
      const jobId = (params.jobId ?? "").trim() || `kf-${Date.now().toString(36)}`;
      const gate = new AbortController();
      studioJobs.set(jobId, gate);
      try {
        return drawKeyframes(
          workspace,
          params.shots,
          {
            ...(params.style === undefined ? {} : { style: params.style }),
            ...(params.model === undefined ? {} : { model: params.model }),
            ...(params.resolution === undefined ? {} : { resolution: params.resolution }),
            ...(params.aspectRatio === undefined ? {} : { aspectRatio: params.aspectRatio }),
            ...(params.refs === undefined ? {} : { refs: params.refs }),
            signal: gate.signal,
          },
          studioEnv(),
        );
      } finally {
        studioJobs.delete(jobId);
      }
    },

    "studio:concat": async (p) => concatShots(workspace, (p as Parameters<typeof concatShots>[1]) ?? {}, studioEnv()),

    "studio:queue": async () => (await queueFor(workspace)).snapshot(),

    "studio:space": ({ specId }: { specId: string }) => studioSpaceDir(userDataDir, specId),

    "studio:models": ({ specId }: { specId: string }) => readStudioModels(userDataDir, specId),

    "studio:models:save": async ({ specId, config }: { specId: string; config: Parameters<typeof writeStudioModels>[2] }) => {
      const before = readStudioModels(userDataDir, specId);
      const saved = writeStudioModels(userDataDir, specId, config);
      for (const gone of before.models) {
        if (!saved.models.some((m) => m.id === gone.id)) secrets?.setModelApiKey(gone.id, "");
      }
      return saved;
    },

    "secrets:setModelApiKey": ({ modelId, apiKey }: { modelId: string; apiKey: string }) => {
      secrets?.setModelApiKey(modelId, apiKey);
      return secrets?.modelKeyPresent(modelId) ?? false;
    },

    "model:probe": async ({ request }: { request: Parameters<typeof probeModelProvider>[0] }) => {
      let apiKey = (request.apiKey ?? "").trim();
      if (apiKey === "" && request.secretModelId?.trim()) {
        apiKey = secrets?.modelApiKey(request.secretModelId.trim())?.trim() ?? "";
      }
      if (apiKey === "") apiKey = secrets?.apiKey()?.trim() ?? "";
      return probeModelProvider({ ...request, apiKey });
    },
  };
}

function registerIpc(): void {
  const handlers = buildHandlers();
  ipcMain.handle(IPC_CHANNELS.invoke, (_event, raw: unknown) => {
    const req = raw as { method?: InvokeMethod; params?: unknown };
    const method = req?.method as InvokeMethod | undefined;
    const handler = method ? handlers[method] : undefined;
    if (!method || !handler) {
      const res: InvokeResponse<never> = { ok: false, error: `unknown method: ${String(method)}` };
      return Promise.resolve(res);
    }
    try {
      const result = handler((req?.params ?? {}) as never);
      return Promise.resolve(result).then(
        (value) => ({ ok: true, result: value }) as InvokeResponse<unknown>,
        (e: unknown) => {
          const res: InvokeResponse<never> = { ok: false, error: e instanceof Error ? e.message : String(e) };
          return res;
        },
      );
    } catch (e) {
      const res: InvokeResponse<never> = { ok: false, error: e instanceof Error ? e.message : String(e) };
      return Promise.resolve(res);
    }
  });
}

function createWindow(): void {
  const theme = nativeTheme.shouldUseDarkColors ? "dark" : "light";
  mainWindow = createMainWindow({
    distDir: DIST_DIR,
    devServerUrl: DEV_SERVER_URL,
    iconPath: null,
    theme,
    log,
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

// Register the media scheme before the window is created (a second
// registerSchemesAsPrivileged() call replaces the list rather than extending).
protocol.registerSchemesAsPrivileged([STUDIO_MEDIA_SCHEME_REGISTRATION]);

app.whenReady().then(() => {
  userDataDir = app.getPath("userData");
  workspace = path.join(userDataDir, STUDIO_SPACE_DIR_NAME, "default");
  fs.mkdirSync(workspace, { recursive: true });
  secrets = new SecretStore(path.join(userDataDir, SECRETS_FILE_NAME), safeStorage, log);
  handleStudioMediaProtocol(() => workspace);

  registerIpc();
  createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
