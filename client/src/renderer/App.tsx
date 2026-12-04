// Standalone Zaomeng AI client shell.
//
// Phase 1 wires the original host "造梦 AI" studio skin (StudioSidebar +
// StudioSessionView) into this independent client. Session/run facts come from
// the host daemon in production; here they are stubbed to empty so the creation
// home page renders standalone. Callbacks are no-ops until the daemon bridge
// is attached.

import { StudioSidebar } from "./studio/StudioSidebar";
import { StudioSessionView } from "./studio/StudioSessionView";
import { initialState } from "@laji/ui/state";

const noop = () => {};

export function App() {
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
        onSend={noop}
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
