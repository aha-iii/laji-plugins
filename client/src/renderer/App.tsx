// Standalone Zaomeng AI client shell.
//
// Wires the original host "造梦 AI" studio skin (StudioSidebar + StudioSessionView)
// into this independent client. The local creative loop (media import, direct
// image/video generation, keyframes, concat, queue) runs through the main-process
// local stack. Multi-step agent reasoning is handed back to the dispatcher slot;
// until the host online engine is connected that slot reports a clear not-ready
// failure instead of silently dropping the message.

import { useEffect } from "react";

import { StudioSidebar } from "./studio/StudioSidebar";
import { StudioSessionView } from "./studio/StudioSessionView";
import { initialState } from "@laji/ui/state";
import { setStudioDispatcher, studioDispatch } from "./studio-bridge";

const noop = () => {};

export function App() {
  // The independent shell has not yet attached to the host online engine. The
  // dispatcher (multi-step agent reasoning) is registered as an explicit
  // not-ready failure; direct image/video generation never goes through here.
  useEffect(() => {
    setStudioDispatcher(async () => ({
      ok: false,
      error: "会话引擎尚未连接：当前独立端仅支持本地直接出图 / 出片",
    }));
    return () => setStudioDispatcher(null);
  }, []);

  // Agent-mode send: route through the dispatcher slot. The result is logged
  // here until a session timeline / error surface is wired against the engine.
  const handleSend = (text: string) => {
    void studioDispatch({ text }).then((res) => {
      if (!res.ok) console.warn(`[zaomeng] 会话未投递：${res.error ?? "未知原因"}`);
    });
  };

  return (
    <div className="zm-shell">
      <StudioSidebar
        runs={null}
        activeRunId={null}
        onOpenRun={noop}
        activeModelId={null}
      />
      <StudioSessionView
        chat={initialState}
        selectedSessionRootRunId={null}
        historyOpen={false}
        pickedFile={null}
        picking={false}
        onSend={(text) => handleSend(text)}
        onModeChange={noop}
        onSandboxScopeChange={noop}
        onToolSurfaceChange={noop}
        onModelChange={noop}
        onPickFile={noop}
        onNewSession={noop}
        onOpenSettings={noop}
        onApprove={noop}
        onDecidePlan={noop}
        onOpenDiff={noop}
        onOpenFile={noop}
        onOpenRunReview={noop}
        onOpenRun={noop}
        onOpenSubagentRun={noop}
        onCloseSubagentRun={noop}
        onRestoreCheckpoint={noop}
        onViewCompactionArchive={noop}
        onRestartDaemon={noop}
        onReconnect={noop}
        onCancel={noop}
        onCancelTool={noop}
        onCloseHistory={noop}
        onRefreshHistory={noop}
        onReplay={noop}
        onContinue={noop}
        onToggleCheckpoints={noop}
        onCompactionArchiveClosed={noop}
      />
    </div>
  );
}
