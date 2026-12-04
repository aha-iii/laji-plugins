/**
 * 短剧工作台 v8（原型 01-原型源码/index.html 的 React 落地）。
 *
 * 和上一代的区别：六步流程（设定 / 剧本 / 资产 / 分镜 / 生成 / 后期）是**同一页**，
 * 顶部 spec-chip 常驻、每步共用底部导演 Agent 条，不再每步换一套三栏。
 *
 * DOM 与 class 严格照原型：类名统一带 v8- 前缀（见 studio-v8.css），
 * 两代实现可以同页共存，逐屏截图比对时不会互踩。
 */

import { Fragment, useEffect, useState } from "react";
import type { DramaShot, DramaShotState } from "../StudioSubViews";
import { shotRunPct } from "../StudioSubViews";
import { modelLabel } from "../studio-models";
import { V8CanvasModal, V8GenreModal, V8StyleModal } from "./StudioV8Modals";
import type { V8SpecModalKey } from "./StudioV8Modals";
import { AssetsPane, GenPane, PostPane, ScriptPane, SetupPane, EMPTY_ASSET_BOARD, type AssetBoard } from "./StudioV8Panes";
import type { ShotSeed } from "./scriptOps";
import { shotSec } from "../format";
import { studioMediaUrl } from "../../../shared/studio-media-path";
import { pickStudioUpload } from "../../studio-bridge";

export type V8Step = "setup" | "script" | "assets" | "shots" | "gen" | "post";

const V8_STEPS: readonly { key: V8Step; label: string; desc: string }[] = [
  { key: "setup", label: "设定", desc: "题材 · 风格 · 画布" },
  { key: "script", label: "剧本", desc: "分场 · 台词 · 节奏" },
  { key: "assets", label: "资产", desc: "角色 · 场景 · 道具" },
  { key: "shots", label: "分镜", desc: "机位 · 时长 · 提示" },
  { key: "gen", label: "生成", desc: "批量 · 队列 · 进度" },
  { key: "post", label: "后期", desc: "剪辑 · 字幕 · 配乐" },
];

const STATE_TEXT: Record<DramaShotState, string> = {
  done: "已完成",
  ready: "待选",
  run: "生成中",
  wait: "待生成",
  fail: "失败",
};

const STATE_CLS: Record<DramaShotState, string> = {
  done: "v8-st-done",
  ready: "v8-st-wait",
  run: "v8-st-run",
  wait: "v8-st-wait",
  fail: "v8-st-fail",
};

/**
 * 主区一格只有一百多像素寛，而引擎那句拒绝有两百多字（「... needs ~35.8 GB (17.4 GB DiT +
 * 18.4 GB for 47610 sequence rows) but 25.5 GB is available」）。不压缩就会把整张卡撑满，
 * 压得太狠又回到「只有失败两个字」。所以按最常见的两种原因给一句说得完的话。
 */
function shortFailure(error: string | undefined): string {
  if (!error) return "没出片 · 原因未记录";
  if (/api[_ ]?key|unauthorized|401|invalid token|quota|insufficient/i.test(error))
    return "模型还没接通 · 去设置里填一次密钥";
  if (/GB is available|free GPU memory|显存/i.test(error)) return "渲染资源不足 · 降分辨率或帧数重试";
  if (/timed?\s?out|timeout/i.test(error)) return "超时 · 这一镜太长了";
  return error.length > 28 ? `${error.slice(0, 28)}…` : error;
}

/** 已等多久：绿幕上只给一眼能读的长度，超过一分钟就转成 mm:ss */
function formatWait(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

function stepDesc(
  key: V8Step,
  info: { shots: readonly DramaShot[]; chars: number; done: number },
): string {
  switch (key) {
    case "setup":
      return "题材 · 风格 · 画布";
    case "script":
      return info.chars === 0 ? "还没写正文" : `已定稿 · ${info.chars.toLocaleString()} 字`;
    case "assets":
      return "角色 · 场景 · 道具";
    case "shots":
      return info.shots.length === 0 ? "还没拆镜" : `${info.shots.length} 镜 · 第 1 场`;
    case "gen":
      return info.shots.length === 0
        ? "还没有可出的片"
        : `${info.done} / ${info.shots.length} 已出片`;
    default:
      return "剪辑 · 字幕 · 配乐";
  }
}

export type V8ShotPatch = {
  brief?: string;
  line?: string;
  size?: string;
  dur?: number;
  /** 首/尾帧（工作区相对路径）：出片时当参考，界面上当缩略图 */
  firstRel?: string;
  lastRel?: string;
};

export type V8WorkbenchProps = {
  projectName: string;
  episodeTitle: string;
  /** 这一部下面有哪几集：点顶栏中间那块切集，切过去看到的都是那一集自己的正文/分镜/成片。 */
  episodes: readonly { id: string; name: string; shots: number; done: number }[];
  episodePageId: string;
  canRemoveEpisode: boolean;
  onPickEpisode: (pageId: string) => void;
  onAddEpisode: () => void;
  onRemoveEpisode: (pageId: string) => void;
  ratio: string;
  resolution: string;
  fps: number;
  durationSec: number;
  model: string;
  genre: string;
  styleName: string;
  /** 题材/风格的更改落库：只改这里的 state，切集、重开就丢了 */
  onSpecChange?: (patch: { genre?: string; style?: string }) => void;
  shots: readonly DramaShot[];
  scriptText: string;
  onScriptChange: (text: string) => void;
  onShotUpdate: (id: string, patch: V8ShotPatch) => void;
  onShotAdd: (seed?: V8ShotPatch) => void;
  onShotRemove: (id: string) => void;
  onShotMove: (id: string, delta: number) => void;
  /** 把剧本拆成镜头，返回拆出几镜（0 = 正文里没什么可拆的） */
  onSplitShots: (text: string, picked?: readonly ShotSeed[]) => number;
  onBatchGenerate: (
    items: readonly { id: string; prompt: string }[],
    opts?: { keyframes?: boolean },
  ) => void;
  onBatchStop: () => void;
  onExportScript: (text: string) => void;
  /** 切生成模型：空着就只提示，不改全局设置 */
  onModelChange?: (model: string) => void;
  /** 改画布分辨率（480p / 720p / 1080p）：显存不够时这是最有效的一档 */
  onResolutionChange?: (resolution: string) => void;
  onGenerate: (prompt: string, shotId?: string) => void;
  onCanvasChange?: (patch: { ratio?: string; resolution?: string; fps?: number }) => void;
  onBack: () => void;
};

export function StudioV8Workbench(props: V8WorkbenchProps) {
  const [step, setStep] = useState<V8Step>("setup");
  const [epsPop, setEpsPop] = useState(false);
  const [activeShotId, setActiveShotId] = useState<string | null>(null);
  const [agentOpen, setAgentOpen] = useState(false);
  const [draftShotLine, setDraftShotLine] = useState("");
  const [modal, setModal] = useState<V8SpecModalKey | null>(null);
  const [lockOn, setLockOn] = useState(true);
  const [genre, setGenre] = useState<string>(props.genre);
  const [styleName, setStyleName] = useState<string>(props.styleName);
  // 题材/风格存在剧上：外面（切集、重开、别处改）变了就跟上。
  useEffect(() => {
    setGenre(props.genre);
    setStyleName(props.styleName);
  }, [props.genre, props.styleName]);
  const [ratio, setRatio] = useState<string>(props.ratio);
  const [resolution, setResolution] = useState<string>(props.resolution);
  const [fps, setFps] = useState<number>(props.fps);
  const [boardView, setBoardView] = useState<"board" | "list">("board");
  const [toast, setToast] = useState<string | null>(null);

  /**
   * 资产卡（角色 / 场景 / 道具 / 服装）。
   *
   * 放在这一层而不是面板里：步骤切来切去、镜头点上点下，面板都会重新挂载，
   * 卡片只要留在面板 state 就会“加完就没了”。存本地是为了重开应用还记得。
   */
  const assetKey = `laji:v8:assets:${props.projectName}`;
  const [assets, setAssets] = useState<AssetBoard>(() => {
    try {
      const raw = localStorage.getItem(assetKey);
      if (raw === null) return EMPTY_ASSET_BOARD;
      const parsed = JSON.parse(raw) as Partial<AssetBoard>;
      const pick = (v: unknown) =>
        Array.isArray(v)
          ? (v as AssetBoard["role"]).map((c) => ({ id: String(c.id), name: String(c.name ?? ""), rel: String(c.rel ?? ""), desc: String(c.desc ?? "") }))
          : [];
      return { role: pick(parsed.role), scene: pick(parsed.scene), prop: pick(parsed.prop), look: pick(parsed.look) };
    } catch {
      return EMPTY_ASSET_BOARD;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(assetKey, JSON.stringify(assets));
    } catch {
      // 存不下就只留内存，不因此把界面搞挂。
    }
  }, [assetKey, assets]);
  const [agentDraft, setAgentDraft] = useState("");
  const [thread, setThread] = useState<readonly { who: "me" | "ag"; text: string }[]>([]);

  /** 一件事做成了就说一声：按钮有没有反应，全靠这行字。 */
  const say = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2600);
  };

  const activeShot = props.shots.find((s) => s.id === activeShotId) ?? props.shots[0];

  const doneCount = props.shots.filter((s) => s.state === "done").length;
  const epName = props.episodes.find((e) => e.id === props.episodePageId)?.name ?? "第 1 集";
  const runCount = props.shots.filter((s) => s.state === "run").length;
  /**
   * 生成中的百分比要跟着时间走：这里只挂一个 700ms 的脉冲，
   * 没镜在跑就不打开定时器（否则整个工作台每秒白白重渲染）。
   */
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (runCount === 0) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 700);
    return () => window.clearInterval(id);
  }, [runCount]);
  const totalDur = props.shots.reduce((sum, s) => sum + shotSec(s.dur), 0);
  const scriptChars = props.scriptText.replace(/\s/g, "").length;

  useEffect(() => {
    if (activeShotId === null && props.shots.length > 0) setActiveShotId(props.shots[0]!.id);
  }, [activeShotId, props.shots]);

  /**
   * 导演条不只是个输入框：发出去的话要真落到某一镜上，
   * 改了提示就重出一版；没镜可改就直说，不假装在思考。
   */
  const sendAgent = (raw: string) => {
    const text = raw.trim();
    if (text === "") {
      say("先说一句要改什么");
      return;
    }
    setAgentDraft("");
    setThread((t) => [...t, { who: "me" as const, text }]);
    const hit = /镜\s*0?(\d+)/.exec(text);
    const target =
      (hit === null ? undefined : props.shots.find((s) => s.no === Number(hit[1]))) ??
      props.shots.find((s) => s.id === activeShotId) ??
      props.shots[0];
    if (target === undefined) {
      setThread((t) => [
        ...t,
        { who: "ag" as const, text: "还没有镜头可改。先到剧本屏点「拆成分镜」，我再逐镜动手。" },
      ]);
      return;
    }
    const no = String(target.no).padStart(2, "0");
    // 「把镜 04 换成近景」这类是换参数，不是改画面描述。
    const size = ["特写", "近景", "中景", "全景"].find((v) => text.includes(v));
    if (size !== undefined && /换成|改成|用/.test(text)) {
      props.onShotUpdate(target.id, { size });
      props.onGenerate(target.brief, target.id);
      setThread((t) => [
        ...t,
        { who: "ag" as const, text: `镜 ${no} 的景别改成${size}，正在按新构图重出。` },
      ]);
      say(`镜 ${no} 景别改为${size}`);
      return;
    }
    const tighter = /紧|短一点|精简/.test(text);
    const brief = tighter
      ? tightenBrief(target.brief)
      : `${target.brief.replace(/[，。]\s*$/, "")}，${text}`;
    if (brief !== target.brief) props.onShotUpdate(target.id, { brief });
    props.onGenerate(brief, target.id);
    setThread((t) => [
      ...t,
      {
        who: "ag" as const,
        text: tighter ? `镜 ${no} 的提示已收紧，正在重出。` : `镜 ${no} 已按「${text}」改提示，重出一版。`,
      },
    ]);
    say(`镜 ${no} 已按你说的重出`);
  };

  return (
    <div className="v8 v8-studio" data-pane={step}>
      <header className="v8-st-head">
        <button type="button" className="v8-back" aria-label="返回" onClick={props.onBack}>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14.4 5.6 8 12l6.4 6.4" />
          </svg>
        </button>
        <div className="v8-st-psel">
          <button type="button" className={`v8-st-project${epsPop ? " is-on" : ""}`} onClick={() => setEpsPop((v) => !v)}>
            <span className="v8-st-poster" />
            <span className="v8-st-ptxt">
              <b>{props.projectName}</b>
              <i>
                {props.episodeTitle} · {doneCount} / {props.shots.length} 已出片
              </i>
            </span>
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6.6 9.4 12 14.6l5.4-5.2" />
            </svg>
          </button>
          {epsPop ? (
            <>
              <div className="v8-st-eps-mask" onClick={() => setEpsPop(false)} />
              <div className="v8-st-eps">
                <div className="v8-st-eps-head">
                  {props.projectName} · 共 {props.episodes.length} 集
                </div>
                {props.episodes.map((ep) => (
                  <div key={ep.id} className={`v8-st-eprow${ep.id === props.episodePageId ? " is-on" : ""}`}>
                    <button
                      type="button"
                      className="v8-st-ep"
                      onClick={() => {
                        props.onPickEpisode(ep.id);
                        setEpsPop(false);
                        setStep("setup");
                      }}
                    >
                      <b>{ep.name}</b>
                      <i>{ep.shots === 0 ? "还没分镜" : `${ep.shots} 镜 · ${ep.done} 已出片`}</i>
                    </button>
                    {props.canRemoveEpisode ? (
                      <button
                        type="button"
                        className="v8-st-epx"
                        title={`删掉${ep.name}`}
                        onClick={() => props.onRemoveEpisode(ep.id)}
                      >
                        ×
                      </button>
                    ) : null}
                  </div>
                ))}
                <button
                  type="button"
                  className="v8-st-epadd"
                  onClick={() => {
                    props.onAddEpisode();
                    setEpsPop(false);
                    setStep("setup");
                  }}
                >
                  ＋ 再排一集
                </button>
              </div>
            </>
          ) : null}
        </div>
        <div className="v8-st-specs">
          <button type="button" className="v8-spec-chip" onClick={() => setModal("genre")}>
            <em>题材</em>
            <b>{genre}</b>
          </button>
          <button type="button" className="v8-spec-chip" onClick={() => setModal("style")}>
            <em>风格</em>
            <b>{styleName}</b>
          </button>
          <button type="button" className="v8-spec-chip" onClick={() => setModal("canvas")}>
            <em>画布</em>
            <b>
              {ratio} · {resolution}
            </b>
          </button>
          <span>{props.durationSec}s</span>
          <span>{modelLabel(props.model)}</span>
        </div>
        <div className="v8-st-actions">
          <button type="button" className="v8-ghost-btn" onClick={() => setStep("shots")}>
            3D 导演台
          </button>
          <button type="button" className="v8-ghost-btn" onClick={() => setStep("post")}>
            预览成片
          </button>
          <button type="button" className="v8-primary-btn" onClick={() => setStep("gen")}>
            批量生成
          </button>
        </div>
      </header>

      <div className="v8-st-steps">
        {V8_STEPS.map((s, i) => {
          const done = i < V8_STEPS.findIndex((x) => x.key === step);
          return (
            <Fragment key={s.key}>
              <button
                type="button"
                className={`v8-st-step${step === s.key ? " is-on" : ""}${done ? " is-done" : ""}`}
                data-step={s.key}
                onClick={() => setStep(s.key)}
              >
                <em>{String(i + 1).padStart(2, "0")}</em>
                <b>{s.label}</b>
                <i>{stepDesc(s.key, { shots: props.shots, chars: scriptChars, done: doneCount })}</i>
              </button>
              {i < V8_STEPS.length - 1 ? (
                <span className={`v8-st-line${done ? " is-done" : ""}`} />
              ) : null}
            </Fragment>
          );
        })}
      </div>

      <div className="v8-st-stage">
        {step === "shots" ? (
          <div className="v8-st-body v8-st-pane is-on" data-pane="shots">
            <aside className="v8-st-scenes">
              <div className="v8-st-side-head">
                <span>场次</span>
                <button
                  type="button"
                  className="v8-ghost-add"
                  title="加一镜"
                  onClick={() => {
                    props.onShotAdd({ brief: "补一个空镜：先定景别和时长", dur: 3 });
                    say("已在本场末尾加一镜");
                  }}
                >
                  +
                </button>
              </div>
              <button type="button" className="v8-scene is-on">
                <b>第 1 场</b>
                <span>{props.episodeTitle}</span>
                <i>
                  {props.shots.length} 镜 · {totalDur}s
                </i>
              </button>

              <div className="v8-st-side-head" style={{ marginTop: 14 }}>
                <span>本集角色</span>
                <button
                  type="button"
                  className="v8-ghost-add"
                  title="去资产屏加角色卡"
                  onClick={() => setStep("assets")}
                >
                  +
                </button>
              </div>
              <div className="v8-st-cast">
                {castNames(props.shots).map((name) => (
                  <div className="v8-cast-card" key={name}>
                    <span>{name}</span>
                  </div>
                ))}
                <div
                  className="v8-cast-card is-empty"
                  role="button"
                  tabIndex={0}
                  onClick={() => setStep("assets")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") setStep("assets");
                  }}
                >
                  <span>+ 角色</span>
                </div>
              </div>

              <div className="v8-st-side-head" style={{ marginTop: 14 }}>
                <span>画风</span>
              </div>
              <button type="button" className="v8-style-pill">
                <i />
                {props.styleName}
              </button>
            </aside>

            <main className="v8-st-board">
              <div className="v8-board-head">
                <div>
                  <h2>{props.episodeTitle}</h2>
                  <p>
                    共 {props.shots.length} 镜 · 总时长 {totalDur} 秒 · 已出成片 {doneCount} 镜
                  </p>
                </div>
                <div className="v8-board-tools">
                  <button
                    type="button"
                    className={`v8-seg-mini${boardView === "board" ? " is-on" : ""}`}
                    onClick={() => setBoardView("board")}
                  >
                    故事板
                  </button>
                  <button
                    type="button"
                    className={`v8-seg-mini${boardView === "list" ? " is-on" : ""}`}
                    onClick={() => setBoardView("list")}
                  >
                    列表
                  </button>
                </div>
              </div>

              {boardView === "list" ? (
                <div className="v8-shot-list">
                  {props.shots.map((s) => {
                    const pct = shotRunPct(s, nowMs);
                    return (
                    <button
                      type="button"
                      key={s.id}
                      className={`v8-shot-row${activeShot?.id === s.id ? " is-active" : ""}`}
                      onClick={() => setActiveShotId(s.id)}
                    >
                      <em className="v8-shot-no">{String(s.no).padStart(2, "0")}</em>
                      <span className="v8-shot-row-b">
                        <b>{s.title}</b>
                        <i>{s.brief}</i>
                      </span>
                      <span className="v8-shot-row-m">{s.size ?? "中景"}</span>
                      <span className="v8-shot-row-m">{s.dur}s</span>
                      <span className={`v8-shot-state ${STATE_CLS[s.state]}`}>
                        {STATE_TEXT[s.state]}
                        {pct === null ? "" : ` ${pct}%`}
                      </span>
                    </button>
                    );
                  })}
                  <button type="button" className="v8-shot-row v8-shot-add" onClick={() => props.onShotAdd()}>
                    ＋ 添加镜头
                  </button>
                </div>
              ) : (
              <div className="v8-shot-grid">
                {props.shots.map((s) => {
                  const pct = shotRunPct(s, nowMs);
                  return (
                  <button
                    type="button"
                    key={s.id}
                    className={`v8-shot${activeShot?.id === s.id ? " is-active" : ""}${s.state === "fail" ? " is-fail" : ""}`}
                    onClick={() => setActiveShotId(s.id)}
                  >
                    <span
                      className={`v8-shot-th${s.state === "run" ? " is-run" : ""}`}
                      style={s.relPath === undefined ? undefined : { backgroundImage: `url(${studioMediaUrl(s.relPath)})` }}
                    >
                      <em className="v8-shot-no">{String(s.no).padStart(2, "0")}</em>
                      <em className="v8-shot-dur">{s.dur}s</em>
                      {s.relPath === undefined ? (
                        s.state === "run" ? (
                          <span className="v8-shot-run">
                            <b>{pct === null ? "···" : `${pct}%`}</b>
                            <i>生成中 · 已等 {formatWait(nowMs - (s.runStartedAt ?? nowMs))}</i>
                            <span className="v8-shot-run-bar">
                              <em style={{ width: `${pct ?? 8}%` }} />
                            </span>
                          </span>
                        ) : (
                          <span className={`v8-shot-void${s.state === "fail" ? " is-fail" : ""}`}>
                            {s.state === "fail" ? (
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                                <path d="M12 8.5v5.2M12 17h.01" />
                                <circle cx="12" cy="12" r="8.4" />
                              </svg>
                            ) : null}
                            <b>{s.state === "fail" ? "没出片" : "未出片"}</b>
                            {s.state === "fail" ? <i>{shortFailure(s.error)}</i> : null}
                          </span>
                        )
                      ) : null}
                      <span className={`v8-shot-state ${STATE_CLS[s.state]}`}>
                        {STATE_TEXT[s.state]}
                        {pct === null ? "" : ` ${pct}%`}
                      </span>
                    </span>
                    <span className="v8-shot-body">
                      <span className="v8-shot-title">
                        <b>{s.title}</b>
                        <i>{[s.size, s.move].filter(Boolean).join(" · ") || "中景 · 固定"}</i>
                      </span>
                      <span className="v8-shot-line">{s.brief}</span>
                      {s.line !== "" ? <span className="v8-shot-who">{s.line}</span> : null}
                      {pct !== null ? (
                        <span className="v8-shot-bar">
                          <i style={{ width: `${pct}%` }} />
                        </span>
                      ) : null}
                    </span>
                  </button>
                  );
                })}

                {props.shots.length === 0 ? (
                  <div className="v8-shot-zero">
                    <b>这一场还没有镜头</b>
                    <p>到剧本屏点「拆成分镜」，我按台词和动作切；也可以先手动补一镜，把景别和时长定下来。</p>
                    <span className="v8-shot-zero-f">
                      <button type="button" className="v8-primary-btn" onClick={() => setStep("script")}>
                        去剧本拆成分镜
                      </button>
                      <button type="button" className="v8-ghost-btn" onClick={() => props.onShotAdd()}>
                        手动加一镜
                      </button>
                    </span>
                  </div>
                ) : (
                  <button type="button" className="v8-shot v8-shot-add" onClick={() => props.onShotAdd()}>
                    <span className="v8-shot-add-ic">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                        <path d="M12 5.6v12.8M5.6 12h12.8" />
                      </svg>
                    </span>
                    <span className="v8-shot-add-t">添加镜头</span>
                  </button>
                )}
              </div>
              )}

              <div className="v8-st-summary">
                <div>
                  <b>{props.shots.length}</b>
                  <span>本场镜头</span>
                </div>
                <div>
                  <b>{totalDur}s</b>
                  <span>本场时长</span>
                </div>
                <div>
                  <b>{castNames(props.shots).length}</b>
                  <span>出场角色</span>
                </div>
                <div>
                  <b>{doneCount}</b>
                  <span>已出成片</span>
                </div>
                <div>
                  <b>{runCount}</b>
                  <span>生成中</span>
                </div>
                <div className="v8-st-summary-note">一致性锁定 · 角色卡复用本场 {props.shots.length} 镜</div>
              </div>
            </main>

            <aside className="v8-st-inspector">
              {activeShot === undefined ? (
                <div className="v8-ins-head">
                  <b className="v8-ins-title">还没有镜头</b>
                </div>
              ) : (
                <>
                  <div className="v8-ins-head">
                    <b className="v8-ins-title">
                      镜 {String(activeShot.no).padStart(2, "0")} · {activeShot.title}
                    </b>
                    <span className={`v8-ins-badge${activeShot.state === "fail" ? " is-fail" : ""}`}>
                      {STATE_TEXT[activeShot.state]}
                    </span>
                  </div>

                  {activeShot.state === "fail" && activeShot.error !== undefined ? (
                    <div className="v8-ins-err">
                      <b>这一镜没出片</b>
                      <span>{shortFailure(activeShot.error)}</span>
                      <button
                        type="button"
                        onClick={() => {
                          props.onGenerate(activeShot.brief, activeShot.id);
                          say("重新排队这一镜");
                        }}
                      >
                        重试
                      </button>
                    </div>
                  ) : null}

                  <div
                    className="v8-ins-thumb"
                    style={
                      activeShot.relPath === undefined ? undefined : { backgroundImage: `url(${studioMediaUrl(activeShot.relPath)})` }
                    }
                  >
                    <span className="v8-ins-play">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M8 5.4 19 12 8 18.6z" />
                      </svg>
                    </span>
                    {activeShot.state === "run" ? (
                      <span className="v8-ins-progress">
                        <i style={{ width: `${shotRunPct(activeShot, nowMs) ?? 8}%` }} />
                      </span>
                    ) : null}
                  </div>

                  <div className="v8-ins-grid">
                    <button
                      type="button"
                      className="v8-ins-cell"
                      title="点一下换景别"
                      onClick={() => {
                        const ring = ["特写", "近景", "中景", "全景"];
                        const at = ring.indexOf(activeShot.size ?? "中景");
                        const next = ring[(at + 1) % ring.length] ?? "中景";
                        props.onShotUpdate(activeShot.id, { size: next });
                        say(`景别改成${next}，重新生成后生效`);
                      }}
                    >
                      景别<b>{activeShot.size ?? "中景"}</b>
                    </button>
                    <label>
                      机位<b>{activeShot.angle ?? "平视"}</b>
                    </label>
                    <label>
                      运镜<b>{activeShot.move ?? "固定"}</b>
                    </label>
                    <label>
                      时长<b>{activeShot.dur}s</b>
                    </label>
                  </div>

                  <span className="v8-ins-label">首尾帧</span>
                  <div className="v8-ins-frames">
                    <div
                      className="v8-ins-frame"
                      style={
                        activeShot.relPath === undefined
                          ? undefined
                          : { backgroundImage: `url(${studioMediaUrl(activeShot.relPath)})` }
                      }
                    />
                    {activeShot.lastRel === undefined ? (
                      <button
                        type="button"
                        className="v8-ins-frame is-empty"
                        onClick={() => {
                          void (async () => {
                            const picked = await pickStudioUpload("image");
                            const item = picked.items[0];
                            if (picked.canceled || item === undefined) return;
                            props.onShotUpdate(activeShot.id, { lastRel: item.rel });
                            say("尾帧已挂上这一镜");
                          })();
                        }}
                      >
                        ＋ 尾帧
                      </button>
                    ) : (
                      <div
                        className="v8-ins-frame"
                        style={{ backgroundImage: `url(${studioMediaUrl(activeShot.lastRel)})` }}
                      />
                    )}
                  </div>

                  <span className="v8-ins-label">参考资产</span>
                  <div className="v8-ins-refs">
                    {castNames(props.shots)
                      .slice(0, 2)
                      .map((name) => (
                        <span className="v8-ref-chip" key={name}>
                          <i />
                          {name}
                        </span>
                      ))}
                    {/* 「＋ 绑定」删了：资产和镜头之间没有绑定关系可以改，
                        摆个按不动的入口比不摆更骗人。 */}
                  </div>

                  <div className="v8-ins-lock">
                    <span>
                      <b>一致性锁定</b>
                      <i>角色卡 · 场景卡随本镜复用</i>
                    </span>
                    <span
                      className={`v8-switch${lockOn ? "" : " is-off"}`}
                      role="switch"
                      aria-checked={lockOn}
                      tabIndex={0}
                      onClick={() => setLockOn((v) => !v)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") setLockOn((v) => !v);
                      }}
                    >
                      <i />
                    </span>
                  </div>

                  <div className="v8-ins-prompt">
                    <label>本镜提示</label>
                    <textarea
                      rows={3}
                      value={draftShotLine === "" ? activeShot.brief : draftShotLine}
                      onChange={(e) => setDraftShotLine(e.target.value)}
                      onBlur={() => {
                        if (draftShotLine !== "" && draftShotLine !== activeShot.brief) {
                          props.onShotUpdate(activeShot.id, { brief: draftShotLine });
                          say(`镜 ${String(activeShot.no).padStart(2, "0")} 的提示已保存`);
                        }
                        setDraftShotLine("");
                      }}
                    />
                    <div className="v8-ins-prompt-f">
                      <span>{activeShot.brief.length} 字 · 本场复用</span>
                      <button
                        type="button"
                        onClick={() => {
                          const next = activeShot.brief
                            .replace(/\s+/g, " ")
                            .replace(/[，,]{2,}/g, "，")
                            .replace(/^[，,。\s]+/, "")
                            .trim();
                          if (next === activeShot.brief) {
                            say("这句已经够紧了，改细节请直接改框里的字");
                            return;
                          }
                          props.onShotUpdate(activeShot.id, { brief: next });
                          say("已收紧本镜提示");
                        }}
                      >
                        重写
                      </button>
                    </div>
                  </div>

                  <div className="v8-ins-actions v8-ins-edit">
                    <button
                      type="button"
                      className="v8-ghost-btn"
                      onClick={() => {
                        const parts = activeShot.brief.split(/(?<=[，。！？；])/);
                        if (parts.length < 2) {
                          say("这句没有可拆的句读，先加个逗号再拆");
                          return;
                        }
                        const half = Math.ceil(parts.length / 2);
                        const head = parts.slice(0, half).join("");
                        const tail = parts.slice(half).join("");
                        props.onShotUpdate(activeShot.id, { brief: head });
                        props.onShotAdd({ brief: tail, dur: Math.max(2, Math.round(Number(activeShot.dur) / 2)) });
                        say("已拆成两镜，后半镜接在本场末尾");
                      }}
                    >
                      拆成两镜
                    </button>
                    <button
                      type="button"
                      className="v8-ghost-btn"
                      onClick={() => {
                        props.onShotRemove(activeShot.id);
                        setActiveShotId(null);
                        say(`镜 ${String(activeShot.no).padStart(2, "0")} 已删除，后面的镜号递补`);
                      }}
                    >
                      删除本镜
                    </button>
                  </div>

                  <div className="v8-ins-actions">
                    <button
                      type="button"
                      className="v8-ghost-btn"
                      onClick={() => props.onGenerate(activeShot.brief, activeShot.id)}
                    >
                      局部重拍
                    </button>
                    <button
                      type="button"
                      className="v8-primary-btn"
                      onClick={() => props.onGenerate(activeShot.brief, activeShot.id)}
                    >
                      重新生成
                    </button>
                  </div>
                </>
              )}
            </aside>
          </div>
        ) : (
          <StepPane
            step={step}
            shots={props.shots}
            scriptText={props.scriptText}
            onScriptChange={props.onScriptChange}
            projectName={props.projectName}
            episodeName={epName}
            episodes={props.episodes}
            episodePageId={props.episodePageId}
            onPickEpisode={props.onPickEpisode}
            onAddEpisode={props.onAddEpisode}
            ratio={ratio}
            resolution={resolution}
            fps={fps}
            genre={genre}
            styleName={styleName}
            model={props.model}
            onModelChange={(m) => {
              if (props.onModelChange === undefined) {
                say(`当前环境不支持在这里切模型（${m}）`);
                return;
              }
              props.onModelChange(m);
              say(`已切到 ${m}`);
            }}
            onGenerate={props.onGenerate}
            onSplitShots={props.onSplitShots}
            onShotAdd={props.onShotAdd}
            onShotUpdate={props.onShotUpdate}
            onBatchGenerate={props.onBatchGenerate}
            onBatchStop={props.onBatchStop}
            onExportScript={props.onExportScript}
            onOpenSpec={(kind) => setModal(kind)}
            assets={assets}
            onAssets={setAssets}
            say={say}
            onGoStep={(s) => setStep(s)}
          />
        )}
      </div>

      {/* 没分镜时这条就是一条空横条：不占位置，有镜才出现。 */}
      {props.shots.length === 0 ? null : (
      <footer className="v8-st-timeline">
        <div className="v8-tl-head">
          <span>成片时间线</span>
          <i>
            {fmt(totalDur)} · {props.shots.length} 镜 · {ratio}
          </i>
        </div>
        <div className="v8-tl-track">
          {props.shots.map((s, i) => (
              <button
                type="button"
                key={s.id}
                className={`v8-tl-clip ${s.state === "done" ? "done" : s.state === "run" ? "run" : "wait"}${activeShotId === s.id ? " is-on" : ""}`}
                style={{ flex: Math.max(1, Number(s.dur) || 3) }}
                title={`点击去看镜 ${String(i + 1).padStart(2, "0")}`}
                onClick={() => {
                  setActiveShotId(s.id);
                  setStep("shots");
                }}
              >
                <span className="v8-tl-no">{String(i + 1).padStart(2, "0")}</span>
                <span className="v8-tl-dur">{fmt(Number(s.dur) || 0)}</span>
              </button>
            ))}
        </div>
      </footer>
      )}

      {toast === null ? null : <div className="v8-toast">{toast}</div>}

      <div className="v8-ag-bar">
        <div className="v8-ag-who">
          <span className="v8-ag-av">导</span>
          <span className="v8-ag-who-t">
            <b>导演 Agent</b>
            <i>
              看过 {props.shots.length} 镜 · 继承 {props.styleName}
            </i>
          </span>
        </div>
        <div
          className="v8-ag-inp"
          onClick={() => {
            setAgentOpen(true);
            setDraftShotLine("");
          }}
        >
          <span>
            {activeShot === undefined
              ? "让导演改一版：雨更大，镜头更贴脸"
              : `让导演改镜 ${String(activeShot.no).padStart(2, "0")}：雨更大，镜头更贴脸`}
          </span>
          <em>/</em>
        </div>
        <div className="v8-ag-tools">
          <button
            type="button"
            title="参考素材"
            onClick={() => {
              setAgentOpen(true);
              setAgentDraft((v) => `${v} 参考这一场的素材，`);
            }}
          >
            ＋
          </button>
          <button
            type="button"
            title="引用资产"
            onClick={() => {
              setAgentOpen(true);
              setAgentDraft((v) => `${v}@`);
            }}
          >
            @
          </button>
          <button
            type="button"
            className="v8-ag-send"
            onClick={() => {
              setAgentOpen(true);
              if (activeShot !== undefined) setDraftShotLine(`镜 ${String(activeShot.no).padStart(2, "0")} `);
            }}
            aria-label="对当前镜下指令"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 19V5M6 11l6-6 6 6" />
            </svg>
          </button>
        </div>
      </div>

      {agentOpen ? (
        <div className="v8-ag-panel">
          <div className="v8-ag-p-head">
            <span className="v8-ag-av">导</span>
            <b>导演 Agent</b>
            <div className="v8-ag-ctx">
              <span>{V8_STEPS.find((s) => s.key === step)?.label}</span>
              <span>{props.shots.length} 镜</span>
              <span>{styleName}</span>
            </div>
            <button type="button" className="v8-ag-p-close" onClick={() => setAgentOpen(false)} aria-label="收起">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
          <div className="v8-ag-thread">
            <div className="v8-ag-msg">
              <span className="v8-ag-av">导</span>
              <p>
                {epName}共 {props.shots.length} 镜，{doneCount} 镜有成片。要改哪一镜，直接说画面就行。
              </p>
            </div>
            {thread.map((m, i) => (
              <div className={`v8-ag-msg${m.who === "me" ? " is-me" : ""}`} key={`${i}-${m.text}`}>
                {m.who === "ag" ? <span className="v8-ag-av">导</span> : null}
                <p>{m.text}</p>
              </div>
            ))}
          </div>
          <div className="v8-ag-quick">
            {["把这一镜收紧一点", "雨再大一点", "把镜 04 换成近景"].map((q) => (
              <button type="button" key={q} onClick={() => sendAgent(q)}>
                {q}
              </button>
            ))}
          </div>
          <div className="v8-ag-compose">
            <textarea
              rows={1}
              placeholder="说一句话，我直接改一版…"
              value={agentDraft === "" ? draftShotLine : agentDraft}
              onChange={(e) => {
                setAgentDraft(e.target.value);
                setDraftShotLine(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  sendAgent(e.currentTarget.value);
                }
              }}
            />
            <button
              type="button"
              className="v8-ag-send"
              aria-label="发送"
              onClick={() => sendAgent(agentDraft === "" ? draftShotLine : agentDraft)}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 19V5M6 11l6-6 6 6" />
              </svg>
            </button>
          </div>
        </div>
      ) : null}

      {modal === "genre" ? (
        <V8GenreModal
          value={genre}
          onPick={(name) => {
            setGenre(name);
            props.onSpecChange?.({ genre: name });
          }}
          onClose={() => setModal(null)}
        />
      ) : null}
      {modal === "style" ? (
        <V8StyleModal
          value={styleName}
          onPick={(name) => {
            setStyleName(name);
            props.onSpecChange?.({ style: name });
          }}
          onClose={() => setModal(null)}
        />
      ) : null}
      {modal === "canvas" ? (
        <V8CanvasModal
          ratio={ratio}
          resolution={resolution}
          fps={fps}
          onPick={(v) => {
            setRatio(v.ratio);
            setResolution(v.resolution);
            setFps(v.fps);
            props.onCanvasChange?.({ ratio: v.ratio, resolution: v.resolution, fps: v.fps });
          }}
          onClose={() => setModal(null)}
        />
      ) : null}
    </div>
  );
}

/** 设定 / 剧本 / 资产 / 生成 / 后期：结构照原型，内容接真实数据 */
function StepPane(props: {
  step: V8Step;
  shots: readonly DramaShot[];
  scriptText: string;
  onScriptChange: (text: string) => void;
  projectName: string;
  episodeName: string;
  episodes: readonly { id: string; name: string; shots: number; done: number }[];
  episodePageId: string;
  onPickEpisode: (pageId: string) => void;
  onAddEpisode: () => void;
  ratio: string;
  resolution: string;
  fps: number;
  genre: string;
  styleName: string;
  model: string;
  onGenerate: (prompt: string, shotId?: string) => void;
  onSplitShots: (text: string, picked?: readonly ShotSeed[]) => number;
  onShotAdd: (seed?: V8ShotPatch) => void;
  onShotUpdate: (id: string, patch: V8ShotPatch) => void;
  onBatchGenerate: (
    items: readonly { id: string; prompt: string }[],
    opts?: { keyframes?: boolean },
  ) => void;
  onBatchStop: () => void;
  onExportScript: (text: string) => void;
  onModelChange?: (model: string) => void;
  onResolutionChange?: (resolution: string) => void;
  /** 设定屏的「更换」直接开顶部那三个弹层 */
  onOpenSpec?: (kind: V8SpecModalKey) => void;
  assets: AssetBoard;
  onAssets: (updater: (prev: AssetBoard) => AssetBoard) => void;
  say: (msg: string) => void;
  onGoStep: (step: V8Step) => void;
}) {
  const common = {
    genre: props.genre === "" ? "未选题材" : props.genre,
    styleName: props.styleName === "" ? "未选风格" : props.styleName,
    ratio: props.ratio,
    resolution: props.resolution,
    model: props.model,
    onModelChange: props.onModelChange,
    onResolutionChange: props.onResolutionChange,
    fps: props.fps,
    shots: props.shots,
    scriptText: props.scriptText,
    onScriptChange: props.onScriptChange,
    onGenerate: props.onGenerate,
    onSplitShots: props.onSplitShots,
    onShotAdd: props.onShotAdd,
    onShotUpdate: props.onShotUpdate,
    onBatchGenerate: props.onBatchGenerate,
    onBatchStop: props.onBatchStop,
    onExportScript: props.onExportScript,
    onOpenSpec: props.onOpenSpec,
    assets: props.assets,
    onAssets: props.onAssets,
    say: props.say,
    onGoStep: props.onGoStep,
    episodeName: props.episodeName,
    episodes: props.episodes,
    episodePageId: props.episodePageId,
    onPickEpisode: props.onPickEpisode,
    onAddEpisode: props.onAddEpisode,
  };
  switch (props.step) {
    case "setup":
      return <SetupPane {...common} />;
    case "script":
      return <ScriptPane {...common} />;
    case "assets":
      return <AssetsPane {...common} />;
    case "gen":
      return <GenPane {...common} />;
    case "post":
      return <PostPane {...common} />;
    default:
      return null;
  }
}

/** 收一收提示上的拖泥带水：去掉可省的重复标的，超了就在句读处断。 */
function tightenBrief(brief: string): string {
  const flat = brief
    .replace(/\s+/g, " ")
    .replace(/非常|有点儿|稍微|其实|感觉上/g, "")
    .replace(/[，,]{2,}/g, "，")
    .trim();
  if (flat.length <= 36) return flat;
  const cut = Math.max(flat.lastIndexOf("，", 36), flat.lastIndexOf("。", 36));
  return cut > 12 ? flat.slice(0, cut) : `${flat.slice(0, 34)}…`;
}

/** 秒 → mm:ss */
function fmt(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** 从台词里抽角色名：原型左栏有「本集角色」一列。 */
function castNames(shots: readonly DramaShot[]): string[] {
  const seen = new Set<string>();
  for (const s of shots) {
    for (const part of s.line.split(/[／/+、,，]/)) {
      const name = part.trim();
      if (name !== "" && name.length <= 6) seen.add(name);
    }
  }
  return [...seen].slice(0, 4);
}
