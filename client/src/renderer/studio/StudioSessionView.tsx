/**
 * 创造模式 · 主区（严格对齐 docs/prototypes/studio-creator-mode.html 的 .stage-wrap）。
 *
 * 结构：
 *   - 右上角不再有任何悬浮胶囊/额度/头像（原型里的商业化入口已全部移除）
 *   - 创作舞台 .st-stage（点阵暗色底）：
 *       1. 居中大标题 .st-hero-title（你好，今天想要创作什么？）
 *       2. 居中 386×50 大号胶囊分段 .st-seg-top（生成 / 画布）
 *       3. 920px 输入卡 .st-comp-card（+ 参考槽 / 富文本占位输入框 + / @ 键盘徽章 / 右上展开 / 底部 Agent模式▾ + 创作设置 + 技能 + @ + 模型 + 圆形发送↑）
 *       4. 三个弹出浮层：生成类型 / 全部技能 3 列大面板 / 创作设置（画幅 6 格 + 分辨率 + 时长滑块）
 *   - 切换视图：canvas（节点画布）/ explore（探索）/ tools（AI 工具）/ assets（资产和主体）/ tpl（模板独立页）/ chat（真实会话 ChatView）
 */

import type { SessionViewProps } from "@laji/ui/session-view-types";
import type { SendOptions } from "@laji/client-core/shared/messages";
import type { UiMode } from "@laji/client-core/shared/model";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { StudioAgentStage } from "./StudioAgentStage";
import {
  activePage,
  activeSpec,
  activeTplOf,
  addCanvasNode,
  canvasEdgesOf,
  canvasDocsOf,
  canvasNodesOf,
  clearCanvas,
  loadCanvasDoc,
  openDramaCanvas,
  openCanvasDocOf,
  removeCanvasDoc,
  renameCanvasDoc,
  carryOn,
  addJob,
  closeJob,
  draftOf,
  jobOf,
  jobsOf,
  jobsOfPage,
  jobsOfThread,
  threadsOfPage,
  threadOf,
  openJob,
  patchJob,
  durationSecOf,
  genModeOf,
  getSnapshot,
  genCountOf,
  setGenCount,
  openTpl,
  linkCanvasNodes,
  patchCanvasNode,
  ratioOf,
  removeCanvasNode,
  unlinkCanvasNodes,
  resolutionOf,
  dramaOpenOf,
  setDramaOpen,
  createDrama,
  dramaById,
  dramasOf,
  addEpisode,
  episodesOf,  episodeOf,
  episodePage,
  removeEpisode,
  DRAMA_SPEC_ID,
  openPage,
  addShot,
  attachTake,
  moveShot,
  pickTake,
  removeShot,
  resetShots,
  shotState,
  shotsOf,
  takesOf,
  updateShot,
  setCarry,
  setDraft,
  setDramaSpec,
  setDurationSec,
  setParam,
  setGenMode,
  setRatio,
  setResolution,
  setTopView,
  subscribe,
  topViewOf,
  setVideoModel,
  imageModelOf,
  setImageModel,
  type StudioJob,
  videoModelOf,
  withSettings,
} from "./store";
import { modelLabel } from "./studio-models";
import { pickStudioUpload, studioGenerate, cancelStudioGenerate, studioActiveJobs, drawStudioKeyframes } from "../studio-bridge";
import { onDesktopEvent } from "../bridge";
import { createPortal } from "react-dom";

import { MediaLightbox, MediaPeek, RefThumb, ResultPreview } from "./StudioMedia";
import { AssetsView } from "./StudioAssets";
import type { StudioAssetItem, StudioUploadItem } from "../../shared/desktop-messages";
import {
  CanvasView,
  ExploreView,
  ToolsView,
  PopSettings,
  PopSkill,
  PopType,
  PopModel,
  TplView,
  type DramaShot,
  VIDEO_MODELS,
  IMAGE_MODELS,
  isImageModel,
  capsNote,
} from "./StudioSubViews";
import { StudioV8Home } from "./v8/StudioV8Home";
import type { V8HomeProject } from "./v8/StudioV8Home";
import type { V8Gen } from "./v8/StudioV8GenBar";
import { StudioV8Workbench } from "./v8/StudioV8Workbench";
import { studioRefCaps } from "../../shared/studio-model-caps";
import { splitScript, type ShotSeed } from "./v8/scriptOps";
import { mediaKindOfRel, studioMediaUrl } from "../../shared/studio-media-path";

const NO_ATTACH = { attachActiveFile: false, attachSelection: false } as const;

/**
 * 同一条会话 + 同一套参数在这个窗口内重复提交，只当一次：
 * 双击、回车的重复事件、输入法选词补的那下回车，都不该多出一条会话。
 * 真要再跑一版，改个参数或等一会儿；改参数的不受这条限制。
 */
const RESUBMIT_GUARD_MS = 3000;

/** 项目名取第一句前 16 字：首页卡片只留一行，截断后仍能认出这是哪一部。 */
function dramaTitle(text: string): string {
  const first = (text.split(/[。！？!?\n]/)[0] ?? "").trim();
  if (first === "") return "未命名短剧";
  return first.length > 16 ? `${first.slice(0, 16)}…` : first;
}

type GenState =
  | { status: "idle" }
  | {
      status: "running";
      jobId: string;
      /** 出图还是出片：卡片上的参数和进度分母都按它分开。 */
      kind: "image" | "video";
      /** 这一单的全部参数：卡片上要如实写清楚，用户才知道自己在等什么。 */
      model: string;
      ratio: string;
      secs: number;
      res: string;
      refs: number;
      startedAt: number;
    }
  | { status: "done"; relPath: string; bytes?: number; elapsedMs?: number }
  | { status: "failed"; error: string; canceled?: boolean };

function aspectOf(value: string): "16:9" | "9:16" | "1:1" | "21:9" | "4:3" | "3:4" | undefined {
  const ok = ["16:9", "9:16", "1:1", "21:9", "4:3", "3:4"] as const;
  return ok.find((v) => v === value);
}

/** 工作台的 `1080P` 口径 → 主进程的分辨率参数。4K 只对出图有意义。 */
function resolutionParam(value: string): "480p" | "720p" | "1080p" | "4K" {
  const lower = value.toLowerCase();
  return lower.startsWith("4k")
    ? "4K"
    : lower.startsWith("1080")
      ? "1080p"
      : lower.startsWith("480")
        ? "480p"
        : "720p";
}

/** 毫秒 → `1:05`。卡片上的计时用这个，比“已用 65 秒”好认。 */
/** 作品时间：今天只给时分，其余带月日。列表里空间小，不写年份。 */
function shortTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (d.toDateString() === new Date().toDateString()) return `今天 ${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

/**
 * 估一个「大概要等多久」。
 *
 * 基准来自实测：832×480 / 25 帧 / LTX ≈ 27s，按帧数和像素数线性放大，
 * MiniMax 再乘 2。只是为了让进度条有个分母，到 96% 就停住等真实结果。
 */
function estimateMs(secs: number, res: string, model: string): number {
  const lower = res.toLowerCase();
  // 图片是一次同步往返，不出帧：分母只看像素分档，不看时长。
  if (isImageModel(model)) {
    const mult = lower.startsWith("4k") ? 4 : lower.startsWith("1080") || lower.startsWith("2k") ? 2.2 : lower.startsWith("480") ? 0.5 : 1;
    // 本机出图是纯算力：720P 实测 70~90 秒，比云端慢一个量级，不调底数进度条会一直停在 20%。
    const local = model.includes("MLX") ? 3.2 : 1;
    return Math.max(6_000, Math.round(26_000 * mult * local));
  }
  const pixels = lower.startsWith("1080") ? 2.2 : lower.startsWith("480") ? 0.45 : 1;
  const slow = model.toLowerCase().includes("minimax") ? 2 : 1;
  const frames = Math.max(9, Math.round((Math.max(1, secs) * 24) / 8) * 8 + 1) / 121;
  return Math.max(8_000, Math.round(300_000 * pixels * slow * frames));
}

/** `16:9` → `[16, 9]`。解析不出来就按横向 16:9 兜底，别让幕布塌成 0 高。 */
function ratioParts(value: string): [number, number] {
  const parts = value.split(":");
  const w = Number.parseFloat(parts[0] ?? "");
  const h = Number.parseFloat(parts[1] ?? "");
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? [w, h] : [16, 9];
}

/* ── 对话页底部的输入卡（即梦那条 composer） ─────────────────────── */

/** 卡片上能选的比例：只列 `aspectOf` 认得、真能交给主进程的那几个。 */
const CARD_RATIOS = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
/** 分辨率口径与创作页一致（大写 P），主进程侧再转小写。 */
const CARD_RES = ["480P", "720P", "1080P"] as const;
/** 出图能真拿到 4K，出片没有这个档：两边共用一个数组就会有一个选项永远不生效。 */
const CARD_RES_IMAGE = ["480P", "720P", "1080P", "4K"] as const;
/** 时长刻度：真实范围由创作页的滑块卡住，这里只给几档常用值。 */
const CARD_SECS = [5, 10, 15, 20, 25, 30] as const;

/** chips 行的小星标：即梦那颗 ✳，比每个 chip 都画一条 SVG 更贴那张卡。 */
const SPARK = "✳";

function ComposerChip(props: {
  glyph: string;
  label: string;
  open: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`st-composer-chip ${props.open ? "is-open" : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        props.onClick();
      }}
    >
      <span className="st-composer-spark" aria-hidden="true">
        {props.glyph}
      </span>
      <span className="st-composer-chip-txt">{props.label}</span>
      <svg className="st-composer-caret" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4.2 6.6 8 10.2l3.8-3.6" />
      </svg>
    </button>
  );
}

/**
 * 参数胶囊点开的那一块：画幅 / 分辨率 / 时长三组并排，没有会员分级。
 *
 * 没有第四组「数量」——`studioGenerate` 的参数里没有 count，一单就出一条，
 * 摆一个选不到的「1个」上去只会骗人。
 */
function ComposerParamsPop(props: {
  ratio: string;
  res: string;
  secs: number;
  /** 出图没有时长这一组：摆一个不起作用的滑块只会骗人。 */
  timed?: boolean;
  resOptions?: readonly string[];
  onRatio: (v: string) => void;
  onRes: (v: string) => void;
  onSecs: (v: number) => void;
}) {
  const resOptions = props.resOptions ?? CARD_RES;
  return (
    <div className="st-composer-pop st-composer-pop--params" onClick={(e) => e.stopPropagation()}>
      <div className="st-composer-group">
        <div className="st-composer-pop-head">画幅</div>
        <div className="st-composer-grid">
          {CARD_RATIOS.map((v) => (
            <button
              key={v}
              type="button"
              className={`st-composer-opt ${v === props.ratio ? "is-on" : ""}`}
              onClick={() => props.onRatio(v)}
            >
              <b>{v}</b>
            </button>
          ))}
        </div>
      </div>
      <div className="st-composer-group">
        <div className="st-composer-pop-head">分辨率</div>
        <div className="st-composer-grid st-composer-grid--2">
          {resOptions.map((v) => (
            <button
              key={v}
              type="button"
              className={`st-composer-opt ${v === props.res ? "is-on" : ""}`}
              onClick={() => props.onRes(v)}
            >
              <b>{v}</b>
            </button>
          ))}
        </div>
      </div>
      {props.timed === false ? null : (
        <div className="st-composer-group">
          <div className="st-composer-pop-head">时长</div>
          <div className="st-composer-grid">
            {CARD_SECS.map((v) => (
              <button
                key={v}
                type="button"
                className={`st-composer-opt ${v === props.secs ? "is-on" : ""}`}
                onClick={() => props.onSecs(v)}
              >
                <b>{v}s</b>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 成品下面那张输入卡：改提示词和参数再生成一条。
 *
 * 参数全部来自记录本身（打开哪条就预填哪条），发送时原样交给 `studioGenerate`——
 * 和创作页那台机器是同一个入口，不另开一套。
 */
function ComposerCard(props: {
  initialPrompt: string;
  initialModel: string;
  initialRatio: string;
  initialRes: string;
  initialSecs: number;
  /** 这条记录是图还是片：决定模型清单、时长要不要摆。 */
  kind?: "image" | "video";
  busy: boolean;
  /** 幕布顶上那块「详细信息」开着没：右侧灰圆按钮读它，也直接控它。 */
  detailOpen: boolean;
  onToggleDetail: () => void;
  onSend: (p: { prompt: string; model: string; ratio: string; res: string; secs: number }) => void;
  /** 这张卡自带的参考素材：图片才真发给模型，视频/音频只在这条里预览。 */
  refs: StudioUploadItem[];
  onPickRefs: () => void;
  onRemoveRef: (rel: string) => void;
}) {
  const [prompt, setPrompt] = useState(props.initialPrompt);
  const [model, setModel] = useState(props.initialModel);
  const [ratio, setRatio] = useState(props.initialRatio);
  const [res, setRes] = useState(props.initialRes);
  const [secs, setSecs] = useState(props.initialSecs);
  const [pop, setPop] = useState<"model" | "params" | "skill" | null>(null);
  const [grown, setGrown] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const isImage = props.kind === "image";
  const modelList = isImage ? IMAGE_MODELS : VIDEO_MODELS;

  useEffect(() => {
    if (pop === null) return;
    const close = () => setPop(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPop(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [pop]);

  // 输入框跟着内容长高：默认最多 3 行，点放大后给到 8 行，不出内滚动条。
  useEffect(() => {
    const el = areaRef.current;
    if (el === null) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(grown ? 210 : 74, Math.max(grown ? 120 : 24, el.scrollHeight))}px`;
  }, [prompt, grown]);

  const canSend = prompt.trim() !== "" && !props.busy;
  const submit = () => {
    if (!canSend) return;
    props.onSend({ prompt: prompt.trim(), model, ratio, res, secs });
  };

  // 参考位摆不摆、能摆几个，跟着所选模型自己的能力走。
  const refCaps = studioRefCaps(model);
  const refFull = refCaps !== null && props.refs.length >= refCaps.max;
  const refTitle =
    refCaps === null
      ? ""
      : refFull
        ? `这个模型最多 ${refCaps.max} 张参考图`
        : `添加${refCaps.accepts.includes("image") ? "参考图" : "参考素材"}（最多 ${refCaps.max} 张）`;
  const pickRefs = () => {
    if (refFull) return;
    props.onPickRefs();
  };

  return (
    <div className="st-composer">
      {/* 首排：最左参考位，右边是提示词。参考位空着就是虚线 +，有货就排缩略图。 */}
      <div className="st-composer-row">
        {refCaps === null ? null : props.refs.length === 0 ? (
          <button
            type="button"
            className="st-composer-ref"
            title={refTitle}
            aria-label="添加参考图"
            onClick={pickRefs}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 3.4v9.2M3.4 8h9.2" />
            </svg>
          </button>
        ) : (
          <div
            className="st-composer-refs"
            role="button"
            tabIndex={0}
            title={`已选 ${props.refs.length} 个参考，点一下继续添加`}
            onClick={pickRefs}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                props.onPickRefs();
              }
            }}
          >
            {props.refs.slice(0, 4).map((r) => (
              <span
                key={r.rel}
                className="st-composer-thumb"
                title={
                  r.kind === "image" ? r.name : `只用图片当参考，视频仅预览：${r.name}`
                }
              >
                <RefThumb rel={r.rel} />
                <button
                  type="button"
                  className="st-composer-thumb-x"
                  title="移除这个参考"
                  aria-label={`移除 ${r.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onRemoveRef(r.rel);
                  }}
                >
                  ×
                </button>
              </span>
            ))}
            {props.refs.length > 4 ? (
              <i className="st-composer-thumb-more">+{props.refs.length - 4}</i>
            ) : null}
          </div>
        )}
        <textarea
          ref={areaRef}
          className="st-composer-prompt"
          rows={1}
          value={prompt}
          placeholder="说说想要什么画面，改完参数点 ↑ 再生成一条"
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
      </div>
      <button
        type="button"
        className={`st-composer-expand ${grown ? "is-on" : ""}`}
        title={grown ? "收起输入框" : "展开输入框"}
        aria-label={grown ? "收起输入框" : "展开输入框"}
        onClick={() => setGrown((v) => !v)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M9.6 2.8h3.6v3.6M6.4 13.2H2.8V9.6M13.2 2.8 9.4 6.6M2.8 13.2l3.8-3.8" />
        </svg>
      </button>

      <div className="st-composer-bar">
        <div className="st-composer-chips">
          {/* 类型由这条记录的 kind 决定，不摆一个点不动的 ⌄ */}
          <span
            className="st-composer-pill"
            title={isImage ? "这个工作台直接出图，走 provider 生图" : "这个工作台直接出视频，走 provider 出片"}
          >
            <span className="st-composer-spark" aria-hidden="true">
              {SPARK}
            </span>
            {isImage ? "图片生成" : "视频生成"}
          </span>

          <div className="st-composer-slot">
            <ComposerChip
              glyph={SPARK}
              label={model === "" ? "默认模型" : modelLabel(model)}
              open={pop === "model"}
              onClick={() => setPop((p) => (p === "model" ? null : "model"))}
            />
            {pop === "model" ? (
              <div className="st-composer-pop" onClick={(e) => e.stopPropagation()}>
                <div className="st-composer-pop-head">{isImage ? "图片模型" : "视频模型"}</div>
                {modelList.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`st-composer-opt ${m.id === model ? "is-on" : ""}`}
                    onClick={() => {
                      setModel(m.id);
                      setPop(null);
                    }}
                  >
                    <b>{m.label}</b>
                    <small>
                      {m.sub} · {capsNote(m.id)}
                    </small>
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="st-composer-slot">
            <button
              type="button"
              className={`st-composer-chip st-composer-chip--params ${pop === "params" ? "is-open" : ""}`}
              title="画幅 · 分辨率 · 时长"
              onClick={(e) => {
                e.stopPropagation();
                setPop((p) => (p === "params" ? null : "params"));
              }}
            >
              <span className="st-composer-seg">{ratio}</span>
              <span className="st-composer-seg">{res}</span>
              {isImage ? null : <span className="st-composer-seg">{secs}s</span>}
              <svg className="st-composer-caret" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4.2 6.6 8 10.2l3.8-3.6" />
              </svg>
            </button>
            {pop === "params" ? (
              <ComposerParamsPop
                ratio={ratio}
                res={res}
                secs={secs}
                timed={!isImage}
                {...(isImage ? { resOptions: CARD_RES_IMAGE } : {})}
                onRatio={setRatio}
                onRes={setRes}
                onSecs={setSecs}
              />
            ) : null}
          </div>

          {/* 技能走的是创作台那个真实面板，选了就开对应模板 */}
          <div className="st-composer-slot st-composer-slot--up">
            <button
              type="button"
              className={`st-composer-ico ${pop === "skill" ? "is-on" : ""}`}
              title="技能"
              aria-label="技能"
              onClick={(e) => {
                e.stopPropagation();
                setPop((p) => (p === "skill" ? null : "skill"));
              }}
            >
              <span aria-hidden="true">✦</span>
              <span className="st-composer-ico-txt">技能</span>
            </button>
            {pop === "skill" ? (
              <PopSkill
                onPickTpl={(tplKey) => {
                  setPop(null);
                  openTpl(tplKey);
                }}
              />
            ) : null}
          </div>
        </div>

        <div className="st-composer-acts">
          {/* 灰圆：和幕布顶上那个「详细信息」是同一块，一起开一起关 */}
          <button
            type="button"
            className={`st-send-btn st-composer-detail ${props.detailOpen ? "is-on" : ""}`}
            title={props.detailOpen ? "收起详细信息" : "详细信息"}
            aria-label="详细信息"
            aria-pressed={props.detailOpen}
            onClick={(e) => {
              e.stopPropagation();
              props.onToggleDetail();
            }}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2.8 4.6h10.4M2.8 8h10.4M2.8 11.4h6.4" />
            </svg>
          </button>
          <button
            type="button"
            className={`st-send-btn st-composer-send ${canSend ? "is-ready" : ""}`}
            disabled={!canSend}
            title={props.busy ? "这一条还在生成" : "生成"}
            aria-label="生成"
            onClick={submit}
          >
            {props.busy ? (
              <span className="st-composer-spin" aria-hidden="true" />
            ) : (
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M8 12.6V4M4.4 7.6 8 4l3.6 3.6" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export function StudioSessionView(props: SessionViewProps) {
  const ui = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const spec = activeSpec(ui);
  const page = activePage(ui);
  const topView = topViewOf(ui);
  const activeTpl = activeTplOf(ui);
  const genMode = genModeOf(ui);
  const ratio = ratioOf(ui);
  const resolution = resolutionOf(ui);
  const durationSec = durationSecOf(ui);
  const count = genCountOf(ui);
  const videoModel = videoModelOf(ui);
  const imageModel = imageModelOf(ui);
  /** 出图模式下真正的模型：“图片生成”用图片清单，“视频生成”用视频清单。 */
  const stageKind: "image" | "video" = genMode === "图片生成" ? "image" : "video";
  const stageModel = stageKind === "image" ? imageModel : videoModel;
  const stageModelLabel =
    (IMAGE_MODELS.find((m) => m.id === stageModel) ?? VIDEO_MODELS.find((m) => m.id === stageModel))?.label ?? stageModel;
  const canvasNodes = canvasNodesOf(ui);
  /**
   * 短剧首页「我的短剧」：一部一卡，点哪张进哪张。卡是「一部短剧」不是某一集，
   * 所以镜数/字数/进度都跨这一部下面所有集汇总。
   */
  const dramaProjects: V8HomeProject[] = dramasOf(ui).map((d) => {
    const eps = episodesOf(d);
    const cards = eps.flatMap((ep) => shotsOf(DRAMA_SPEC_ID, episodePage(d, ep), ui));
    const done = cards.filter((x) => shotState(x, ui) === "done").length;
    const words = eps.reduce((n, ep) => n + draftOf(DRAMA_SPEC_ID, episodePage(d, ep), ui).trim().length, 0);
    return {
      id: d.id,
      title: d.name,
      sub:
        cards.length === 0
          ? words === 0
            ? "刚开 · 还没有正文"
            : `${words.toLocaleString()} 字 · 还没拆镜`
          : `${eps.length} 集 · ${cards.length} 镜 · ${done} 已出片`,
      thumb: "",
      pct:
        cards.length === 0
          ? Math.min(100, Math.round((words / 3000) * 100))
          : Math.round((done / cards.length) * 100),
      eps: `${eps.length} 集`,
    };
  });
  /** 正在看的这一部、第几集：集是页，每集自己的草稿/分镜/成片各管各的。 */
  const openDrama = dramaById(page.id, ui) ?? episodeOf(page.id, ui)?.drama ?? null;
  const openEps = openDrama === null ? [] : episodesOf(openDrama);
  const openEpAt = Math.max(
    0,
    openDrama === null ? 0 : openEps.findIndex((ep) => episodePage(openDrama, ep) === page.id),
  );
  /** 顶栏集列表：每集的镜数与已出片数，切集一眼看出哪集没做完。 */
  const openEpList =
    openDrama === null
      ? []
      : openEps.map((ep) => {
          const pid = episodePage(openDrama, ep);
          const cards = shotsOf(DRAMA_SPEC_ID, pid, ui);
          return {
            id: pid,
            name: ep.name,
            shots: cards.length,
            done: cards.filter((x) => shotState(x, ui) === "done").length,
          };
        });

  const [openPop, setOpenPop] = useState<"type" | "skill" | "settings" | "model" | null>(null);
  /**
   * 「进了某一部的详情」入 store 而不是本地 state：
   * 点侧栏「短剧工作室」这个菜单时能把它关回去，回到短剧列表。
   */
  const v8Entered = dramaOpenOf(ui);
  const setV8Entered = (on: boolean) => setDramaOpen(on);
  const [expanded, setExpanded] = useState(false);
  const [gen, setGen] = useState<GenState>({ status: "idle" });
  /** 幕布顶上「详细信息」展开没展开：只影响这一屏，不进 store。 */
  const [showDetail, setShowDetail] = useState(false);
  /** 本轮产物 = 这一页的生成记录：存在 store 里，刷新和重启都不会丢。 */
  const made = jobsOfPage(spec.id, page.id, ui).filter(
    (j): j is StudioJob & { relPath: string } => j.status === "done" && j.relPath !== undefined,
  );
  /** 最近作品：全部记录里能看的（已出片 + 正在生成），新的在前，整页只摆四张。 */
  const recent = jobsOf(ui)
    .filter((j) => j.status === "done" || j.status === "running")
    .slice(0, 4);
    /** 灵感条：固定一批写法，换一批只换起点，不联网也不造假数据。 */
  const IDEAS = [
    "雨夜霓虹街头，镜头缓慢后拉",
    "老人在灯下修表，手部特写",
    "雪原上的白狼回头，毛发飘动",
    "清晨的咖啡馆，窗外细雨",
    "地下车库，车灯扫过墙面",
    "老胶片质感的海边黄昏",
  ];
  const [ideaSeed, setIdeaSeed] = useState(0);
  const ideaList = [0, 1, 2, 3].map((i) => IDEAS[(ideaSeed + i) % IDEAS.length] ?? "");
  /** 主进程每秒推的进度心跳：卡片靠它显阶段和已用时长。带上 jobId，别的单的尾巴改不乱这一单。 */
  const [beat, setBeat] = useState<{ jobId: string; stage: string; elapsedMs: number } | null>(null);
  /** 打开的是哪一条对话：侧栏点进来、或者刚点生成。 */
  const openedJob = jobOf(ui.openJobId ?? "", ui);
  /** 打开的这一版属于哪条会话；「版本」面板与「再生成一版」都跟着它。 */
  const openedThread = openedJob === undefined ? "" : threadOf(openedJob);
  const threadVersions = openedThread === "" ? [] : jobsOfThread(openedThread, ui);
  /** 这一页有几条会话（不是几版）：会话线程条按它画，重跑不会多出一个 chip。 */
  const pageThreads = threadsOfPage(spec.id, page.id, ui);
  /** 记录自己说在跑。光凭它不算活着，还得有这一单的心跳（见 jobAlive）。 */
  const jobRunning = openedJob?.status === "running";

  const draft = draftOf(spec.id, page.id, ui);
  /**
   * 分镜是这一页的项目结构，不是生成流水。
   * 以前这里讲页就 adoptLegacyShots 把历史生成记录全部当成镜头 ——
   * 结果同一 page 下跑过的不同主题试片（骑鹅、胖虎、白雪公主）全变成分镜表里的镜。
   * 现在不自动导入：镜只能来自拆剧本 / 新建一镜，老记录想看就去对话里看。
   */
  const pageShots = shotsOf(spec.id, page.id, ui);
  const dramaShots: DramaShot[] = pageShots.map((s) => {
    const takes = takesOf(s, ui);
    const picked = s.pick === undefined ? undefined : jobOf(s.pick, ui);
    const shown = picked ?? [...takes].reverse().find((j) => j.relPath !== undefined);
    // 失败的那条 take 没有 relPath，拿不到它就会只显示「失败」两个字。
    const latest = takes.length > 0 ? takes[takes.length - 1] : undefined;
    const meta = shown ?? latest;
    const st = shotState(s, ui);
    const brief = s.brief.trim();
    return {
      id: s.id,
      no: s.no,
      title: brief === "" ? `镜头 ${s.no}` : brief.slice(0, 12),
      brief,
      line: s.line ?? "",
      dur: `${s.dur}s`,
      ratio: meta?.ratio ?? ratio,
      model: meta?.model ?? videoModel,
      state:
        st === "empty"
          ? "wait"
          : st === "run"
            ? "run"
            : st === "done"
              ? "done"
              : st === "ready"
                ? "ready"
                : "fail",
      takes: takes.length,
      variants: takes.map((j) => ({
        id: j.id,
        state: j.status === "done" && j.relPath !== undefined ? "done" : j.status === "running" ? "run" : "fail",
        picked: s.pick === j.id,
        ...(j.relPath === undefined ? {} : { relPath: j.relPath }),
      })),
      ...(s.key === true ? { key: true } : {}),
      ...(s.size === undefined ? {} : { size: s.size }),
      ...(shown?.relPath === undefined ? {} : { relPath: shown.relPath }),
      ...(latest?.error === undefined ? {} : { error: latest.error }),
      ...(s.firstRel === undefined ? {} : { firstRel: s.firstRel }),
      ...(s.lastRel === undefined ? {} : { lastRel: s.lastRel }),
      ...(latest?.status === "running"
        ? { runStartedAt: latest.createdAt, runEstMs: estimateMs(latest.secs > 0 ? latest.secs : s.dur, latest.res, latest.model) }
        : {}),
    };
  });
  const carry = carryOn(spec.id, page.id, ui);
  const filled = draft.trim().length > 0;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /**
   * 输入框高度跟内容走：空的时候两行，写多少长多少。
   * 以前固定 rows=5，只写两行时下面就是一大块空白——展开只抬高上限，不再预占行数。
   */
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const cap = expanded ? 340 : 168;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
    el.style.overflowY = el.scrollHeight > cap ? "auto" : "hidden";
  }, [draft, expanded]);
  /** 上一单的提示词：「再生成一版」不用用户重新打一遍。 */
  const lastPrompt = useRef("");
  /** 上一次提交：同会话 + 同参数在 RESUBMIT_GUARD_MS 内再来一次就忽略。 */
  const lastSubmit = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  /**
   * 「再生成一版」留下来的会话：提示词一起记着。提交时只有提示词原封不动才落回那条会话，
   * 改了字就是另一次创作——不能因为点过一次重试，后面所有生成都挂到旧会话上。
   */
  const pendingThread = useRef<{ threadId: string; prompt: string } | null>(null);

  const runCount = props.chat.conversation.runs.length;
  const prevRuns = useRef(runCount);
  useEffect(() => {
    if (prevRuns.current === 0 && runCount > 0) setTopView("chat");
    prevRuns.current = runCount;
  }, [runCount]);

  // 主进程的进度心跳：全收下来，用的那一刻再按 jobId 挑（见 liveBeat），
  // 这样切走再切回来的记录也能显真实阶段。
  useEffect(() => {
    return onDesktopEvent((ev) => {
      if (ev.type !== "studio:progress") return;
      setBeat({ jobId: ev.jobId, stage: ev.stage, elapsedMs: ev.elapsedMs });
    });
  }, []);

  // 换了对话就把上一单的本地状态作废：残留的 gen 和别单的心跳会把新对话误判成「还在跑」。
  useEffect(() => {
    setGen((g) => (g.status === "running" && g.jobId !== ui.openJobId ? { status: "idle" } : g));
    setBeat((b) => (b !== null && b.jobId !== ui.openJobId ? null : b));
    setShowDetail(false);
  }, [ui.openJobId]);

  // 计时每半秒自己推进：不等心跳，网络慢的时候秒数也不能卡住。
  const [, tickClock] = useState(0);
  useEffect(() => {
    if (gen.status !== "running" && !jobRunning) return;
    const t = setInterval(() => tickClock((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [gen.status, jobRunning]);

  // 侧栏点了一条历史：那张卡不再摆回创作页，而是当一条对话打开（openJob 已经换了视图）。

  const prevSelected = useRef(props.selectedSessionRootRunId);
  useEffect(() => {
    const changed = props.selectedSessionRootRunId !== prevSelected.current;
    prevSelected.current = props.selectedSessionRootRunId;
    if (changed && props.selectedSessionRootRunId !== null) setTopView("chat");
  }, [props.selectedSessionRootRunId]);

  useEffect(() => {
    if (!openPop) return;
    const close = () => setOpenPop(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenPop(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [openPop]);

  const sendWithSettings = (text: string, mode: UiMode, modelId: string, options: SendOptions) => {
    const trimmed = text.trim();
    if (trimmed === "") return;
    const base = withSettings(trimmed, spec.id, page.id, page, getSnapshot());
    const extra = carry ? `\n【创作参数】${genMode} · ${ratio} · ${resolution} · ${durationSec}s` : "";
    props.onSend(`${base}${extra}`, mode, modelId, options);
  };

  const sendStage = () => {
    const prompt = draft.trim();
    if (prompt === "") return;
    if (genMode === "视频生成" || genMode === "图片生成") {
      const pending = pendingThread.current;
      pendingThread.current = null;
      // 「再生成一版」原样回来的，落回原来那条会话；否则就是一次新创作。
      const threadId = pending !== null && pending.prompt === prompt ? pending.threadId : undefined;
      void runDirectGenerate(prompt, undefined, threadId === undefined ? undefined : { threadId });
      return;
    }
    sendWithSettings(prompt, props.chat.mode, props.chat.modelId, NO_ATTACH);
    setDraft(spec.id, page.id, "");
    setTopView("chat");
  };

  /** 舞台级参考素材：和画布节点一样落进工作区 `素材/`，生成时当参考图带上。 */
  const [stageRefs, setStageRefs] = useState<StudioUploadItem[]>([]);
  /** 主进程说这一单真的还在跑：`null` = 还没问到，先按「还在跑」画，别闪一下失败。 */
  const [remoteAlive, setRemoteAlive] = useState<boolean | null>(null);
  /** 正在放大看的舞台素材。 */
  const [zoomRef, setZoomRef] = useState<string | null>(null);
  // 参考图悬停预览：鼠标停 200ms 才出，位置按缩略图实时算，踏过去就取消。
  const [peekRef, setPeekRef] = useState<{ rel: string; x: number; y: number } | null>(null);
  const peekTimerRef = useRef<number | null>(null);
  const peekIn = (rel: string, el: HTMLElement) => {
    if (peekTimerRef.current !== null) window.clearTimeout(peekTimerRef.current);
    peekTimerRef.current = window.setTimeout(() => {
      const box = el.getBoundingClientRect();
      setPeekRef({ rel, x: Math.min(box.right + 12, window.innerWidth - 276), y: box.top });
    }, 200);
  };
  const peekOut = () => {
    if (peekTimerRef.current !== null) window.clearTimeout(peekTimerRef.current);
    peekTimerRef.current = null;
    setPeekRef(null);
  };
  useEffect(
    () => () => {
      if (peekTimerRef.current !== null) window.clearTimeout(peekTimerRef.current);
    },
    [],
  );

  const pickStageRefs = async () => {
    const res = await pickStudioUpload("all");
    if (res.items.length === 0) return;
    setStageRefs((prev) => {
      const seen = new Set(prev.map((x) => x.rel));
      return [...prev, ...res.items.filter((x) => !seen.has(x.rel))];
    });
  };

  /** 输入卡自己带的参考：只在这条对话里用，选中就贴在卡里。 */
  const [composerRefs, setComposerRefs] = useState<StudioUploadItem[]>([]);

  const pickComposerRefs = async () => {
    const res = await pickStudioUpload("all");
    if (res.items.length === 0) return;
    setComposerRefs((prev) => {
      const seen = new Set(prev.map((x) => x.rel));
      return [...prev, ...res.items.filter((x) => !seen.has(x.rel))].slice(0, 6);
    });
  };

  const removeComposerRef = (rel: string) => {
    setComposerRefs((prev) => prev.filter((r) => r.rel !== rel));
  };

  /**
   * 首页那排生成设置：模型、参考模式、单镜时长。
   *
   * 改一个就写进工作台：模型/时长进全局设定，参考模式进本集节点参数，
   * 回工作台看到的是同一份值，不会出现首页说 15 秒、出片却 5 秒。
   */
  const [v8RefMode, setV8RefMode] = useState("全能参考");
  const v8Gen: V8Gen = { model: videoModel, refMode: v8RefMode, duration: durationSec };
  const patchV8Gen = (patch: Partial<V8Gen>) => {
    if (patch.model !== undefined) setVideoModel(patch.model);
    if (patch.duration !== undefined) setDurationSec(patch.duration);
    if (patch.refMode !== undefined) {
      setV8RefMode(patch.refMode);
      setParam(spec.id, page.id, "ref", patch.refMode);
    }
  };

  /**
   * 切到某条对话时，把这一单用过的参考图摆回输入卡。
   *
   * 旧记录没存过 `refPaths`（或本身就无参考）就不动，别把手上刚选的那几张清掉。
   * 用 `filledJob` 记一下已经回填过哪一条，否则每次提交都会重新拉一次、把后来的修改抹掉。
   */
  const filledJob = useRef<string>("");
  useEffect(() => {
    const id = ui.openJobId ?? "";
    if (id === "" || filledJob.current === id) return;
    const refPaths = jobOf(id, ui)?.refPaths ?? [];
    filledJob.current = id;
    if (refPaths.length === 0) {
      // 旧记录没存过参考图：拿创作页上现在摊着的那几张项上，否则用户会以为图“消失”了。
      const staged = stageRefs.filter((r) => r.kind === "image");
      if (staged.length > 0) setComposerRefs(staged);
      return;
    }
    setComposerRefs(
      refPaths.map((rel) => ({
        rel,
        name: rel.slice(rel.lastIndexOf("/") + 1),
        kind: "image" as const,
        bytes: 0,
      })),
    );
  }, [ui]);

  /**
   * 出片：参数默认取创作页的设定，传了 `over` 就用传进来的
   * （对话页的输入卡改了模型/画幅/分辨率/时长，改的是那一单，不是把创作页设定偷走）。
   */
  const runDirectGenerate = async (
    prompt: string,
    over?: { model?: string; ratio?: string; res?: string; secs?: number },
    opts?: { shotId?: string; stay?: boolean; keepDraft?: boolean; refs?: readonly string[]; lastFrame?: string; threadId?: string },
  ) => {
    if (gen.status === "running") return;
    // 出图/出片是两条不同的接口，模型清单也不共用：这里定一次，下面全程用它。
    const kind: "image" | "video" = genMode === "图片生成" ? "image" : "video";
    const useModel = over?.model ?? (kind === "image" ? imageModel : videoModel);
    const useRatio = over?.ratio ?? ratio;
    const useRes = over?.res ?? resolution;
    const useSecs = over?.secs ?? durationSec;
    lastPrompt.current = prompt;
    const jobId = `stage-${Date.now().toString(36)}`;
    // 这一单归哪条会话：新写一句就是它自己（threadId 用这一版的 id，天然唯一）；
    // 「再生成一版」「重试」「在对话里重发」沿用上一版那条；
    // 分镜的一镜固定是 `shot:<id>`——同一镜跑多少次都只是同一条会话里的版本。
    const threadId = opts?.threadId ?? (opts?.shotId === undefined ? jobId : `shot:${opts.shotId}`);
    // 同一句话、同一套参数落在同一条会话里，就只该有一条在跑的记录。
    // 双击、回车的重复事件，以及「这版还在跑又点一次」，都在这里拦住。
    const submitKey = [threadId, kind, useModel, useRatio, useRes, String(useSecs), prompt.trim()].join("\u0000");
    const twin = jobsOfThread(threadId, ui).find(
      (j) =>
        j.status === "running" &&
        j.prompt.trim() === prompt.trim() &&
        j.kind === kind &&
        j.model === useModel &&
        j.ratio === useRatio &&
        j.res === useRes &&
        j.secs === useSecs,
    );
    if (twin !== undefined) {
      // 已经在跑了：把界面拉到那一版上，不再多排一单。
      if (opts?.stay !== true) openJob(twin.id);
      lastSubmit.current = { key: submitKey, at: Date.now() };
      return;
    }
    if (lastSubmit.current.key === submitKey && Date.now() - lastSubmit.current.at < RESUBMIT_GUARD_MS) {
      return;
    }
    lastSubmit.current = { key: submitKey, at: Date.now() };
    // 关键帧驱动时，参考图就是这一镜的首帧，不再叠角色卡：两张图抢主体，画面会崩。
    const imageRefs =
      opts?.refs !== undefined
        ? [...new Set(opts.refs)]
        : [
            ...new Set(
              [...stageRefs, ...composerRefs].filter((r) => r.kind === "image").map((r) => r.rel),
            ),
          ];
    setBeat({ jobId, stage: "排队", elapsedMs: 0 });
    setGen({
      status: "running",
      jobId,
      kind,
      model: useModel,
      ratio: useRatio,
      secs: useSecs,
      res: useRes,
      refs: imageRefs.length,
      startedAt: Date.now(),
    });
    // 先落一条记录再开跑：侧栏马上就有一条对话，中途关窗口也是「中断」而不是凭空消失。
    addJob({
      id: jobId,
      threadId,
      specId: spec.id,
      pageId: page.id,
      prompt,
      kind,
      model: useModel,
      ratio: useRatio,
      res: useRes,
      secs: useSecs,
      createdAt: Date.now(),
      status: "running",
      // 只有对话里发起的才算对话；短剧创作页 / 分镜页的留在自己的页面里看。
      // 老记录没有 inChat，所以新记录必须显式写布尔值，不能靠「不写」隐式表示不进对话。
      inChat: opts?.stay !== true,
      // 参考图跟着记录走：切回这条对话时输入卡要把它们重新摆出来。
      ...(imageRefs.length > 0 ? { refPaths: imageRefs } : {}),
    });
    // 分镜页点出来的生成属于某一镜：挂成这镜的 take，而不是又长出一镜。
    if (opts?.shotId !== undefined) attachTake(spec.id, page.id, opts.shotId, jobId);
    // 短剧页发起的生成留在分镜页看进度；创作页、对话页发起的还是进那条对话。
    if (opts?.stay !== true) openJob(jobId);
    const out = await studioGenerate({
      prompt,
      kind,
      model: useModel,
      // 图片没有时长这个参数：传下去只会让接口多一个莫名其妙的字段。
      ...(kind === "image" ? {} : { duration: useSecs }),
      aspectRatio: aspectOf(useRatio),
      resolution: resolutionParam(useRes),
      jobId,
      ...(imageRefs.length > 0 ? { refs: imageRefs, refMode: "全能参考" } : {}),
      ...(opts?.lastFrame === undefined || opts.lastFrame === "" ? {} : { lastFrame: opts.lastFrame }),
    });
    setBeat(null);
    if (out.canceled === true) {
      setGen({ status: "failed", canceled: true, error: "已停止" });
      patchJob(jobId, {
        status: "canceled",
        error: "已停止",
        ...(out.elapsedMs === undefined ? {} : { elapsedMs: out.elapsedMs }),
      });
      return;
    }
    if (!out.ok || out.relPath === undefined) {
      const error = out.error ?? "生成失败，已可转交 Agent 会话处理";
      setGen({ status: "failed", error });
      patchJob(jobId, {
        status: "failed",
        error,
        ...(out.elapsedMs === undefined ? {} : { elapsedMs: out.elapsedMs }),
      });
      return;
    }
    const relPath = out.relPath;
    const bytes = out.bytes;
    setGen({
      status: "done",
      relPath,
      ...(bytes === undefined ? {} : { bytes }),
      ...(out.elapsedMs === undefined ? {} : { elapsedMs: out.elapsedMs }),
    });
    patchJob(jobId, {
      status: "done",
      relPath,
      ...(bytes === undefined ? {} : { bytes }),
      ...(out.elapsedMs === undefined ? {} : { elapsedMs: out.elapsedMs }),
    });
    // 工作台拿剧本当 prompt：跑完不能把剧本正文当输入框清掉。
    if (opts?.keepDraft !== true) setDraft(spec.id, page.id, "");
  };

  /**
   * 工作台的动作。剧本拆镜、批量出片、导出都是真改数据或真调接口：
   * 拆出来的镜进同一份 shots，批量跑的是同一套生成通道，导出落的是真文件。
   */
  const v8SplitShots = (text: string, picked?: readonly ShotSeed[]): number => {
    const seeds = picked === undefined ? splitScript(text) : picked;
    if (seeds.length === 0) return 0;
    // 已经出过片的镜不能因为重新拆镜就丢，先拎出来再接新镜。
    const keep = shotsOf(spec.id, page.id).filter((s) => s.takes.length > 0);
    resetShots(spec.id, page.id);
    for (const s of keep) addShot(spec.id, page.id, s);
    for (const s of seeds) addShot(spec.id, page.id, s);
    return seeds.length;
  };

  const v8BatchStop = useRef(false);

  /** 顺序跑：一镜一条，跑完再下一镜，队里不堆并发请求。
   *
   * `keyframes` 打开时先给每镜出首帧（有 `change` 的再出尾帧），再拿首帧当参考出片：
   * 纯文字出片每镜都在重新想象画面，人物会悄悄变脸；有了首帧，镜头之间才接得上。
   */
  const v8BatchGenerate = async (
    items: readonly { id: string; prompt: string }[],
    opts?: { keyframes?: boolean },
  ) => {
    v8BatchStop.current = false;
    const shotOf = (id: string) => pageShots.find((s) => s.id === id);
    if (opts?.keyframes === true && items.length > 0) {
      const cardRefs = [
        ...new Set([...stageRefs, ...composerRefs].filter((r) => r.kind === "image").map((r) => r.rel)),
      ];
      const out = await drawStudioKeyframes({
        shots: items.map((it) => {
          const shot = shotOf(it.id);
          return {
            id: it.id,
            prompt: it.prompt,
            ...(shot?.change === undefined ? {} : { change: shot.change }),
            ...(shot?.firstRel === undefined ? {} : { firstRel: shot.firstRel }),
            ...(shot?.lastRel === undefined ? {} : { lastRel: shot.lastRel }),
          };
        }),
        ...(cardRefs.length > 0 ? { refs: cardRefs } : {}),
        aspectRatio: aspectOf(ratio),
        resolution: resolutionParam(resolution),
      });
      // 每出一张就落盘：中途停掉，已经出来的关键帧下次能直接用，不白花。
      for (const d of out.done) {
        updateShot(spec.id, page.id, d.id, {
          ...(d.firstRel === undefined ? {} : { firstRel: d.firstRel }),
          ...(d.lastRel === undefined ? {} : { lastRel: d.lastRel }),
        });
      }
    }
    for (const it of items) {
      if (v8BatchStop.current) break;
      const shot = shotOf(it.id);
      await runDirectGenerate(it.prompt, undefined, {
        stay: true,
        shotId: it.id,
        keepDraft: true,
        ...(shot?.firstRel === undefined ? {} : { refs: [shot.firstRel] }),
        ...(shot?.lastRel === undefined ? {} : { lastFrame: shot.lastRel }),
      });
    }
  };

  const v8ExportScript = (text: string) => {
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${spec.name === "" ? "剧本" : `${spec.name}-剧本`}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  /** 卡片上的「停止」：只是断请求，已经落盘的产物不动。 */
  const stopGenerate = async (jobId: string) => {
    await cancelStudioGenerate(jobId);
    // 本组件没有这一单的 gen（记录在跑）时没人帮我们改记录，自己落一个实话。
    if (gen.status !== "running" || gen.jobId !== jobId) patchJob(jobId, { status: "canceled", error: "已停止" });
  };

  // 画布节点：每个节点自己跑一次 provider job，用节点自己的参数（composer 上改）。
  const runCanvasNode = async (id: string) => {
    const node = canvasNodes.find((n) => n.id === id);
    const prompt = node?.prompt.trim() ?? "";
    if (prompt === "") {
      patchCanvasNode(id, { status: "failed", error: "先写清楚这一格要生成什么" });
      return;
    }
    const p = node?.params;
    // 图片节点的产物是图，模型也得是图片模型：两者混在一起只会在第一跳就被拒。
    const kind: "image" | "video" = node?.kind === "image" ? "image" : "video";
    const model = p?.model ?? (kind === "image" ? imageModel : videoModel);
    const useRatio = p?.ratio ?? ratio;
    const useRes = p?.res ?? resolution;
    const useSecs = p?.dur ?? durationSec;
    /**
     * 短剧画布上的格子挂着镜头：跑一次就是这一镜多一条 take，
     * 所以得建一条生成记录（扔进侧栏对话里），产物才能回到分镜页的 take 列。
     * 自由画布的格子没有镜头，就不建记录，别把对话列表刷满。
     */
    const shotId = node?.shotId;
    const jobId = shotId !== undefined ? `cv-${Date.now().toString(36)}` : undefined;
    patchCanvasNode(id, { status: "running", error: undefined });
    if (jobId !== undefined && shotId !== undefined) {
      addJob({
        id: jobId,
        // 画布格子挂的就是某一镜：同一镜跑多少次都只是同一条会话里的版本。
        threadId: `shot:${shotId}`,
        specId: spec.id,
        pageId: page.id,
        prompt,
        kind,
        model,
        ratio: useRatio,
        res: useRes,
        secs: useSecs,
        createdAt: Date.now(),
        status: "running",
        // 画布格子的产物在画布和分镜 take 里看，不进侧栏对话列表。
        inChat: false,
        ...(p !== undefined && p.refPaths.length > 0 ? { refPaths: [...p.refPaths] } : {}),
      });
      attachTake(spec.id, page.id, shotId, jobId);
    }
    const out = await studioGenerate({
      prompt,
      kind,
      model,
      ...(kind === "image" ? {} : { duration: useSecs }),
      aspectRatio: aspectOf(useRatio),
      resolution: resolutionParam(useRes),
      ...(p !== undefined && p.refPaths.length > 0 ? { refs: p.refPaths, refMode: p.ref } : {}),
      ...(jobId !== undefined ? { jobId } : {}),
    });
    if (!out.ok || out.relPath === undefined) {
      if (jobId !== undefined) patchJob(jobId, { status: "failed", error: out.error ?? "生成失败" });
      patchCanvasNode(id, { status: "failed", error: out.error ?? "生成失败" });
      return;
    }
    if (jobId !== undefined) patchJob(jobId, { status: "done", relPath: out.relPath });
    patchCanvasNode(id, { status: "done", relPath: out.relPath, error: undefined });
  };

  const applyPromptToStage = (text: string) => {
    setDraft(spec.id, page.id, text);
    setTopView("create");
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  };

  /**
   * 资产页的「作参考」：把这一条挂到舞台的参考位，再跳回创作页。
   * 图片/视频都进参考位（视频可当风格或首帧参考）；音频同理，模型不收的会自己报错。
   */
  const useAssetAsRef = (item: StudioAssetItem) => {
    setStageRefs((prev) =>
      prev.some((r) => r.rel === item.rel)
        ? prev
        : [...prev, { rel: item.rel, name: item.name, kind: item.kind, bytes: item.bytes }],
    );
    setTopView("create");
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const heroCopy =
    spec.id === "design-studio"
      ? {
          lead: "今天想设计一个",
          em: "什么样的视觉",
          sub: "一句描述、一张参考图，或者直接丢一段视频进来 —— Agent 先出方案，再逐版精修。",
        }
      : spec.id === "writing-studio"
        ? {
            lead: "今天想写一个",
            em: "什么样的故事",
            sub: "一句话、一段梗概，或者直接丢一篇参考进来 —— Agent 先搭结构，再逐段成文。",
          }
        : {
            lead: "今天想拍一个",
            em: "什么样的镜头",
            sub: "一句话、一段剧本，或直接丢参考视频进来 —— Agent 先拆分镜，再逐镜生成。",
          };

  /** 本页刚点的那一单：gen 对得上才算「我在跑」。 */
  const localRun =
    openedJob !== undefined && gen.status === "running" && gen.jobId === openedJob.id ? gen : undefined;
  /** 心跳说的正是这一单才作数。 */
  const liveBeat = beat !== null && beat.jobId === openedJob?.id ? beat : null;
  /**
   * 这条对话还在跑吗。要么本页的 gen 对得上，要么记录说 running 且这一单还有心跳。
   * 只凭记录说 running 不算数：应用重启后记录会一直挂着 running，卡片就永远停在「排队」。
   * createdAt 更不能当证据 —— 它就是「已等 0:00」的来源。
   */
  const jobAlive =
    localRun !== undefined || remoteAlive === true || (jobRunning && liveBeat !== null) || (jobRunning && remoteAlive === null);
  const runStartAt = localRun?.startedAt ?? openedJob?.createdAt ?? 0;
  /**
   * 记录说在跑，但本页没在跑（切过创作台/皮肤）：不问青红皁白就等心跳是不行的——
   * 心跳订阅刚重建时会断一拍，2 秒宽限不够，会把真在跑的单误标成「已中断」。
   * 所以直接问主进程：真在跑就继续画进度，不在跑了才落成中断。
   */
  useEffect(() => {
    if (openedJob === undefined || !jobRunning || localRun !== undefined) {
      setRemoteAlive(localRun !== undefined ? true : null);
      return;
    }
    const id = openedJob.id;
    setRemoteAlive(null);
    let stop = false;
    const check = async () => {
      const active = await studioActiveJobs();
      if (stop) return;
      const running = active.includes(id);
      setRemoteAlive(running);
      if (!running) patchJob(id, { status: "interrupted" });
    };
    void check();
    const timer = setInterval(() => void check(), 3000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [jobRunning, openedJob?.id, localRun !== undefined]);
  const runSecs = localRun?.secs ?? openedJob?.secs ?? 5;
  const runRes = localRun?.res ?? openedJob?.res ?? "";
  const runModel = localRun?.model ?? openedJob?.model ?? "";
  /** 计时以本地时钟为准：心跳没到、或主进程压根没推，秒数也不能卡在 0:00。 */
  const liveElapsed = jobAlive ? Math.max(liveBeat?.elapsedMs ?? 0, Date.now() - runStartAt) : 0;
  /** 阶段：心跳报过真实阶段就用它，没报过就按「刚开始 = 排队」说，绝不编百分比。 */
  const liveStage =
    liveBeat !== null && liveBeat.elapsedMs > 0
      ? liveBeat.stage
      : liveElapsed < 1500
        ? "排队"
        : isImageModel(runModel)
          ? "绘制中"
          : "渲染中";
  /** 进度条：按预估时长线性走，96% 封顶等真实结果（接口不吐步数）。 */
  const livePct = jobAlive
    ? Math.min(96, Math.round((liveElapsed / Math.max(1, estimateMs(runSecs, runRes, runModel))) * 100))
    : 0;
  const runEtaSec = Math.round(estimateMs(runSecs, runRes, runModel) / 1000);
  /** 幕布画幅：记录里的比例，解析不出来按 16:9。 */
  const [arW, arH] = ratioParts(openedJob?.ratio ?? "16:9");
  /** 这一屏现在该显什么：还在跑 / 有成品 / 没成品。失联的 running 归到「没成品」。 */
  const doneRelPath = openedJob !== undefined && openedJob.status === "done" ? openedJob.relPath : undefined;
  /** 幕布画幅：记录里的比例，解析不出来按 16:9。 */
  const curtainState: "running" | "done" | "failed" = jobAlive
    ? "running"
    : doneRelPath !== undefined
      ? "done"
      : "failed";
  /** 失败原因：只说真话，不编「已完成」。 */
  const failText =
    openedJob === undefined
      ? ""
      : openedJob.status === "running"
        ? "这条生成已不在运行（应用重启或任务已结束），没有产物。"
        : openedJob.status === "interrupted"
          ? "这次生成被中断了（窗口关掉或进程退出），没有产物。"
          : openedJob.status === "canceled"
            ? "已停止：请求断了，没有产物。"
            : (openedJob.error ?? "这次没有出片。");
  /** 状态行只放一句：原文（可能是整段 HTTP 400）留给 title，别挤成一行截断。 */
  const failBrief =
    failText.length > 80 ? `${failText.slice(0, 80).trimEnd()}…` : failText;
  /** 状态行：排队只报已等多久，渲染中才带上预估；百分比同理，96% 封顶等真结果。 */
  const stageText = liveStage.endsWith("中") ? liveStage : `${liveStage}中`;
  /** 对话里的「再生成一版」：提示词填回创作页，提交时还落回这条会话。 */
  const replay = (prompt: string, threadId?: string) => {
    setDraft(spec.id, page.id, prompt);
    pendingThread.current = threadId === undefined ? null : { threadId, prompt };
    closeJob();
  };

  return (
    <div className={`st-stage-wrap ${topView === "chat" ? "is-chat" : ""}`}>
      {topView === "chat" ? (
        openedJob !== undefined ? (
          <section className="st-view is-chat-view" data-job-chat={openedJob.id}>
            <div className="st-dp">
              <header className="st-dp-head">
                <button type="button" className="st-dp-back" onClick={() => closeJob()}>
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M10.8 4.8 5.4 12l5.4 7.2" />
                  </svg>
                  回创作台
                </button>
                <div className="st-dp-title">
                  <span className="st-dp-ht" title={openedJob.prompt}>
                    {openedJob.prompt === "" ? spec.name : openedJob.prompt}
                  </span>
                  <span className="st-dp-hsub">
                    {curtainState === "running" ? "生成中" : curtainState === "done" ? "已完成" : "生成失败"}
                  </span>
                </div>
                <div className="st-dp-pills">
                  {[modelLabel(openedJob.model === "" ? videoModel : openedJob.model), `${openedJob.secs > 0 ? openedJob.secs : durationSec}s`, openedJob.ratio, openedJob.res === "" ? resolution : openedJob.res].map((x) => (
                    <span key={x}>{x}</span>
                  ))}
                </div>
                <div className="st-dp-actions">
                  {doneRelPath !== undefined ? (
                    <button type="button" className="st-ghost-btn" onClick={() => setZoomRef(doneRelPath)}>
                      看大图
                    </button>
                  ) : null}
                  <button type="button" className="st-primary-btn" onClick={() => replay(openedJob.prompt, openedThread)}>
                    再生成一版
                  </button>
                </div>
              </header>

              <div className="st-dp-thread">
                <span className="st-dp-tlabel">
                  会话线程 <em>{pageThreads.length}</em>
                </span>
                <div className="st-dp-chips">
                  {pageThreads
                    .slice(0, 4)
                    .map((thread) => {
                      const j = thread.pick;
                      return (
                        <button
                          key={thread.id}
                          type="button"
                          className={`st-dp-chip${thread.id === openedThread ? " is-on" : ""}`}
                          onClick={() => openJob(j.id)}
                          title={thread.jobs.length > 1 ? `${j.prompt}（${thread.jobs.length} 版）` : j.prompt}
                        >
                          <span
                            className="st-dp-thumb"
                            style={j.relPath === undefined ? undefined : { backgroundImage: `url(${studioMediaUrl(j.relPath)})` }}
                          />
                          <span className="st-dp-txt">
                            <span className="st-dp-name">{j.prompt.trim().slice(0, 9) || "未命名"}</span>
                            <span className="st-dp-spec">
                              {thread.jobs.length > 1 ? `${thread.jobs.length} 版 · ` : ""}
                              {j.secs > 0 ? `${j.secs}s` : "—"} · {j.ratio}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  <button
                    type="button"
                    className="st-dp-add"
                    aria-label="新生成一条"
                    onClick={() => {
                      pendingThread.current = null;
                      closeJob();
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.92" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 5.4v13.2M5.4 12h13.2" />
                    </svg>
                  </button>
                </div>
                <span className="st-dp-tail">共 {jobsOfPage(spec.id, page.id, ui).length} 次生成</span>
              </div>

              <div className="st-dp-body">
                <div className="st-dp-stage">
                  <div className="st-dp-player" style={{ aspectRatio: `${arW} / ${arH}` }}>
                    <div className="st-dp-ptop">
                      <span className={`st-dp-tag${curtainState === "failed" ? " is-danger" : " is-accent"}`}>
                        {curtainState === "running" ? `${livePct}%` : curtainState === "done" ? "已出片" : "失败"}
                      </span>
                      <span className="st-dp-tag">{openedJob.ratio}</span>
                      <span className="st-dp-tag">{openedJob.res === "" ? resolution : openedJob.res}</span>
                      <span className="st-dp-tag">{openedJob.secs > 0 ? openedJob.secs : durationSec}s</span>
                      <span className="st-dp-spacer" />
                      {doneRelPath !== undefined ? (
                        <button type="button" className="st-dp-ic" title="看大图" aria-label="看大图" onClick={() => setZoomRef(doneRelPath)}>
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.07" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M9 4.4H4.4V9M15 4.4h4.6V9M19.6 15v4.6H15M9 19.6H4.4V15" />
                          </svg>
                        </button>
                      ) : null}
                      {curtainState === "running" ? (
                        <button type="button" className="st-dp-ic" title="停止" aria-label="停止" onClick={() => void stopGenerate(openedJob.id)}>
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <rect x="6.6" y="6.6" width="10.8" height="10.8" rx="2" />
                          </svg>
                        </button>
                      ) : null}
                      <button type="button" className="st-dp-ic" title="再生成一版" aria-label="再生成一版" onClick={() => replay(openedJob.prompt, openedThread)}>
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.07" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="5.4" cy="12" r="1.7" fill="currentColor" stroke="none" />
                          <circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none" />
                          <circle cx="18.6" cy="12" r="1.7" fill="currentColor" stroke="none" />
                        </svg>
                      </button>
                    </div>
                    {curtainState === "done" && doneRelPath !== undefined ? (
                      <div className="st-dp-media is-video">
                        <ResultPreview rel={doneRelPath} />
                      </div>
                    ) : curtainState === "failed" ? (
                      <div className="st-dp-media is-err">
                        <span className="st-dp-errbadge">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.07" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M12 8.2v5.4M12 17.1h.01" />
                            <path d="M10.6 4.2 2.9 17.6A1.9 1.9 0 0 0 4.6 20.5h14.8a1.9 1.9 0 0 0 1.7-2.9L13.4 4.2a1.9 1.9 0 0 0-3.3 0Z" />
                          </svg>
                        </span>
                        <span className="st-dp-errtitle">这一单没有出片</span>
                        <span className="st-dp-errdesc" title={failText}>
                          {failBrief}
                        </span>
                        <button type="button" className="st-ghost-btn" onClick={() => replay(openedJob.prompt, openedThread)}>
                          重试这条
                        </button>
                      </div>
                    ) : (
                      <div className="st-dp-media is-wait">
                        <span className="st-dp-errtitle">{livePct}%</span>
                        <span className="st-dp-errdesc">
                          {stageText} · 已等 {Math.round(liveElapsed / 1000)}s · 预计约 {runEtaSec}s
                        </span>
                      </div>
                    )}
                  </div>

                  {made.length > 0 ? (
                    <div className="st-dp-frames">
                      {made.slice(0, 4).map((m, i) => (
                        <div key={m.id} className="st-dp-frame">
                          <button
                            type="button"
                            className="st-dp-fthumb"
                            style={{ backgroundImage: `url(${studioMediaUrl(m.relPath)})` }}
                            onClick={() => setZoomRef(m.relPath)}
                            aria-label={`看第 ${i + 1} 个成品`}
                          />
                          <span className="st-dp-fmeta">
                            <b>{String(i + 1).padStart(2, "0")}</b>
                            {m.prompt.trim().slice(0, 10) || "未命名"}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  <div className="st-dp-composer">
                    <div className="st-dp-dctop">
                      <div className="st-dp-ref">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.87" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <rect x="3.4" y="5.4" width="17.2" height="13.2" rx="2.6" />
                          <path d="M3.4 15.6l4.6-4.2 3.4 3 3-2.6 6.2 5" />
                        </svg>
                      </div>
                      <div className="st-dp-dcmain">
                        <div className="st-dp-dctitle" title={openedJob.prompt}>
                          {openedJob.prompt.trim() === "" ? spec.name : openedJob.prompt}
                        </div>
                        <div className="st-dp-dcprompt">
                          {modelLabel(openedJob.model === "" ? videoModel : openedJob.model)} · {openedJob.ratio} ·{" "}
                          {openedJob.res === "" ? resolution : openedJob.res} · {openedJob.secs > 0 ? openedJob.secs : durationSec}s
                        </div>
                      </div>
                    </div>
                    <ComposerCard
                      key={openedJob.id}
                      initialPrompt={openedJob.prompt}
                      initialModel={openedJob.model === "" ? videoModel : openedJob.model}
                      initialRatio={aspectOf(openedJob.ratio) ?? ratio}
                      initialRes={openedJob.res === "" ? resolution : openedJob.res}
                      initialSecs={openedJob.secs > 0 ? openedJob.secs : durationSec}
                      kind={openedJob.kind ?? "video"}
                      busy={curtainState === "running"}
                      detailOpen={showDetail}
                      onToggleDetail={() => setShowDetail((v) => !v)}
                      onSend={(p) =>
                        void runDirectGenerate(p.prompt, p, { threadId: openedThread })
                      }
                      refs={composerRefs}
                      onPickRefs={() => void pickComposerRefs()}
                      onRemoveRef={removeComposerRef}
                    />
                  </div>
                </div>

                <aside className="st-dp-insp">
                  <div className="st-dp-card">
                    <span className="st-dp-ctitle">生成参数</span>
                    {[
                      ["模型", modelLabel(openedJob.model === "" ? videoModel : openedJob.model)],
                      ["比例", openedJob.ratio],
                      ["分辨率", openedJob.res === "" ? resolution : openedJob.res],
                      ["时长", `${openedJob.secs > 0 ? openedJob.secs : durationSec}s`],
                      ["类型", (openedJob.kind ?? "video") === "image" ? "图片" : "视频"],
                    ].map(([k, v]) => (
                      <span key={k} className="st-dp-row">
                        <span>{k}</span>
                        <b>{v}</b>
                      </span>
                    ))}
                  </div>

                  <div className="st-dp-card">
                    <span className="st-dp-ctitle">
                      版本 <em>{threadVersions.length}</em>
                    </span>
                    {threadVersions.slice(0, 2).map((j, i) => (
                        <button
                          key={j.id}
                          type="button"
                          className={`st-dp-ver${j.id === openedJob.id ? " is-on" : ""}`}
                          onClick={() => openJob(j.id)}
                        >
                          <span
                            className="st-dp-vthumb"
                            style={j.relPath === undefined ? undefined : { backgroundImage: `url(${studioMediaUrl(j.relPath)})` }}
                          />
                          <span className="st-dp-vbody">
                            <b>v{threadVersions.length - i}</b>
                            <em>
                              {(j.kind ?? "video") === "image" ? "图片" : `${j.secs}s`} · {j.ratio}
                            </em>
                          </span>
                        </button>
                      ))}
                  </div>

                  <div className="st-dp-card">
                    <span className="st-dp-ctitle">文件信息</span>
                    <span className="st-dp-row">
                      <span>任务</span>
                      <b title={openedJob.id}>{openedJob.id.slice(0, 10)}</b>
                    </span>
                    <span className="st-dp-row">
                      <span>状态</span>
                      <b className={curtainState === "failed" ? "is-danger" : undefined}>
                        {curtainState === "running" ? "生成中" : curtainState === "done" ? "已出片" : "失败"}
                      </b>
                    </span>
                    <span className="st-dp-row">
                      <span>所在页</span>
                      <b title={page.name}>{page.name}</b>
                    </span>
                  </div>

                  <div className="st-dp-iacts">
                    <button
                      type="button"
                      className="st-ghost-btn is-wide"
                      disabled={doneRelPath === undefined}
                      onClick={() => (doneRelPath === undefined ? undefined : setZoomRef(doneRelPath))}
                    >
                      看大图
                    </button>
                    <button type="button" className="st-ghost-btn is-wide" onClick={() => replay(openedJob.prompt, openedThread)}>
                      再生成一版
                    </button>
                  </div>
                </aside>
              </div>
            </div>
          </section>
        ) : (
        <section className="st-view is-chat-view">
          <div className="st-chat-view">
            <div className="st-chat-head">
              <button type="button" className="st-back-btn" onClick={() => setTopView("create")}>
                ‹ 回创作台
              </button>
              <span className="st-chat-title">
                {spec.name} · {genMode}
              </span>
              <button
                type="button"
                className={`st-carry-btn ${carry ? "is-on" : ""}`}
                onClick={() => setCarry(spec.id, page.id, !carry)}
              >
                {carry ? `设定已附带（${ratio} · ${resolution} · ${durationSec}s）` : "设定未附带"}
              </button>
              <button type="button" className="st-back-btn" onClick={props.onNewSession}>
                + 新会话
              </button>
            </div>
            <div className="st-chat-body">
              <StudioAgentStage
                session={props}
                jobs={jobsOfPage(spec.id, page.id, ui)}
                genMode={genMode}
                ratio={ratio}
                resolution={resolution}
                durationSec={durationSec}
                modelLabel={stageModelLabel}
                onSend={sendWithSettings}
              />
            </div>
          </div>
        </section>
        )
      ) : topView === "canvas" ? (
        <section className="st-view">
          <CanvasView
            onBackToCreate={() => setTopView("create")}
            nodes={canvasNodes}
            edges={canvasEdgesOf(ui)}
            onAddNode={({ kind, prompt, x, y, params }) => addCanvasNode({ kind, prompt, x, y, params })}
            onMoveNode={(id, x, y) => patchCanvasNode(id, { x, y })}
            onPromptNode={(id, prompt) => patchCanvasNode(id, { prompt })}
            onParamsNode={(id, patch) => {
              const cur = canvasNodes.find((n) => n.id === id);
              if (!cur) return;
              patchCanvasNode(id, { params: { ...cur.params, ...patch } });
            }}
            onRunNode={(id) => void runCanvasNode(id)}
            onRemoveNode={(id) => removeCanvasNode(id)}
            onLinkNodes={(from, to) => linkCanvasNodes(from, to)}
            onUnlinkNodes={(from, to) => unlinkCanvasNodes(from, to)}
            projectName={openCanvasDocOf(ui)?.name}
          />
        </section>
      ) : topView === "tools" ? (
        <section className="st-view">
          <ToolsView
            onUsePrompt={(text) => applyPromptToStage(text)}
            onNewWorkflow={() => {
              clearCanvas();
              setTopView("canvas");
            }}
          />
        </section>
      ) : topView === "explore" ? (
        <section className="st-view">
          <ExploreView onUsePrompt={(text) => applyPromptToStage(text)} />
        </section>
      ) : topView === "assets" ? (
        <section className="st-view">
          <AssetsView
            onUseAsRef={useAssetAsRef}
            onCreate={() => setTopView("create")}
            canvases={canvasDocsOf(ui)}
            onOpenCanvas={(id) => {
              loadCanvasDoc(id);
              setTopView("canvas");
            }}
            onNewCanvas={() => {
              clearCanvas();
              setTopView("canvas");
            }}
            onRemoveCanvas={(id) => removeCanvasDoc(id)}
            onRenameCanvas={(id, name) => renameCanvasDoc(id, name)}
          />
        </section>
      ) : topView === "tpl" ? (
        <section className="st-view">
          {activeTpl === "story" ? (
            v8Entered ? (
            <StudioV8Workbench
              projectName={openDrama?.name ?? spec.name}
              episodeTitle={`${openEps[openEpAt]?.name ?? "第 1 集"} · ${dramaShots.length} 镜`}
              episodes={openEpList}
              episodePageId={page.id}
              canRemoveEpisode={openEps.length > 1}
              onPickEpisode={(pid) => openPage(DRAMA_SPEC_ID, pid)}
              onAddEpisode={() => {
                if (openDrama !== null) addEpisode(openDrama.id);
              }}
              onRemoveEpisode={(pid) => {
                if (openDrama !== null) removeEpisode(openDrama.id, pid);
              }}
              ratio={ratio}
              resolution={resolution}
              fps={30}
              durationSec={durationSec}
              model={videoModel}
              genre={openDrama?.genre ?? ""}
              styleName={openDrama?.style ?? ""}
              onSpecChange={(patch) => {
                if (openDrama !== null) setDramaSpec(openDrama.id, patch);
              }}
              shots={dramaShots}
              scriptText={draft}
              onScriptChange={(text) => setDraft(spec.id, page.id, text)}
              onShotUpdate={(id, patch) => updateShot(spec.id, page.id, id, patch)}
              onShotAdd={(seed) => addShot(spec.id, page.id, seed)}
              onShotRemove={(id) => removeShot(spec.id, page.id, id)}
              onShotMove={(id, delta) => moveShot(spec.id, page.id, id, delta)}
              onSplitShots={(text) => v8SplitShots(text)}
              onBatchGenerate={(items, opts) => void v8BatchGenerate(items, opts)}
              onBatchStop={() => {
                v8BatchStop.current = true;
              }}
              onExportScript={(text) => v8ExportScript(text)}
              onModelChange={(m) => setVideoModel(m)}
              onResolutionChange={(r) => setResolution(r)}
              onGenerate={(prompt, shotId) =>
                void runDirectGenerate(prompt, undefined, {
                  stay: true,
                  keepDraft: true,
                  ...(shotId === undefined ? {} : { shotId }),
                })
              }
              onCanvasChange={(patch) => {
                if (patch.ratio !== undefined) setRatio(patch.ratio);
                if (patch.resolution !== undefined) setResolution(patch.resolution);
              }}
              onBack={() => setV8Entered(false)}
            />
            ) : (
              <StudioV8Home
                projects={dramaProjects}
                gen={v8Gen}
                onGen={patchV8Gen}
                refs={stageRefs}
                onPickRefs={() => void pickStageRefs()}
                onRemoveRef={(rel) => setStageRefs((prev) => prev.filter((r) => r.rel !== rel))}
                onStart={(payload) => {
                  patchV8Gen(payload.gen);
                  /* 每开一部就是一条新的短剧：名称取第一句，回头在首页认得出是哪部。 */
                  createDrama(dramaTitle(payload.prompt), payload.prompt);
                  setV8Entered(true);
                }}
                onOpenStudio={() => {
                  /* 去资产页选 / 去新建：进去的必须是短剧工作室里真实存在的一部。 */
                  if (dramaById(page.id, ui) === null) createDrama("未命名短剧", "");
                  setV8Entered(true);
                }}
                onOpenProject={(id) => {
                  /* 短剧是同一个工作室下的一页：点卡片先进它的第 1 集。 */
                  const d = dramaById(id, ui);
                  const first = d === null ? undefined : episodesOf(d)[0];
                  if (d !== null && first !== undefined) openPage(DRAMA_SPEC_ID, episodePage(d, first));
                  setV8Entered(true);
                }}
                onNewProject={() => {
                  createDrama("未命名短剧", "");
                  setV8Entered(true);
                }}
                onOpenTools={() => setV8Entered(true)}
                onOpenCanvas={() => {
                  openDramaCanvas(spec.id, page.id);
                  setV8Entered(false);
                  setTopView("canvas");
                }}
              />
            )
          ) : (
            <TplView
            tplKey={activeTpl}
            ratio={ratio}
            resolution={resolution}
            durationSec={durationSec}
            model={videoModel}
            projectName={openDrama?.name ?? spec.name}
            scriptText={draft}
            onScriptChange={(text) => setDraft(spec.id, page.id, text)}
            shots={dramaShots}
            refPaths={stageRefs.filter((r) => r.kind === "image").map((r) => r.rel)}
            onGenerateShot={(prompt, shotId) =>
              void runDirectGenerate(prompt, undefined, {
                stay: true,
                ...(shotId === undefined ? {} : { shotId }),
              })
            }
            onShotAdd={(seed) => addShot(spec.id, page.id, seed)}
            onShotRemove={(id) => removeShot(spec.id, page.id, id)}
            onShotMove={(id, delta) => moveShot(spec.id, page.id, id, delta)}
            onShotUpdate={(id, patch) => updateShot(spec.id, page.id, id, patch)}
            onShotPick={(shotId, jobId) => pickTake(spec.id, page.id, shotId, jobId)}
            onResetShots={() => resetShots(spec.id, page.id)}
            onOpenMedia={(rel) => setZoomRef(rel)}
            onBack={() => setTopView("create")}
          />
          )}
        </section>
      ) : (
        <section className="st-view is-create-view" data-view="create">
          <div className="st-stage st-home">
            <div className="st-home-hero">
              <h1>
                {heroCopy.lead}
                <em>{heroCopy.em}</em>？
              </h1>
              <p>{heroCopy.sub}</p>
            </div>

            <div className="st-mode-row">
              {[
                { key: "video", name: "视频生成", sub: "分镜 · 运镜 · 配乐", ic: "M2.6 4.6l3.8-1.6v10l-3.8-1.6zM8.4 6.2l4.4-2v7.6l-4.4-2z" },
                { key: "image", name: "图片生成", sub: "首帧 · 分镜板 · 封面", ic: "M2.2 3.4h11.6v9.2H2.2zM2.2 10l3.2-2.8 2.6 2.2 2.4-2 3.4 2.8" },
                { key: "agent", name: "Agent 模式", sub: "聊着做，自动串流程", ic: "M8 2.6l4.6 2.4v5.6L8 13.4l-4.6-2.8V5zM8 7.4v6" },
              ].map((m) => {
                const isAgent = m.key === "agent";
                const on = isAgent ? false : m.key === stageKind;
                return (
                  <button
                    key={m.key}
                    type="button"
                    className={`st-mode${on ? " is-on" : ""}`}
                    onClick={() => {
                      if (isAgent) {
                        setTopView("chat");
                        return;
                      }
                      setGenMode(m.key === "image" ? "图片生成" : "视频生成");
                    }}
                  >
                    <span className="st-mode-ic">
                      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                        <path d={m.ic} />
                      </svg>
                    </span>
                    <span className="st-mode-txt">
                      <b>{m.name}</b>
                      <i>{m.sub}</i>
                    </span>
                    {isAgent && <span className="st-mode-badge">新</span>}
                  </button>
                );
              })}
            </div>

            <div className={`st-comp-card is-home ${expanded ? "is-expanded" : ""}`}>
              <div className="st-comp-top">
                <button
                  type="button"
                  className={`st-ref-slot ${stageRefs.length > 0 ? "has-file" : ""}`}
                  onClick={() => void pickStageRefs()}
                  title={
                    stageRefs.length > 0
                      ? `已选 ${stageRefs.length} 个参考：${stageRefs.map((r) => r.name).join("、")}`
                      : "上传参考图 / 音视频 / 剧本"
                  }
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M8 3.2v9.6M3.2 8h9.6" strokeLinecap="round" />
                  </svg>
                  {stageRefs.length > 0 && <i className="st-ref-dot" />}
                </button>

                {/* 缩略图紧跟参考槽排在同一行：单开一行只会在右边留一大块空 */}
                {stageRefs.length > 0 ? (
                  <div className="st-ref-list">
                    {stageRefs.map((r) => (
                      <span key={r.rel} className="st-ref-item" title={r.rel}>
                        <button
                          type="button"
                          className="st-thumb-open"
                          title={r.name}
                          onPointerEnter={(e) => peekIn(r.rel, e.currentTarget)}
                          onPointerLeave={peekOut}
                          onClick={() => setZoomRef(r.rel)}
                        >
                          <RefThumb rel={r.rel} />
                        </button>
                        <button
                          type="button"
                          className="st-ref-x"
                          title="移除"
                          onClick={() => setStageRefs((prev) => prev.filter((x) => x.rel !== r.rel))}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}

                <div className={`st-comp-input ${filled ? "is-filled" : ""}`}>
                  <textarea
                    ref={textareaRef}
                    rows={2}
                    value={draft}
                    aria-label="创作描述"
                    onChange={(e) => setDraft(spec.id, page.id, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        sendStage();
                      }
                      if (e.key === "/" && draft === "") {
                        setOpenPop("skill");
                      }
                    }}
                  />
                  <div className="st-ph" aria-hidden="true">
                    输入想法、剧本或上传参考，支持 <kbd>/</kbd> 使用技能，<kbd>@</kbd> 添加主体，和 Agent 一起创作
                    <em className="st-ph-sub">拖入视频 / 图片 / 音频作为参考 · 最多 3 个</em>
                  </div>
                </div>

                <button
                  type="button"
                  className="st-comp-expand"
                  title={expanded ? "收起输入框" : "展开输入框"}
                  onClick={() => setExpanded((v) => !v)}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <path d="M9.5 3.5h3v3M6.5 12.5h-3v-3M12.5 3.5l-4 4M3.5 12.5l4-4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>
              <div className="st-comp-tools">
                <div className="st-comp-chips">
                <button
                  type="button"
                  className="st-tool-pill is-accent"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenPop((p) => (p === "type" ? null : "type"));
                  }}
                >
                  <span className="st-chip-ic">
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <circle cx="8" cy="8" r="2" />
                      <path d="M8 2.5v2M8 11.5v2M2.5 8h2M11.5 8h2M4.1 4.1l1.4 1.4M10.5 10.5l1.4 1.4M11.9 4.1l-1.4 1.4M5.5 10.5l-1.4 1.4" strokeLinecap="round" />
                    </svg>
                  </span>
                  {genMode}
                  <svg className="st-caret-svg" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M3 4.5l3 3 3-3" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>

                <button
                  type="button"
                  className={`st-model-chip ${openPop === "model" ? "is-on" : ""}`.trim()}
                  title="当前视频模型"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenPop((p) => (p === "model" ? null : "model"));
                  }}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <path d="M8 2.2l1.3 3.5 3.5 1.3-3.5 1.3L8 11.8 6.7 8.3 3.2 7l3.5-1.3Z" strokeLinejoin="round" />
                    <path d="M12.4 11.2l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5Z" strokeLinejoin="round" />
                  </svg>
                  {stageModelLabel}
                </button>

                <span className="st-tool-pill is-plain" title="全能参考：图 / 视频 / 音频混合作为参考">
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <rect x="2.4" y="2.4" width="4.2" height="4.2" rx="1.1" />
                    <rect x="9.4" y="2.4" width="4.2" height="4.2" rx="1.1" />
                    <rect x="2.4" y="9.4" width="4.2" height="4.2" rx="1.1" />
                    <path d="M11.5 9.2v5M9 11.7h5" strokeLinecap="round" />
                  </svg>
                  全能参考
                </span>

                <button
                  type="button"
                  className="st-tool-pill st-spec-pill"
                  title="比例 · 清晰度 · 时长 · 数量"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenPop((p) => (p === "settings" ? null : "settings"));
                  }}
                >
                  <b>{ratio}</b>
                  <i />
                  <b>{resolution}</b>
                  <i />
                  <b>{durationSec}s</b>
                  <i />
                  <b>{count}个</b>
                  <svg className="st-caret-svg" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M3 4.5l3 3 3-3" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>

                <button
                  type="button"
                  className="st-tool-pill"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenPop((p) => (p === "skill" ? null : "skill"));
                  }}
                >
                  <span className="st-chip-ic">
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M3 13l6.5-6.5M11 2.5l.6 1.9 1.9.6-1.9.6-.6 1.9-.6-1.9-1.9-.6 1.9-.6ZM5 2l.4 1.2L6.6 3.6 5.4 4 5 5.2 4.6 4 3.4 3.6 4.6 3.2Z" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                  技能
                </button>

                <button
                  type="button"
                  className="st-tool-pill"
                  title="插入 @主体"
                  onClick={() => applyPromptToStage(`${draft}@主角·阿岚 `)}
                >
                  @
                </button>

                </div>
                <div className="st-comp-acts">
                <button
                  type="button"
                  className={`st-send-btn ${filled ? "is-ready" : ""}`}
                  title="发送 (Enter)"
                  onClick={sendStage}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <path d="M8 12.5v-9M4.2 7.2 8 3.5l3.8 3.7" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                </div>
              </div>

              {openPop === "type" && (
                <PopType
                  current={genMode}
                  onSelect={(m) => {
                    setGenMode(m);
                    setOpenPop(null);
                  }}
                />
              )}
              {openPop === "skill" && (
                <PopSkill
                  onPickTpl={(tplKey) => {
                    setOpenPop(null);
                    openTpl(tplKey);
                  }}
                />
              )}
              {openPop === "model" && (
                <PopModel
                  kind={stageKind}
                  current={stageModel}
                  onSelect={(id) => {
                    // 两边的模型各记各的：切回出片时还是上次那个视频模型。
                    if (stageKind === "image") setImageModel(id);
                    else setVideoModel(id);
                    setOpenPop(null);
                  }}
                />
              )}
              {openPop === "settings" && (
                <PopSettings
                  ratio={ratio}
                  resolution={resolution}
                  durationSec={durationSec}
                  count={count}
                  timed={stageKind !== "image"}
                  {...(stageKind === "image" ? { resOptions: CARD_RES_IMAGE } : {})}
                  onRatio={setRatio}
                  onResolution={setResolution}
                  onDuration={setDurationSec}
                  onCount={setGenCount}
                />
              )}
            </div>

            <div className="st-idea-row">
              <span className="st-idea-label">灵感</span>
              {ideaList.map((idea) => (
                <button
                  key={idea}
                  type="button"
                  className="st-idea"
                  onClick={() => applyPromptToStage(idea)}
                  title={idea}
                >
                  {idea}
                </button>
              ))}
              <button
                type="button"
                className="st-idea st-idea--more"
                onClick={() => setIdeaSeed((n) => n + 1)}
              >
                换一批
              </button>
            </div>

            {/* 最近作品：有历史才摆，没历史就不占地方。四张缩略图，点开回到那一单。 */}
            {recent.length > 0 ? (
              <section className="st-works" aria-label="最近作品">
                <div className="st-works-head">
                  <span>最近作品</span>
                  <button type="button" onClick={() => setTopView("assets")}>
                    查看全部 →
                  </button>
                </div>
                <div className="st-works-grid">
                  {recent.map((job) => {
                    const rel = job.relPath ?? "";
                    const kind = rel === "" ? null : mediaKindOfRel(rel);
                    const url = rel === "" ? "" : studioMediaUrl(rel);
                    return (
                      <button
                        key={job.id}
                        type="button"
                        className="st-work"
                        title={job.prompt === "" ? "未命名作品" : job.prompt}
                        onPointerEnter={(e) => rel !== "" && peekIn(rel, e.currentTarget)}
                        onPointerLeave={peekOut}
                        onClick={() => openJob(job.id)}
                      >
                        <span className="st-work-thumb">
                          {kind === "image" ? (
                            <img src={url} alt="" loading="lazy" />
                          ) : kind === "video" ? (
                            <video src={url} muted preload="metadata" playsInline />
                          ) : (
                            <i className="st-work-ico" />
                          )}
                          <i className="st-work-badge">
                            {job.status === "running" ? "生成中" : job.kind === "image" ? "图" : `${job.secs}s`}
                          </i>
                        </span>
                        <span className="st-work-meta">
                          <span className="st-work-name">{job.prompt === "" ? "未命名作品" : job.prompt}</span>
                          <i className={`st-work-dot ${job.status === "running" ? "is-run" : "is-done"}`} />
                        </span>
                        <span className="st-work-sub">{shortTime(job.createdAt)}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : null}
          </div>
        </section>
      )}
      {/* 预览浮层挂在组件树里、portal 到 body，不受舞台滚动影响。 */}
      {zoomRef !== null ? <MediaLightbox rel={zoomRef} onClose={() => setZoomRef(null)} /> : null}
      {peekRef !== null
        ? createPortal(
            <div className="st-ref-peek" style={{ left: peekRef.x, top: peekRef.y }}>
              <MediaPeek rel={peekRef.rel} />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
