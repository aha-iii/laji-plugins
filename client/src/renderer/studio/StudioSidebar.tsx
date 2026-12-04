/**
 * 创造模式 · 左栏（严格对齐 docs/prototypes/studio-creator-mode.html 的 <aside class="side">）。
 */

import type { ComponentProps } from "react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { invoke } from "../bridge";
import { PROFILE_MODEL_ID_PREFIX } from "@laji/client-core/shared/model";
import { StudioSettingsDialog } from "./StudioSettingsDialog";
import type { Sidebar } from "../components/Sidebar";
import {
  type StudioTopView,
  activeSpec,
  allSpecs,
  clearCanvas,
  closeJob,
  createSpec,
  getSnapshot,
  jobSpecText,
  chatThreadsOf,
  threadOfJob,
  openJob,
  openStudioMenu,
  openSpec,
  removeSpec,
  setTopView,
  subscribe,
  topViewOf,
} from "./store";
import {
  bindWorkspace,
  boundWorkspaceOf,
  sameWorkspace,
  subscribeBinding,
} from "./binding";

type SidebarProps = ComponentProps<typeof Sidebar>;
type Run = NonNullable<SidebarProps["runs"]>[number];

const STUDIO_SHORTCUTS: readonly {
  key: string;
  label: string;
  specId: string;
  /** 点进去直接落到这个模板视图；不填就只切工作台。 */
  tplKey?: string;
  badge?: { text: string; kind?: "hot" | "new" };
  icon: "clapper";
}[] = [
  { key: "drama", label: "短剧工作室", specId: "video-studio", tplKey: "story", icon: "clapper" },
];

export function StudioSidebar(props: SidebarProps) {
  const ui = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const spec = activeSpec(ui);
  const specs = allSpecs(ui);
  const topView = topViewOf(ui);

  const [activeStudioKey, setActiveStudioKey] = useState<string>("drama");
  const [creating, setCreating] = useState(false);
  const [chatOpen, setChatOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** 侧栏收起态：默认展开，点品牌行右侧的面板图标收起、再点一次展开。 */
  const [sideCollapsed, setSideCollapsed] = useState(
    () => window.localStorage.getItem("studio.side-collapsed.v2") === "1",
  );
  const toggleSide = () => {
    setSideCollapsed((v) => {
      window.localStorage.setItem("studio.side-collapsed.v2", v ? "0" : "1");
      return !v;
    });
  };
  const [name, setName] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  /** 待删除的工作台：点 × 先弹确认框，不直接删。 */
  const [pendingDel, setPendingDel] = useState<{ id: string; name: string } | null>(null);

  const customSpecs = specs.filter((s) => !s.builtin);
  // 这个皮肤的会话只看自己那个默认文件夹：换皮肤就换一批，同一条会话不会在两个工作台里重复。
  const storedBound = useSyncExternalStore(
    subscribeBinding,
    () => boundWorkspaceOf(spec.id),
    () => boundWorkspaceOf(spec.id),
  );
  /** 主进程给的默认文件夹（自动建）；拿到就以它为准，旧的手工绑定会被改写。 */
  const [autoBound, setAutoBound] = useState<string | null>(null);
  const bound = autoBound ?? storedBound;
  const allRuns = props.runs ?? [];
  const runs = bound ? allRuns.filter((r: Run) => sameWorkspace(r.workspaceRoot, bound)) : [];
  /**
   * 本工作台的直连生成记录：这是插件自己的数据，跟主 Agent 的会话（runs）分开。
   * 不按页过滤 —— 点进一条对话就该能看到那次生成，不管它是在哪一页发的。
   */
  // 「对话」只列对话里发起的生成：短剧创作页 / 分镜页 / 画布的记录不进这个列表，
  // 它们在自己的页面里（分镜 take、画布节点、产物格）看，两条线不混。
  // 注意这里用的是 `!== false`：inChat 是后加的字段，之前那些天生成的记录没有这个标记，
  // 按 `=== true` 过滤会让历史记录集体消失，只能把「没标记」当成属于对话。
  // 一条会话一行，不是一版一行：同一句话再跑一次只是多一个版本，
  // 不会再在侧栏里长出一条同名对话。
  const threads = chatThreadsOf(spec.id, ui).slice(0, 8);
  /** 当前打开的那一版属于哪条会话：高亮跟着会话走，不跟着某一版走。 */
  const openedThread = threadOfJob(ui.openJobId ?? "", ui);
  const openJobId = ui.openJobId ?? "";

  const submitCreate = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setCreating(false);
      return;
    }
    const id = createSpec(trimmed);
    setName("");
    setCreating(false);
    setActiveStudioKey(id);
    openSpec(id);
  };

  const navTo = (view: StudioTopView) => setTopView(view);

  /**
   * 侧栏「画布」= 开新的一张空白画布。之前只是切到 canvas 页，编辑区还原上次打开的
   * 那份（localStorage 里存着），一点进来就掉进某个旧画布的详情里。
   * 旧画布不会丢：节点一落盘就在「资产和主体 → 我的画布」里，从那儿点开同一份。
   */
  const newCanvas = () => {
    clearCanvas();
    navTo("canvas");
  };

  // 删除确认弹框支持 Esc 取消（新建弹框由 input 自己处理）。
  useEffect(() => {
    if (!pendingDel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPendingDel(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pendingDel]);

  // 这里的「新建对话」不碰主 Agent：生成时自己落一条记录，数据只在本插件里。
  const startChat = () => {
    closeJob();
    setChatOpen(true);
    navTo("create");
  };

  // 创造模式不给人选工作区：进来就用它自己那个默认文件夹，会话落在那儿。
  useEffect(() => {
    let cancelled = false;
    void invoke("studio:space", { specId: spec.id })
      .then((root) => {
        if (cancelled) return;
        setAutoBound(root);
        bindWorkspace(spec.id, root);
      })
      .catch(() => {
        /* 建不出目录就先空着，下次进来再试 */
      });
    return () => {
      cancelled = true;
    };
  }, [spec.id]);

  // 上次选中的模型跟着皮肤走：进来就把它设成当前会话模型（否则新建会话会用主 agent 的）。
  const onStudioModelRef = useRef(props.onStudioModel);
  onStudioModelRef.current = props.onStudioModel;
  // 进入皮肤那一刻主 agent 的模型：离开时还给主 agent，不把造梦AI的模型带过去。
  const enterModelRef = useRef(props.activeModelId ?? "");
  useEffect(
    () => () => {
      const back = enterModelRef.current;
      if (back !== "") onStudioModelRef.current?.(back);
    },
    [],
  );
  useEffect(() => {
    let cancelled = false;
    void invoke("studio:models", { specId: spec.id })
      .then((cfg) => {
        if (!cancelled && cfg.selected !== "") onStudioModelRef.current?.(`${PROFILE_MODEL_ID_PREFIX}${cfg.selected}`);
      })
      .catch(() => {
        /* 配置读不出来就用主 agent 的默认模型 */
      });
    return () => {
      cancelled = true;
    };
  }, [spec.id]);

  return (
    <aside className={`st-side${sideCollapsed ? " is-collapsed" : ""}`} aria-label="创造模式导航">
      <div className="st-side-head">
        <span className="st-brand-logo">L</span>
        <span className="st-brand-words">
          <span className="st-brand-title">{spec.name}</span>
          <span className="st-brand-sub">创作控制台</span>
        </span>
        <button
          type="button"
          className="st-side-collapse"
          title={sideCollapsed ? "展开侧栏" : "收起侧栏"}
          aria-label={sideCollapsed ? "展开侧栏" : "收起侧栏"}
          aria-expanded={!sideCollapsed}
          onClick={toggleSide}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="3" width="12" height="10" rx="2.5" />
            <path d="M6.3 3v10" />
            {sideCollapsed ? <path d="M9.2 6.4 10.6 8l-1.4 1.6" /> : <path d="M10.6 6.4 9.2 8l1.4 1.6" />}
          </svg>
        </button>
      </div>

      <nav className="st-nav" aria-label="一级入口">
        <button
          type="button"
          className={`st-nav-item ${topView === "create" || topView === "tpl" ? "is-on" : ""}`}
          onClick={() => navTo("create")}
          aria-label="创作"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M8 2l1.6 4.4L14 8l-4.4 1.6L8 14l-1.6-4.4L2 8l4.4-1.6Z" strokeLinejoin="round" />
          </svg>
          <span>创作</span>
          <span className="st-nav-tip">创作</span>
        </button>

        <button
          type="button"
          className={`st-nav-item ${topView === "explore" ? "is-on" : ""}`}
          onClick={() => navTo("explore")}
          aria-label="探索"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="8" cy="8" r="5.5" />
            <path d="M10.5 5.5L9 9l-3.5 1.5L7 7z" strokeLinejoin="round" />
          </svg>
          <span>探索</span>
          <span className="st-nav-tip">探索</span>
        </button>

        <button
          type="button"
          className={`st-nav-item ${topView === "canvas" ? "is-on" : ""}`}
          onClick={newCanvas}
          aria-label="画布"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
            <path d="M2.5 6.5h11M6.5 6.5v7" />
          </svg>
          <span>画布</span>
          <span className="st-nav-tip">画布</span>
        </button>

        <button
          type="button"
          className={`st-nav-item ${topView === "tools" ? "is-on" : ""}`}
          onClick={() => navTo("tools")}
          aria-label="AI 工具"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="8" cy="8" r="2.2" />
            <path d="M8 2v2M8 12v2M2 8h2M12 8h2M3.8 3.8l1.4 1.4M10.8 10.8l1.4 1.4M12.2 3.8l-1.4 1.4M5.2 10.8l-1.4 1.4" strokeLinecap="round" />
          </svg>
          <span>AI 工具</span>
          <span className="st-nav-tip">AI 工具</span>
        </button>

        <button
          type="button"
          className={`st-nav-item ${topView === "assets" ? "is-on" : ""}`}
          onClick={() => navTo("assets")}
          aria-label="资产和主体"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="2.5" y="3" width="11" height="4" rx="1" />
            <rect x="2.5" y="9" width="11" height="4" rx="1" />
          </svg>
          <span>资产和主体</span>
          <span className="st-nav-tip">资产和主体</span>
        </button>
      </nav>

      <div className="st-side-sep" />

      <div className="st-side-label">
        <span>工作室</span>
        <button
          type="button"
          className="st-side-plus"
          title="新建工作台"
          onClick={() => {
            setCreating(true);
            window.setTimeout(() => nameRef.current?.focus(), 0);
          }}
        >
          +
        </button>
      </div>

      {STUDIO_SHORTCUTS.map((item) => {
        const isOn = activeStudioKey === item.key && spec.id === item.specId;
        return (
          <button
            key={item.key}
            type="button"
            className={`st-studio-item ${isOn ? "is-on" : ""}`}
            onClick={() => {
              setActiveStudioKey(item.key);
              /* 短剧工作室是一个菜单：点它回到短剧列表，入口 = 工作室，不是上次那部。 */
              openStudioMenu(item.specId, item.tplKey);
            }}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="2" y="3.5" width="12" height="9.5" rx="1.5" />
              <path d="M2 6.5h12M5.5 3.5l1.5 3M9.5 3.5l1.5 3" />
            </svg>
            <span>{item.label}</span>
            {item.badge && (
              <span className={`st-nav-badge ${item.badge.kind === "new" ? "st-nav-badge--new" : ""}`}>
                {item.badge.text}
              </span>
            )}
          </button>
        );
      })}

      {customSpecs.map((item) => {
        const isOn = spec.id === item.id;
        return (
          <div key={item.id} className="st-studio-custom-row">
            <button
              type="button"
              className={`st-studio-item ${isOn ? "is-on" : ""}`}
              onClick={() => {
                setActiveStudioKey(item.id);
                openSpec(item.id);
              }}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <rect x="2.5" y="2.5" width="11" height="11" rx="2.5" />
                <path d="M5.5 8h5M8 5.5v5" strokeLinecap="round" />
              </svg>
              <span>{item.name}</span>
            </button>
            <button
              type="button"
              className="st-studio-del"
              title="删除工作台"
              onClick={() => setPendingDel({ id: item.id, name: item.name })}
            >
              ×
            </button>
          </div>
        );
      })}

      <div className="st-side-sep" />

      {/* 会话区：区块头「对话 ⌄」+ 右上角「+」，下面是图标 + 标题的会话行。 */}
      <div className="st-chat-head">
        <button
          type="button"
          className={`st-chat-toggle ${topView === "chat" ? "is-on" : ""}`}
          aria-expanded={chatOpen}
          onClick={() => setChatOpen((v) => !v)}
        >
          <span>对话</span>
          <svg
            className={`st-chat-caret ${chatOpen ? "" : "is-closed"}`}
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          >
            <path d="M3 4.5l3 3 3-3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <button
          type="button"
          className="st-chat-add"
          title="新建对话"
          aria-label="新建对话"
          onClick={startChat}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7">
            <path d="M8 3.5v9M3.5 8h9" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      {chatOpen && threads.length > 0 && (
        <div className="st-recent-list">
          <div className="st-recent-label">本工作台对话</div>
          {threads.map((thread) => {
            // 点开的是「有片的那一版」：最新一版失败/中断不该把成品挡在后面。
            const job = thread.pick;
            const versions = thread.jobs.length;
            return (
              <button
                key={thread.id}
                type="button"
                className={`st-recent-item ${thread.id === openedThread && topView === "chat" ? "is-on" : ""}`}
                title={`${job.prompt}\n${jobSpecText(job)}${versions > 1 ? `\n共 ${versions} 版` : ""}`}
                onClick={() => openJob(job.id)}
              >
                <svg className="st-recent-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                  <path d="M6 4.4l5.2 3.6L6 11.6V4.4Z" strokeLinejoin="round" />
                </svg>
                <span className="st-recent-title">{job.prompt || "未命名生成"}</span>
                {versions > 1 && <span className="st-recent-vers">×{versions}</span>}
                <span className={`st-recent-dot is-${job.status}`} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      )}

      {chatOpen && runs.length > 0 && (
        <div className="st-recent-list">
          <div className="st-recent-label">Agent 会话</div>
          {runs.slice(0, 8).map((run: Run) => (
            <button
              key={run.runId}
              type="button"
              className={`st-recent-item ${run.runId === props.activeRunId && topView === "chat" && openJobId === "" ? "is-on" : ""}`}
              onClick={() => {
                closeJob();
                void props.onOpenRun(run);
                navTo("chat");
              }}
              title={run.title ?? run.runId}
            >
              <svg
                className="st-recent-icon"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
              >
                <path
                  d="M3 3.8h10a1 1 0 0 1 1 1v5.4a1 1 0 0 1-1 1H7l-2.8 2.3V11.2H3a1 1 0 0 1-1-1V4.8a1 1 0 0 1 1-1Z"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="st-recent-title">{run.title ?? "未命名会话"}</span>
            </button>
          ))}
        </div>
      )}

      {chatOpen && runs.length === 0 && threads.length === 0 && (
        <p className="st-recent-empty">
          {bound ? "还没有对话 · 写一句点生成，这里就多一条" : "正在准备工作区…"}
        </p>
      )}

      <div className="st-side-foot">
        <button type="button" className="st-foot-gear" title="设置" aria-label="设置" onClick={() => setSettingsOpen(true)}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
            <circle cx="8" cy="8" r="1.9" />
            <path d="M8 1.6l1.1 1 1.6-.3.6 1.4 1.4.6-.3 1.6 1 1.1-1 1.1.3 1.6-1.4.6-.6 1.4-1.6-.3-1.1 1-1.1-1-1.6.3-.6-1.4-1.4-.6.3-1.6-1-1.1 1-1.1-.3-1.6 1.4-.6.6-1.4 1.6.3z" />
          </svg>
        </button>
      </div>
      {/* 弹框走 portal 到 body：.st-side 有 backdrop-filter + overflow:hidden，
          在内部渲染的 fixed 层会被困在侧栏区域。 */}
      {createPortal(
      <>
        {creating && (
          <div
            className="st-dlg-back"
            onClick={() => {
              setCreating(false);
              setName("");
            }}
          >
            <div
              className="st-dlg st-dlg--form"
              role="dialog"
              aria-modal="true"
              onClick={(e) => e.stopPropagation()}
            >
              <header className="st-dlg-head">
                <span className="st-dlg-ic">
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M8 3.2v9.6M3.2 8h9.6" strokeLinecap="round" />
                  </svg>
                </span>
                <div className="st-dlg-titles">
                  <h3>新建项目</h3>
                  <p>给项目起个名字，之后的生成都归到它下面。</p>
                </div>
                <button
                  type="button"
                  className="st-dlg-x"
                  aria-label="关闭"
                  onClick={() => {
                    setCreating(false);
                    setName("");
                  }}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M4.4 4.4l7.2 7.2M11.6 4.4l-7.2 7.2" strokeLinecap="round" />
                  </svg>
                </button>
              </header>
              <label className="st-dlg-field">
                <span>项目名称</span>
                <input
                  ref={nameRef}
                  value={name}
                  placeholder="例如：冬日短剧集"
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") submitCreate();
                    if (e.key === "Escape") {
                      setCreating(false);
                      setName("");
                    }
                  }}
                />
              </label>
              <footer className="st-dlg-foot">
                <button
                  type="button"
                  className="st-dlg-btn"
                  onClick={() => {
                    setCreating(false);
                    setName("");
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="st-dlg-btn st-dlg-btn--primary"
                  disabled={name.trim() === ""}
                  onClick={submitCreate}
                >
                  创建
                </button>
              </footer>
            </div>
          </div>
        )}

        {pendingDel && (
          <div className="st-dlg-back" onClick={() => setPendingDel(null)}>
            <div
              className="st-dlg st-dlg--confirm"
              role="dialog"
              aria-modal="true"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="st-dlg-ic st-dlg-ic--danger">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                  <path d="M8 2.9l5.6 9.8H2.4L8 2.9z" strokeLinejoin="round" />
                  <path d="M8 6.4v3.1" strokeLinecap="round" />
                  <circle cx="8" cy="11.2" r="0.5" fill="currentColor" stroke="none" />
                </svg>
              </span>
              <h3>删除「{pendingDel.name}」？</h3>
              <p>项目下的对话和生成记录会一起删掉，删除后无法恢复。</p>
              <footer className="st-dlg-foot">
                <button type="button" className="st-dlg-btn" onClick={() => setPendingDel(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="st-dlg-btn st-dlg-btn--danger"
                  onClick={() => {
                    removeSpec(pendingDel.id);
                    setPendingDel(null);
                  }}
                >
                  删除
                </button>
              </footer>
            </div>
          </div>
        )}

        {settingsOpen && (
          <StudioSettingsDialog
            specId={spec.id}
            specName={spec.name}
            onClose={() => setSettingsOpen(false)}
            onSelected={(modelId) => props.onStudioModel?.(`${PROFILE_MODEL_ID_PREFIX}${modelId}`)}
          />
        )}
      </>,
      document.body,
    )}
    </aside>
  );
}
