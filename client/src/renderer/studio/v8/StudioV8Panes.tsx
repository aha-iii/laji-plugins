/**
 * 工作台六屏里的五屏（设定 / 剧本 / 资产 / 生成 / 后期）。
 *
 * DOM 与类名照原型 index.html 3058–3538 行；数据一律取真实值：
 * 没有的资产、额度、评分不编，改成可见的空态，免得界面在骗人。
 */

import { useEffect, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { DramaShot, DramaShotState } from "../StudioSubViews";
import { V8_PICKS, V8_STYLES, V8_THUMBS } from "./studioV8HomeData";
import { VIDEO_MODELS, modelLabel } from "../studio-models";
import { shotRunPct } from "../StudioSubViews";
import { buildOutline, checkScript, optimizeScript, splitScript, type ShotSeed } from "./scriptOps";
import { V8SplitPreview } from "./StudioV8SplitPreview";
import { studioQueueSnapshot, pickStudioUpload, studioConcat } from "../../studio-bridge";
import { studioMediaUrl } from "../../../shared/studio-media-path";
import { shotSec } from "../format";

/** 资产页的四个页签。 */
export type AssetTab = "role" | "scene" | "prop" | "look";

/**
 * 一张资产卡。
 *
 * `rel` 是工作区相对路径（已落盘），没图就是空串；存路径不存 data URL，
 * 否则 localStorage 一下就塞满。
 *
 * `desc` 是人设/设定短述：剧本正文里写的是情节，不是每个人物的固定描述；
 * 资产卡这一份是要拿去拼出片 prompt 的，跟着人物走、每集共用。
 */
export type AssetCard = { id: string; name: string; rel: string; desc: string };

/** 四个页签各自的卡；提到工作台层，切步骤或刷新都不丢。 */
export type AssetBoard = Record<AssetTab, AssetCard[]>;

export const EMPTY_ASSET_BOARD: AssetBoard = { role: [], scene: [], prop: [], look: [] };

const STATE_TEXT: Record<DramaShotState, string> = {
  done: "已完成",
  ready: "待选",
  run: "生成中",
  wait: "待生成",
  fail: "失败",
};

type Common = {
  genre: string;
  styleName: string;
  ratio: string;
  resolution: string;
  model: string;
  fps: number;
  shots: readonly DramaShot[];
  scriptText: string;
  onScriptChange: (text: string) => void;
  onGenerate: (prompt: string, shotId?: string) => void;
  onSplitShots: (text: string, picked?: readonly ShotSeed[]) => number;
  onShotAdd: (seed?: { brief?: string; line?: string; size?: string; dur?: number }) => void;
  onShotUpdate: (id: string, patch: { brief?: string; line?: string; size?: string; dur?: number }) => void;
  onBatchGenerate: (
    items: readonly { id: string; prompt: string }[],
    opts?: { keyframes?: boolean },
  ) => void;
  onBatchStop: () => void;
  onExportScript: (text: string) => void;
  onModelChange?: (model: string) => void;
  onResolutionChange?: (resolution: string) => void;
  /** 动作完成后的反馈：每个按钮都要有回应 */
  say: (msg: string) => void;
  onGoStep: (step: "setup" | "script" | "assets" | "shots" | "gen" | "post") => void;
  /** 当前集名：脚本/成片里的「第 N 集」都写它，切了集跟着变 */
  episodeName: string;
  episodes: readonly { id: string; name: string; shots: number; done: number }[];
  episodePageId: string;
  onPickEpisode: (pageId: string) => void;
  onAddEpisode: () => void;
  /** 打开顶部 spec 弹层（题材 / 风格 / 画布）：设定屏的「更换」走同一条入口 */
  onOpenSpec?: (kind: "genre" | "style" | "canvas") => void;
  /** 角色 / 场景 / 道具 / 服装的卡：工作台持有，不放在面板 state 里 */
  assets: AssetBoard;
  onAssets: (updater: (prev: AssetBoard) => AssetBoard) => void;
};

function scriptStats(text: string) {
  const compact = text.replace(/\s+/g, "");
  const lines = text
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const dialog = lines.filter((l) => l.includes("：") || l.includes(":")).length;
  const scenes = (text.match(/场\s*\d+/g) ?? []).length;
  const longest = lines.reduce((max, l) => Math.max(max, l.length), 0);
  return { words: compact.length, lines: lines.length, dialog, scenes, longest };
}

export function formatSec(sec: number): string {
  if (sec <= 0) return "0s";
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m === 0 ? `${s}s` : `${m}:${String(s).padStart(2, "0")}`;
}

function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function download(name: string, body: string): void {
  const blob = new Blob([body], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function srtTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.round((sec - Math.floor(sec)) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

/** 按镜头时长累加出字幕表：真产物，能直接挂进剪辑软件。 */
function toSrt(shots: readonly DramaShot[]): string {
  const blocks: string[] = [];
  let t = 0;
  for (const s of shots) {
    const d = Number(s.dur) || 0;
    if (s.line !== "" && s.line.trim() !== "") {
      blocks.push(`${blocks.length + 1}\n${srtTime(t)} --> ${srtTime(t + d)}\n${s.line}\n`);
    }
    t += d;
  }
  return blocks.join("\n");
}

export function SetupPane(p: Common) {
  const stat = scriptStats(p.scriptText);
  const shotCount = p.shots.length;
  const totalSec = p.shots.reduce((sum, s) => sum + shotSec(s.dur), 0);
  const styleItem = V8_STYLES.find((s) => s.name === p.styleName);
  const [tab, setTab] = useState<"idea" | "body" | "outline">("body");
  const [idea, setIdea] = useState("");
  const [picksOpen, setPicksOpen] = useState(false);
  const [uploads, setUploads] = useState<readonly string[]>([]);
  const outline = buildOutline(p.scriptText);

  const writeOutline = () => {
    if (p.scriptText.trim() === "") {
      // 正文空的时候以前会塞一段固定占位剧本冒充「生成好了」，
      // 那既不是大纲也不是用户的字，去掉，直接告诉他缺什么。
      setTab("body");
      p.say("正文还是空的：先在剧本正文写第 1 场（谁 · 在哪 · 出了什么事）");
      return;
    }
    setTab("outline");
    p.say(outline.length === 0 ? "正文里还没分场，先用「场 N」开头" : `按正文分出 ${outline.length} 场`);
  };

  const firstEpisodeOnly = () => {
    const at = p.scriptText.search(/\n\s*第\s*2\s*集/);
    if (at < 0) {
      p.say("现在就只有一集，不用收");
      return;
    }
    const tail = p.scriptText.slice(at).replace(/\s/g, "").length;
    // 这是删字，且不可撤销：先问一句再动手。
    if (!window.confirm(`这会删掉第 2 集起的 ${tail} 字，删了没法撤销。继续？`)) return;
    p.onScriptChange(p.scriptText.slice(0, at).trim());
    p.say("已只留第 1 集，后面的内容删了");
  };

  /** 项目设定四行的「更换」：直接开顶部那三个弹层，不再让用户自己去找 chip */
  const specRow = (kind: "genre" | "style" | "canvas", label: string) => ({
    role: "button",
    tabIndex: 0,
    title: `点开换${label}`,
    onClick: () => {
      if (p.onOpenSpec === undefined) {
        p.say(`${label}这一版还不能在这里换`);
        return;
      }
      p.onOpenSpec(kind);
    },
    onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      (e.currentTarget as HTMLElement).click();
    },
  });

  return (
    <div className="v8-st-pane is-on" data-pane="setup">
      <div className="v8-su-wrap">
        <section className="v8-su-main">
          <div className="v8-su-bar">
            <div className="v8-sc-tabs">
              <button
                type="button"
                className={`v8-seg-mini${tab === "idea" ? " is-on" : ""}`}
                onClick={() => setTab("idea")}
              >
                创作想法
              </button>
              <button
                type="button"
                className={`v8-seg-mini${tab === "body" ? " is-on" : ""}`}
                onClick={() => setTab("body")}
              >
                剧本正文
              </button>
              <button
                type="button"
                className={`v8-seg-mini${tab === "outline" ? " is-on" : ""}`}
                onClick={() => setTab("outline")}
              >
                分集大纲
              </button>
            </div>
            <span className="v8-su-count">
              {stat.words.toLocaleString("en-US")} 字 · {stat.scenes} 场
            </span>
          </div>

          {tab === "idea" ? (
            <div className="v8-su-input">
              <div className="v8-su-scene">一句话想法</div>
              <textarea
                value={idea}
                onChange={(e) => setIdea(e.target.value)}
                placeholder="谁、在哪儿、出了什么事。写完点下面的按钮铺成场景。"
                spellCheck={false}
              />
              <div className="v8-su-cta">
                <button
                  type="button"
                  className="v8-primary-btn"
                  onClick={() => {
                    if (idea.trim() === "") {
                      p.say("先写一句话想法");
                      return;
                    }
                    const head = p.scriptText.trim() === "" ? "" : `${p.scriptText.replace(/\s+$/, "")}\n\n`;
                    p.onScriptChange(`${head}场 1 · 内景 · 日\n${idea.trim()}\n`);
                    setTab("body");
                    p.say("已把想法铺成第 1 场，接着写台词");
                  }}
                >
                  铺成第 1 场
                </button>
              </div>
            </div>
          ) : tab === "outline" ? (
            <div className="v8-su-input">
              <div className="v8-su-scene">按正文分出的场景</div>
              <div className="v8-sc-outline">
                {outline.length === 0 ? (
                  <p className="v8-sc-p v8-dim">正文还没有「场 N」行，先去剧本正文写两场。</p>
                ) : (
                  outline.map((row, i) => (
                    <div className="v8-sc-olrow" key={`su-o${i}`}>
                      <b>{row.scene}</b>
                      <span>{row.summary === "" ? "（空场）" : row.summary}</span>
                      <em>
                        {row.shots} 镜 · {row.chars} 字
                      </em>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
          <div className="v8-su-input">
            <div className="v8-su-scene">{p.episodeName} · 场 1</div>
            <textarea
              value={p.scriptText}
              onChange={(e) => p.onScriptChange(e.target.value)}
              placeholder="直接把剧本贴进来，或者先写一句想法：谁、在哪儿、出了什么事。"
              spellCheck={false}
            />
          </div>
          )}

          <div className="v8-su-outline">
            <div className="v8-su-ol-h">
              <span>分集大纲</span>
              <i>
                {shotCount} 镜 · 合计 {formatSec(totalSec)}
              </i>
            </div>
            <div className="v8-su-ol-grid">
              {shotCount === 0 ? (
                <button
                  type="button"
                  className="v8-su-ep"
                  onClick={() => {
                    writeOutline();
                  }}
                >
                  <i>01</i>
                  <b>待生成</b>
                  <span>还没有分集，先把正文写出来</span>
                  <em>0 镜</em>
                </button>
              ) : (
                <button
                  type="button"
                  className="v8-su-ep is-on"
                  onClick={() => p.onGoStep("script")}
                >
                  <i>01</i>
                  <b>{p.episodeName}</b>
                  <span>{p.shots[0]?.title ?? "本集"}</span>
                  <em>{shotCount} 镜</em>
                </button>
              )}
            </div>
          </div>

          <div className="v8-su-uploads">
            <span className="v8-su-up" style={{ backgroundImage: `url(${V8_THUMBS.wide})` }} />
            <span className="v8-su-up" style={{ backgroundImage: `url(${V8_THUMBS.purple})` }} />
            <span className="v8-su-up" style={{ backgroundImage: `url(${V8_THUMBS.pot})` }} />
            <label className="v8-su-up add">
              ＋
              <input
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  const picked = Array.from(e.currentTarget.files ?? []).map((f) => f.name);
                  if (picked.length === 0) return;
                  setUploads((v) => [...v, ...picked].slice(0, 8));
                  p.say(`已记下 ${picked.length} 个文件名：${picked.join("、")}`);
                  e.currentTarget.value = "";
                }}
              />
            </label>
            <span className="v8-su-up-tip">
              {uploads.length === 0
                ? "参考图 / 小说 / 旧剧本（还没接进生成，现在只记文件名）"
                : uploads.join("、")}
            </span>
          </div>

          <div className="v8-su-cta">
            <button type="button" className="v8-primary-btn" onClick={writeOutline} title="按正文里的「场 N」分场，不调模型">
              按正文分场
            </button>
            <button type="button" className="v8-ghost-btn" onClick={firstEpisodeOnly}>
              只写第 1 集
            </button>
            <span>
              当前 {shotCount} 镜 · {formatSec(totalSec)}
            </span>
          </div>
        </section>

        <aside className="v8-su-side">
          <section className="v8-su-box">
            <header className="v8-su-box-h">
              <h4>项目设定</h4>
              <span className="v8-su-box-badge">下游继承</span>
            </header>
            <div className="v8-su-box-body">
              <div className="v8-spec-item" {...specRow("genre", "题材")}>
                <span className="v8-spec-k">题材</span>
                <b className={`v8-spec-v${p.genre === "" ? " is-empty" : ""}`}>{p.genre}</b>
                <span className="v8-spec-chev" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m9 6 6 6-6 6" />
                  </svg>
                </span>
              </div>
              <div className="v8-spec-item" {...specRow("style", "风格")}>
                <span className="v8-spec-k">风格</span>
                <span
                  className="v8-spec-thumb"
                  style={{
                    backgroundImage: `url(${styleItem?.thumb ?? V8_THUMBS.purple})`,
                    ...(styleItem?.filter === undefined ? {} : { filter: styleItem.filter }),
                  }}
                  aria-hidden="true"
                />
                <b className={`v8-spec-v${p.styleName === "" ? " is-empty" : ""}`}>{p.styleName}</b>
                <span className="v8-spec-chev" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m9 6 6 6-6 6" />
                  </svg>
                </span>
              </div>
              <div className="v8-spec-item" {...specRow("canvas", "画布")}>
                <span className="v8-spec-k">画布</span>
                <b className="v8-spec-v">
                  {p.ratio}
                  <span className="v8-spec-dot">·</span>
                  {p.resolution}
                  <span className="v8-spec-dot">·</span>
                  {p.fps}fps
                </b>
                <span className="v8-spec-chev" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m9 6 6 6-6 6" />
                  </svg>
                </span>
              </div>
              <div
                className="v8-spec-item"
                role="button"
                tabIndex={0}
                title="去「生成」屏切换模型"
                onClick={() => {
                  p.onGoStep("gen");
                  p.say(`模型在「生成」屏的生成设置里切，现在是 ${modelLabel(p.model)}`);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  e.currentTarget.click();
                }}
              >
                <span className="v8-spec-k">模型</span>
                <b className="v8-spec-v">{modelLabel(p.model)}</b>
                <span className="v8-spec-chev" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m9 6 6 6-6 6" />
                  </svg>
                </span>
              </div>
              <div className="v8-spec-item is-static">
                <span className="v8-spec-k">篇幅</span>
                <b className="v8-spec-v">{shotCount} 镜</b>
                <span className="v8-spec-meta">{formatSec(totalSec)}</span>
              </div>
            </div>
          </section>

          <section className="v8-su-box">
            <header className="v8-su-box-h">
              <h4>选题库</h4>
              <button type="button" className="v8-su-box-more" onClick={() => setPicksOpen((v) => !v)}>
                {picksOpen ? "收起" : `全部 ${V8_PICKS.length}`}
              </button>
            </header>
            <div className="v8-su-box-body is-picks">
              {(picksOpen ? V8_PICKS : V8_PICKS.slice(0, 3)).map((pick) => (
                <button
                  key={pick.title}
                  type="button"
                  className="v8-pick"
                  onClick={() => {
                    const head = p.scriptText.trim() === "" ? "" : `${p.scriptText.replace(/\s+$/, "")}\n\n`;
                    p.onScriptChange(`${head}场 1 · 内景 · 日\n${pick.logline}\n`);
                    setTab("body");
                    p.say(`已把「${pick.title}」的开场写进正文`);
                  }}
                >
                  <span className="v8-pick-tn" style={{ backgroundImage: `url(${pick.thumb})` }} />
                  <span className="v8-pick-tx">
                    <b>{pick.title}</b>
                    <i>
                      {pick.cat}
                      <span className="v8-pick-sep">·</span>
                      {pick.tags[0]}
                    </i>
                  </span>
                  <span className="v8-pick-act">写进正文</span>
                </button>
              ))}
              {picksOpen ? null : (
                <button type="button" className="v8-pick-more" onClick={() => setPicksOpen(true)}>
                  还有 {V8_PICKS.length - 3} 个选题
                </button>
              )}
            </div>
          </section>

          <p className="v8-su-hint">
            <span className="v8-su-hint-i" aria-hidden="true">
              i
            </span>
            四个根定下来，资产、分镜、生成才有一致的口径。
          </p>
        </aside>
      </div>
    </div>
  );
}

type ScriptLine = { kind: "h1" | "h2" | "p"; text: string; who?: string };

/** 按原型正文层级拆段：第 X 集 → h1，场次行 → h2，其余正文 p。 */
export function parseScript(text: string): ScriptLine[] {
  const out: ScriptLine[] = [];
  for (const raw of text.split(/\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    if (/^第\s*\S{1,4}\s*[集章]/.test(line)) {
      out.push({ kind: "h1", text: line });
      continue;
    }
    if (/^场\s*\d|^(内|外)景|^【/.test(line) && line.length <= 24) {
      out.push({ kind: "h2", text: line });
      continue;
    }
    const m = /^([^\s：:，,。]{1,6})[：:]\s*(.+)$/.exec(line);
    if (m?.[1] !== undefined && m[2] !== undefined) {
      out.push({ kind: "p", text: m[2], who: m[1] });
      continue;
    }
    out.push({ kind: "p", text: line });
  }
  return out;
}

export function ScriptPane(p: Common) {
  const stat = scriptStats(p.scriptText);
  const dialogRate = stat.lines === 0 ? 0 : Math.round((stat.dialog / stat.lines) * 100);
  const avgLen = stat.lines === 0 ? 0 : Math.round(stat.words / stat.lines);
  const lines = parseScript(p.scriptText);
  const [editing, setEditing] = useState(false);
  const [docTab, setDocTab] = useState<"setup" | "outline" | "script">("script");
  const [checked, setChecked] = useState(false);
  const [preview, setPreview] = useState<readonly ShotSeed[] | null>(null);
  const outline = buildOutline(p.scriptText);
  const issues = checked ? checkScript(p.scriptText) : [];

  const split = () => {
    const seeds = splitScript(p.scriptText);
    if (seeds.length === 0) {
      p.say("正文里没有可拆的句子，先写一两句台词");
      return;
    }
    setPreview(seeds);
  };

  const optimize = () => {
    const out = optimizeScript(p.scriptText);
    if (out.changed === 0) {
      p.say("没找到要改的地方：长段和冒号都已经规范");
      return;
    }
    p.onScriptChange(out.text);
    p.say(`已改 ${out.changed} 处：长段拆行、冒号统一、长台词断开`);
  };

  const newEpisode = () => {
    p.onAddEpisode();
    p.say("已再排一集，正文和分镜各管各的");
  };

  return (
    <div className="v8-st-pane is-on" data-pane="script">
      <div className="v8-sc-wrap">
        <aside className="v8-sc-side">
          <div className="v8-st-side-head">
            <span>分集</span>
            <button type="button" className="v8-ghost-add" title="新建一集" onClick={newEpisode}>
              ＋
            </button>
          </div>
          {p.episodes.map((ep) => (
            <button
              key={ep.id}
              type="button"
              className={`v8-ep${ep.id === p.episodePageId ? " is-on" : ""}`}
              onClick={() => p.onPickEpisode(ep.id)}
            >
              <b>{ep.name}</b>
              <span>{ep.shots} 镜</span>
              <i>{ep.shots === 0 ? "还没拆分镜" : `${ep.done} 已出片`}</i>
            </button>
          ))}
          <button type="button" className="v8-ep v8-ep-add" onClick={newEpisode}>
            ＋ 新建一集
          </button>
          <div className="v8-sc-meta">
            <div>
              <label>题材</label>
              <b>{p.genre}</b>
            </div>
            <div>
              <label>画风</label>
              <b>{p.styleName}</b>
            </div>
            <div>
              <label>总时长</label>
              <b>{formatSec(p.shots.reduce((s, x) => s + shotSec(x.dur), 0))}</b>
            </div>
            <div>
              <label>镜头数</label>
              <b>{p.shots.length} 镜</b>
            </div>
          </div>
        </aside>

        <section className="v8-sc-doc">
          <div className="v8-sc-bar">
            <div className="v8-sc-tabs">
              <button
                type="button"
                className={`v8-seg-mini${docTab === "setup" ? " is-on" : ""}`}
                onClick={() => setDocTab("setup")}
              >
                故事设定
              </button>
              <button
                type="button"
                className={`v8-seg-mini${docTab === "outline" ? " is-on" : ""}`}
                onClick={() => setDocTab("outline")}
              >
                分集大纲
              </button>
              <button
                type="button"
                className={`v8-seg-mini${docTab === "script" ? " is-on" : ""}`}
                onClick={() => setDocTab("script")}
              >
                剧本正文
              </button>
            </div>
            <div className="v8-sc-bar-r">
              <span>
                {stat.words.toLocaleString("en-US")} 字 · {stat.lines} 段
              </span>
              <button
                type="button"
                className="v8-ghost-btn"
                onClick={() => {
                  p.onExportScript(p.scriptText);
                  p.say("剧本已导出为 .md，在下载目录里");
                }}
              >
                导出
              </button>
              <button type="button" className="v8-primary-btn" onClick={split}>
                预览拆分镜
              </button>
            </div>
          </div>
          <div className="v8-sc-paper">
            <div className="v8-sc-inner">
              {docTab === "outline" ? (
                <div className="v8-sc-outline">
                  {outline.length === 0 ? (
                    <p className="v8-sc-p v8-dim">正文本还是空的，写一场就会出现在这里。</p>
                  ) : (
                    outline.map((row, i) => (
                      <div className="v8-sc-olrow" key={`o${i}`}>
                        <b>{row.scene}</b>
                        <span>{row.summary === "" ? "（空场）" : row.summary}</span>
                        <em>
                          {row.shots} 镜 · {row.chars} 字
                        </em>
                      </div>
                    ))
                  )}
                  <button type="button" className="v8-ghost-btn" onClick={() => setDocTab("script")}>
                    回到正文
                  </button>
                </div>
              ) : docTab === "setup" ? (
                <div className="v8-sc-outline">
                  <div className="v8-sc-olrow">
                    <b>题材</b>
                    <span>{p.genre === "" ? "未选" : p.genre}</span>
                    <em />
                  </div>
                  <div className="v8-sc-olrow">
                    <b>画风</b>
                    <span>{p.styleName === "" ? "未选" : p.styleName}</span>
                    <em />
                  </div>
                  <div className="v8-sc-olrow">
                    <b>画布</b>
                    <span>
                      {p.ratio} · {p.resolution} · {p.fps}fps
                    </span>
                    <em />
                  </div>
                  <div className="v8-sc-olrow">
                    <b>一句话</b>
                    <span>
                      {p.scriptText.trim() === ""
                        ? "还没写"
                        : p.scriptText.trim().split(/\n/)[0]?.slice(0, 60)}
                    </span>
                    <em />
                  </div>
                  <button type="button" className="v8-ghost-btn" onClick={() => p.onGoStep("setup")}>
                    去改设定
                  </button>
                </div>
              ) : editing ? (
                <textarea
                  className="v8-sc-paper-edit"
                  value={p.scriptText}
                  onChange={(e) => p.onScriptChange(e.target.value)}
                  onBlur={() => setEditing(false)}
                  placeholder="第一集正文…"
                  spellCheck={false}
                />
              ) : (
                <div
                  className="v8-sc-read"
                  role="textbox"
                  aria-readonly="false"
                  tabIndex={0}
                  onClick={() => setEditing(true)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") setEditing(true);
                  }}
                >
                  {lines.length === 0 ? (
                    <p className="v8-sc-p v8-dim">
                      还没有正文。先在设定里写一句话，或者直接点这里手写第一场。
                    </p>
                  ) : (
                    lines.map((line, i) =>
                      line.kind === "h1" ? (
                        <div className="v8-sc-h1" key={`l${i}`}>
                          {line.text}
                        </div>
                      ) : line.kind === "h2" ? (
                        <div className="v8-sc-h2" key={`l${i}`}>
                          {line.text}
                        </div>
                      ) : (
                        <p className="v8-sc-p" key={`l${i}`}>
                          {line.who === undefined ? null : <b>{line.who}</b>}
                          {line.text}
                        </p>
                      ),
                    )
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        <aside className="v8-sc-doc-side">
          <div className="v8-sd-head">
            <b>剧本体检</b>
            <span className="v8-ins-badge">{p.shots.length > 0 ? "可直接拆分镜" : "还没拆分镜"}</span>
          </div>
          <div className="v8-sd-score">
            <b>{stat.words}</b>
            <span>字</span>
          </div>
          <div className="v8-sd-bar">
            <label>
              段落<i>{stat.lines}</i>
            </label>
            <div>
              <em style={{ width: `${Math.min(100, stat.lines)}%` }} />
            </div>
          </div>
          <div className="v8-sd-bar">
            <label>
              台词占比<i>{dialogRate}</i>
            </label>
            <div>
              <em style={{ width: `${dialogRate}%` }} />
            </div>
          </div>
          <div className="v8-sd-bar">
            <label>
              场次<i>{stat.scenes}</i>
            </label>
            <div>
              <em style={{ width: `${Math.min(100, stat.scenes * 20)}%` }} />
            </div>
          </div>
          <div className="v8-sd-bar">
            <label>
              平均句长<i>{avgLen}</i>
            </label>
            <div>
              <em className={stat.longest > 40 ? "warn" : undefined} style={{ width: `${Math.min(100, avgLen * 2)}%` }} />
            </div>
          </div>
          <div className="v8-sd-tips">
            {checked
              ? issues.map((it, i) => (
                  <div className={`v8-sd-tip${it.level === "warn" ? " is-warn" : ""}`} key={`c${i}`}>
                    <b>{it.title}</b>
                    <span>{it.hint}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(true);
                        setDocTab("script");
                        p.say(it.at === undefined ? "直接改正文就行" : `在第 ${(it.at ?? 0) + 1} 行，已切到编辑`);
                      }}
                    >
                      改
                    </button>
                  </div>
                ))
              : null}
            {stat.longest > 40 ? (
              <div className="v8-sd-tip is-warn">
                <b>最长一段 {stat.longest} 字</b>
                <span>单段超过 40 字，拆两镜更好剪</span>
                <button
                  type="button"
                  onClick={() => {
                    setDocTab("script");
                    setEditing(true);
                    p.say(`最长那段有 ${stat.longest} 字，已切到编辑`);
                  }}
                >
                  查
                </button>
              </div>
            ) : null}
            {stat.dialog === 0 ? (
              <div className="v8-sd-tip">
                <b>还没有台词</b>
                <span>加一句对白，分镜才有可切的正反打</span>
                <button
                  type="button"
                  onClick={() => {
                    p.onScriptChange(`${p.scriptText.replace(/\s+$/, "")}\n\n主角：这一句我想了很久。`);
                    setDocTab("script");
                    p.say("已插入一句示例台词，改成你要说的");
                  }}
                >
                  插入
                </button>
              </div>
            ) : null}
            {stat.scenes < 2 ? (
              <div className="v8-sd-tip">
                <b>只有 {stat.scenes} 个场</b>
                <span>多点场景切换，节奏更稳</span>
                <button
                  type="button"
                  onClick={() => {
                    p.onScriptChange(`${p.scriptText.replace(/\s+$/, "")}\n\n场 2 · 外景 · 夜\n`);
                    setDocTab("script");
                    p.say("已加第二场的场次行");
                  }}
                >
                  建议
                </button>
              </div>
            ) : null}
          </div>
          <div className="v8-sd-stats">
            <div>
              <b>{stat.dialog}</b>
              <span>台词句数</span>
            </div>
            <div>
              <b>{avgLen}</b>
              <span>平均字数</span>
            </div>
            <div>
              <b>{stat.scenes}</b>
              <span>场次</span>
            </div>
            <div>
              <b>{p.shots.length}</b>
              <span>已拆镜</span>
            </div>
          </div>
          <div className="v8-sd-actions">
            <button type="button" className="v8-ghost-btn" onClick={() => setChecked(true)}>
              {checked ? "重新体检" : "台词体检"}
            </button>
            <button type="button" className="v8-primary-btn" onClick={optimize}>
              一键优化
            </button>
          </div>
        </aside>
      </div>
      {preview === null ? null : (
        <V8SplitPreview
          seeds={preview}
          onClose={() => setPreview(null)}
          onApply={(picked) => {
            setPreview(null);
            const n = p.onSplitShots(p.scriptText, picked);
            p.say(`已拆出 ${n} 镜，去分镜屏看`);
            p.onGoStep("shots");
          }}
        />
      )}
    </div>
  );
}

export function AssetsPane(p: Common) {
  const [tab, setTab] = useState<AssetTab>("role");
  const [busy, setBusy] = useState(false);
  /** 正在改人设的那张卡：点人设才展开输入框，平时是两行摘要，卡片不会被输入框撞乱 */
  const [editing, setEditing] = useState<string | null>(null);
  const TABS: readonly { key: AssetTab; label: string; hint: string; descHint: string }[] = [
    { key: "role", label: "角色", hint: "本集出片都用这几张脸", descHint: "人设：年龄、长相、气质、口头禪" },
    { key: "scene", label: "场景", hint: "同一场景的镜头共用一套光照与色调", descHint: "场景：地点、时间、天气、光" },
    { key: "prop", label: "道具", hint: "关键道具锁材质，避免每镜重画", descHint: "道具：材质、尺寸、用途" },
    { key: "look", label: "服装 · 音色", hint: "同一角色的服装与声线按集锁定", descHint: "服装 / 音色：款式、颜色、声线" },
  ];
  const cur = TABS.find((t) => t.key === tab) ?? { key: tab, label: "角色", hint: "", descHint: "" };
  const list = p.assets[tab] ?? [];

  const write = (next: AssetCard[]) => {
    p.onAssets((prev) => ({ ...prev, [tab]: next }));
  };

  /** 建卡：不给图就是一张空卡，给了几张就连人带图一起建。 */
  const addCards = (picked: readonly { rel: string; name: string }[] = []) => {
    const base = list.length;
    const stamp = Date.now();
    const made: AssetCard[] =
      picked.length === 0
        ? [{ id: `a${stamp}`, name: `${cur.label} ${base + 1}`, rel: "", desc: "" }]
        : picked.map((it, k) => ({
            id: `a${stamp}${k}`,
            // 文件名去掉扩展名当默认卡名：比「角色 3」好认，想改直接在卡上改。
            name: it.name.replace(/\.[^.]+$/, "") || `${cur.label} ${base + k + 1}`,
            rel: it.rel,
            desc: "",
          }));
    write([...list, ...made]);
    p.say(
      made.length === 1 && made[0]!.rel === ""
        ? `已建「${made[0]!.name}」，点缩略图放一张定妆图`
        : `已建 ${made.length} 张${cur.label}卡`,
    );
  };

  /** 选本地文件：选中的会复制进工作区 `素材/`，卡里存相对路径。 */
  const pickImages = async (targetId?: string) => {
    setBusy(true);
    const res = await pickStudioUpload("image");
    setBusy(false);
    if (res.canceled) return;
    if (res.items.length === 0) {
      const err = res.failed[0]?.error;
      p.say(err === undefined ? "没读到图片" : `没读成：${err}`);
      return;
    }
    if (targetId === undefined) {
      addCards(res.items.map((it) => ({ rel: it.rel, name: it.name })));
      return;
    }
    write(list.map((c) => (c.id === targetId ? { ...c, rel: res.items[0]!.rel } : c)));
    p.say(`「${res.items[0]!.name}」已放上这张${cur.label}卡`);
  };

  const removeCard = (id: string) => {
    const card = list.find((c) => c.id === id);
    write(list.filter((c) => c.id !== id));
    p.say(card === undefined ? "已删" : `已删「${card.name}」`);
  };

  return (
    <div className="v8-st-pane is-on" data-pane="assets">
      <div className="v8-as-wrap">
        <div className="v8-as-head">
          <div className="v8-as-tabs">
            {TABS.map((t) => (
              <button
                type="button"
                key={t.key}
                className={`v8-seg-mini${tab === t.key ? " is-on" : ""}`}
                onClick={() => setTab(t.key)}
              >
                {t.label} {p.assets[t.key]?.length ?? 0}
              </button>
            ))}
          </div>
          <div className="v8-as-head-r">
            <span className="v8-as-hint">{cur.hint}</span>
            <button type="button" className="v8-ghost-btn" disabled={busy} onClick={() => void pickImages()}>
              {busy ? "选择中…" : "导入图片"}
            </button>
            <button
              type="button"
              className="v8-primary-btn"
              onClick={() => {
                const todo = p.shots.filter((s) => s.state !== "done" && s.state !== "run");
                if (todo.length === 0) {
                  p.say("没有待生成的镜头，去分镜屏加几镜");
                  return;
                }
                p.onBatchGenerate(todo.map((s) => ({ id: s.id, prompt: s.brief })));
                p.onGoStep("gen");
                p.say(`已把 ${todo.length} 镜交进队列`);
              }}
            >
              整组生成
            </button>
          </div>
        </div>

        {busy ? <div className="v8-as-busy">正在把图片复制进工作区…</div> : null}

        <div className="v8-as-grid">
          {list.map((card) => (
            <article className={`v8-ch-card${editing === card.id ? " is-edit" : ""}`} key={card.id}>
              <button
                type="button"
                className={`v8-ch-th${card.rel === "" ? " is-empty" : ""}`}
                title={card.rel === "" ? `给「${card.name}」放一张定妆图` : "换一张图"}
                onClick={() => void pickImages(card.id)}
                style={card.rel === "" ? undefined : { backgroundImage: `url(${studioMediaUrl(card.rel)})` }}
              >
                {card.rel === "" ? (
                  <span className="v8-ch-th-add">＋ 放一张图</span>
                ) : (
                  <span className="v8-ch-th-swap">换一张</span>
                )}
              </button>
              <div className="v8-ch-meta">
                <input
                  className="v8-ch-name"
                  value={card.name}
                  placeholder="名字"
                  onChange={(e) => {
                    const v = e.currentTarget.value;
                    write(list.map((c) => (c.id === card.id ? { ...c, name: v } : c)));
                  }}
                />
                {editing === card.id ? (
                  <textarea
                    className="v8-ch-desc"
                    value={card.desc}
                    autoFocus
                    rows={3}
                    placeholder={cur.descHint}
                    onBlur={() => setEditing(null)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setEditing(null);
                    }}
                    onChange={(e) => {
                      const v = e.currentTarget.value;
                      write(list.map((c) => (c.id === card.id ? { ...c, desc: v } : c)));
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className={`v8-ch-desc-view${card.desc.trim() === "" ? " is-empty" : ""}`}
                    title="点一下写人设"
                    onClick={() => setEditing(card.id)}
                  >
                    {card.desc.trim() === "" ? `＋ ${cur.descHint}` : card.desc}
                  </button>
                )}
              </div>
              <button type="button" className="v8-ch-del" title={`删掉「${card.name}」`} onClick={() => removeCard(card.id)}>
                ×
              </button>
            </article>
          ))}
          <article
            className="v8-ch-card v8-ch-empty"
            role="button"
            tabIndex={0}
            onClick={() => addCards()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") addCards();
            }}
          >
            <span className="v8-ch-empty-ic">＋</span>
            <b>新建{cur.label}</b>
            <i>名字 · 人设 · 一张图</i>
          </article>
        </div>
      </div>
    </div>
  );
}

export function GenPane(p: Common) {
  /** 镜在跑的时候才起心跳：绿幕上的百分比靠它走 */
  const [nowMs, setNowMs] = useState(() => Date.now());
  const runningCount = p.shots.filter((s) => s.state === "run").length;
  useEffect(() => {
    if (runningCount === 0) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 700);
    return () => window.clearInterval(id);
  }, [runningCount]);
  const done = p.shots.filter((s) => s.state === "done").length;
  const running = p.shots.filter((s) => s.state === "run").length;
  const pending = p.shots.length - done - running;
  const [lockOn, setLockOn] = useState(true);
  // 「存为模板」存在 localStorage 里，这里真把它读回来套上——不读就等于只存不用。
  useEffect(() => {
    type SavedPreset = { model?: unknown; resolution?: unknown; lockOn?: unknown };
    let saved: SavedPreset | null = null;
    try {
      const raw = localStorage.getItem("v8.gen.preset");
      saved = raw === null ? null : (JSON.parse(raw) as SavedPreset);
    } catch {
      saved = null;
    }
    if (saved === null) return;
    if (typeof saved.lockOn === "boolean") setLockOn(saved.lockOn);
    if (typeof saved.model === "string" && saved.model !== p.model) p.onModelChange?.(saved.model);
    if (typeof saved.resolution === "string" && saved.resolution !== p.resolution) {
      p.onResolutionChange?.(saved.resolution);
    }
    // 只在进来时套一次，之后不抢人手改的值。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 队列心跳：前面还排着几个、约多久轮到。本地出片动辄几分钟，不给个数就是个不动的圈。
  const [queue, setQueue] = useState<{ ahead: number; etaMs: number | null }>({ ahead: 0, etaMs: null });
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const snap = await studioQueueSnapshot();
      if (!alive) return;
      setQueue({ ahead: snap.queued.length + (snap.running === undefined ? 0 : 1), etaMs: snap.etaMs });
    };
    void tick();
    const timer = setInterval(() => void tick(), 4000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  const [picked, setPicked] = useState<readonly string[] | null>(null);
  const [onlyPending, setOnlyPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const failed = p.shots.filter((s) => s.state === "fail");
  const pendingIds = p.shots.filter((s) => s.state !== "done" && s.state !== "run").map((s) => s.id);
  const chosen = picked ?? pendingIds;
  const toggle = (id: string) =>
    setPicked((cur) => {
      const base = cur ?? pendingIds;
      return base.includes(id) ? base.filter((v) => v !== id) : [...base, id];
    });
  const visible = onlyPending ? p.shots.filter((s) => s.state !== "done" && s.state !== "run") : p.shots;
  const chosenShots = p.shots.filter((s) => chosen.includes(s.id) && s.state !== "done" && s.state !== "run");
  // 有首帧就亮首帧：这一镜已经有定点画面了，比拿上一镜的成片当参考准得多。
  const reference =
    chosenShots.find((s) => s.firstRel !== undefined)?.firstRel ??
    p.shots.find((s) => s.firstRel !== undefined)?.firstRel ??
    p.shots.find((s) => s.relPath !== undefined)?.relPath;
  const runShot = p.shots.find((s) => s.state === "run");
  const doneShots = p.shots.filter((s) => s.state === "done").slice(0, 4);
  const selected = chosenShots.length;
  const selectedSec = chosenShots.reduce((sum, s) => sum + shotSec(s.dur), 0);

  const startBatch = () => {
    if (chosenShots.length === 0) {
      p.say("先勾几镜；全选会自动避开已出片的");
      return;
    }
    setBusy(true);
    p.onBatchGenerate(
      chosenShots.map((s) => ({
        id: s.id,
        prompt: s.line === "" ? s.brief : `${s.brief}｜台词：${s.line}`,
      })),
      { keyframes: lockOn },
    );
    p.say(
      lockOn
        ? `已入队 ${chosenShots.length} 镜：先出每镜首帧，再按首帧出片`
        : `已入队 ${chosenShots.length} 镜，按顺序一镜一镜跑`,
    );
    window.setTimeout(() => setBusy(false), 1200);
  };

  return (
    <div className="v8-st-pane is-on" data-pane="gen">
      <div className="v8-gn-wrap">
        <aside className="v8-gn-set">
          <div className="v8-gn-title">生成设置</div>
          <div className="v8-gn-row is-model">
            <label>模型</label>
            <span className="v8-gn-seg">
              {VIDEO_MODELS.map((m) => (
                <button
                  type="button"
                  key={m.id}
                  className={p.model === m.id ? "is-on" : ""}
                  onClick={() => p.onModelChange?.(m.id)}
                  title={m.sub}
                >
                  {m.label}
                </button>
              ))}
            </span>
          </div>
          <div className="v8-gn-row is-model">
            <label>分辨率</label>
            <span className="v8-gn-seg">
              {[
                { key: "480p", tag: "480P 样片" },
                { key: "720p", tag: "720P" },
                { key: "1080p", tag: "1080P 成片" },
              ].map((r) => (
                <button
                  type="button"
                  key={r.key}
                  className={p.resolution === r.key ? "is-on" : ""}
                  onClick={() => {
                    p.onResolutionChange?.(r.key);
                    p.say(
                      r.key === "1080p"
                        ? "已切到 1080P：体积大、更容易中途没跑完，建议先出 480P"
                        : `已切到 ${r.tag}，下一镜按这个尺寸出`,
                    );
                  }}
                >
                  {r.tag}
                </button>
              ))}
            </span>
          </div>
          <div className="v8-gn-row">
            <label>比例</label>
            <b>{p.ratio}</b>
          </div>
          <div className="v8-gn-row">
            <label>帧率</label>
            <b>{p.fps}fps</b>
          </div>
          <div className="v8-gn-row">
            <label>角色一致性</label>
            <span
              className={`v8-switch v8-ins-switch${lockOn ? "" : " is-off"}`}
              role="switch"
              aria-checked={lockOn}
              tabIndex={0}
              title="开启后先给每镜出首帧，再按首帧出片；人物不漂，但多花一轮出图时间"
              onClick={() => setLockOn((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") setLockOn((v) => !v);
              }}
            >
              <i />
            </span>
          </div>
          <div className="v8-gn-row">
            <label>已出片</label>
            <b>
              {done} / {p.shots.length} 镜
            </b>
          </div>
          <div className="v8-gn-row">
            <label>排队</label>
            <b>{pending} 镜</b>
          </div>
          <div className="v8-gn-tpl">
            <label>本批提示词</label>
            <p>逐镜按分镜检查器里的提示出片，不额外补词；开「角色一致性」会先给每镜出首帧，再拿首帧出片。</p>
          </div>
          <div className="v8-gn-ref">
            <label>参考首帧</label>
            <span
              className="v8-gn-ref-th"
              style={
                reference === undefined ? undefined : { backgroundImage: `url(${studioMediaUrl(reference)})` }
              }
            />
          </div>
          <div className="v8-gn-note">先出低分辨率样片选中，再补成片，比直接出成片省额度。</div>
          {queue.ahead > 0 ? (
            <div className="v8-gn-note">
              队列里前面还有 {queue.ahead} 个
              {queue.etaMs === null ? "" : `，预计 ${Math.max(1, Math.round(queue.etaMs / 60000))} 分钟轮到`}
            </div>
          ) : null}
        </aside>

        <section className="v8-gn-list">
          <div className="v8-gn-list-head">
            <div>
              <b>待生成 {pending} 个镜头</b>
              <span>第 1 集 · 共 {p.shots.length} 镜</span>
            </div>
            <div className="v8-gn-list-tools">
              <button
                type="button"
                className={`v8-seg-mini${chosen.length === p.shots.length ? " is-on" : ""}`}
                onClick={() => setPicked(p.shots.map((s) => s.id))}
              >
                全选
              </button>
              <button
                type="button"
                className={`v8-seg-mini${onlyPending ? " is-on" : ""}`}
                onClick={() => setOnlyPending((v) => !v)}
              >
                只看未出片
              </button>
            </div>
          </div>
          <div className="v8-gn-rows">
            {p.shots.length === 0 ? (
              <div className="v8-gn-item is-disabled">
                <span className="v8-gn-check">·</span>
                <span className="v8-gn-th" />
                <span className="v8-gn-t">
                  <b>还没有分镜</b>
                  <i>先去分镜步拆镜，再回来批量生成</i>
                </span>
                <span className="v8-gn-s wait">待生成</span>
              </div>
            ) : (
              visible.map((s) => {
                const i = p.shots.indexOf(s);
                const on = chosen.includes(s.id);
                const pct = shotRunPct(s, nowMs);
                return (
                <div
                  key={s.id}
                  className={`v8-gn-item${s.state === "run" ? " is-disabled" : ""}${on ? " is-on" : ""}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (s.state === "run") return;
                    toggle(s.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") toggle(s.id);
                  }}
                >
                  <span className={`v8-gn-check${on ? " is-on" : ""}`}>{on ? "✓" : "·"}</span>
                  <span
                    className={`v8-gn-th${s.state === "run" ? " is-run" : ""}`}
                    style={s.relPath === undefined ? undefined : { backgroundImage: `url(${studioMediaUrl(s.relPath)})` }}
                  >
                    {pct === null ? null : <em className="v8-gn-th-pct">{pct}%</em>}
                  </span>
                  <span className="v8-gn-t">
                    <b>
                      镜 {String(i + 1).padStart(2, "0")} · {s.title}
                    </b>
                    <i>
                      {s.state === "fail" && s.error !== undefined
                        ? s.error
                        : `${s.angle ?? "中景"} · ${s.move ?? "固定"} · ${s.dur}s`}
                    </i>
                  </span>
                  <span
                    className={`v8-gn-s ${s.state === "run" ? "run" : s.state === "fail" ? "fail" : "wait"}`}
                  >
                    {STATE_TEXT[s.state]}
                    {pct === null ? "" : ` ${pct}%`}
                  </span>
                </div>
                );
              })
            )}
          </div>
        </section>

        <aside className="v8-gn-queue">
          <div className="v8-gn-title">
            队列{running === 0 ? null : ` · ${running} 在跑`}
          </div>
          {runShot === undefined ? (
            <p className="v8-gn-note">当前没有在跑的镜头，点「开始生成」入队。</p>
          ) : (
            <div className="v8-gn-cur">
              <div className="v8-gn-cur-t">
                <b>{runShot.title}</b>
                <span>
                  生成中
                  {shotRunPct(runShot, nowMs) === null ? "" : ` ${shotRunPct(runShot, nowMs)}%`}
                </span>
              </div>
              <span className="v8-gn-prog soft">
                <i style={{ width: `${shotRunPct(runShot, nowMs) ?? 8}%` }} />
              </span>
              <div className="v8-gn-cur-f">
                <span>
                  {p.resolution.toUpperCase()} · {modelLabel(p.model)}
                </span>
                <span>{runShot.dur}s</span>
              </div>
            </div>
          )}
          {doneShots.length === 0 ? null : (
            <div className="v8-gn-hist">
              {doneShots.map((s) => (
                <div className="v8-gn-h" key={s.id}>
                  <span>镜 {String(p.shots.indexOf(s) + 1).padStart(2, "0")}</span>
                  <b>已完成</b>
                  <i>{Number(s.dur) || 0}s</i>
                </div>
              ))}
            </div>
          )}
          <div className="v8-gn-note">
            当前模型：{modelLabel(p.model)}
            {failed.length > 0 ? (
              <>
                <br />
                {failed.length} 镜失败：{failed[0]?.error ?? "未知原因"}
              </>
            ) : null}
          </div>
        </aside>
      </div>

      <div className="v8-gn-bar">
        <div>
          <b>已选 {selected} 个镜头</b>
          <span>预计 {formatSec(selectedSec)}</span>
        </div>
        <div>
          <button
            type="button"
            className="v8-ghost-btn"
            onClick={() => {
              const preset = {
                ratio: p.ratio,
                resolution: p.resolution,
                fps: p.fps,
                lockOn,
                model: p.model,
              };
              try {
                localStorage.setItem("v8.gen.preset", JSON.stringify(preset));
                p.say("当前设置已存成模板，下次进来一键套用");
              } catch {
                p.say("本地存储不可用，这版设置只在本次会话有效");
              }
            }}
          >
            存为模板
          </button>
          {busy ? (
            <button
              type="button"
              className="v8-primary-btn"
              onClick={() => {
                p.onBatchStop();
                setBusy(false);
                p.say("已停在当前这镜之后");
              }}
            >
              停止队列
            </button>
          ) : (
            <button type="button" className="v8-primary-btn" onClick={startBatch}>
              开始批量生成
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function PostPane(p: Common) {
  const totalSec = p.shots.reduce((sum, s) => sum + shotSec(s.dur), 0);
  const withFrame = p.shots.find((s) => s.relPath !== undefined);
  const subs = p.shots.filter((s) => (s.line ?? "").length > 0);
  const [tool, setTool] = useState("选择");
  const [zoom, setZoom] = useState(100);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  /** 拼成片：正在拼 / 拼好了放哪 / 为什么拼不起来，三态就在这一处说清 */
  const [join, setJoin] = useState<{ busy: boolean; rel?: string; note?: string; error?: string }>({
    busy: false,
  });

  // 播放就是真的在走时间：到片尾停住，不绕回。
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setPos((v) => {
        const next = v + 0.2;
        if (next >= totalSec) {
          setPlaying(false);
          return totalSec;
        }
        return next;
      });
    }, 200);
    return () => window.clearInterval(id);
  }, [playing, totalSec]);

  const missing = p.shots.filter((s) => s.state !== "done").length;

  return (
    <div className="v8-st-pane is-on" data-pane="post">
      <div className="v8-po-wrap">
        <div className="v8-po-top">
          <div
            className={`v8-po-player${join.rel === undefined ? "" : " is-video"}`}
            style={withFrame?.relPath === undefined ? undefined : { backgroundImage: `url(${studioMediaUrl(withFrame.relPath)})` }}
          >
            {/* 拼好了就直接看真成片：这一块以前只有首帧背景和一个计时器，按播放以为在看片。 */}
            {join.rel === undefined ? null : (
              <video className="v8-po-video" src={studioMediaUrl(join.rel)} controls playsInline />
            )}
            <div className="v8-po-tc">
              {clock(pos)} / {clock(totalSec)}
            </div>
            <button
              type="button"
              className="v8-po-play"
              aria-label={playing ? "暂停" : "播放"}
              onClick={() => {
                if (totalSec <= 0) {
                  p.say("还没有镜头，时间线上没东西可放");
                  return;
                }
                setPlaying((v) => !v);
              }}
            >
              {playing ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5.6 18 12 8 18.4z" />
                </svg>
              )}
            </button>
            <div className="v8-po-ctl">
              <span className="v8-po-bar">
                <i style={{ width: totalSec <= 0 ? "0%" : `${Math.min(100, (pos / totalSec) * 100)}%` }} />
              </span>
              <span>
                {p.ratio} · {p.resolution}
              </span>
              <span>{p.fps}fps</span>
            </div>
          </div>

          <aside className="v8-po-export">
            <div className="v8-gn-title">导出</div>
            <div className="v8-gn-row">
              <label>分辨率</label>
              <b>{p.resolution}</b>
            </div>
            <div className="v8-gn-row">
              <label>比例</label>
              <b>{p.ratio}</b>
            </div>
            <div className="v8-gn-row">
              <label>帧率</label>
              <b>{p.fps} fps</b>
            </div>
            <div className="v8-gn-row">
              <label>镜头</label>
              <b>{p.shots.length} 镜 · {formatSec(totalSec)}</b>
            </div>
            <div className="v8-gn-row">
              <label>字幕</label>
              <b>{subs.length} 条</b>
            </div>
            <div className="v8-po-export-b">
              <button
                type="button"
                className="v8-ghost-btn"
                onClick={() => {
                  const rows = p.shots.map((s, i) =>
                    `${String(i + 1).padStart(2, "0")}\t${s.dur}s\t${s.relPath ?? "（未出片）"}\t${s.line === "" ? "" : s.line}`,
                  );
                  download(`镜头清单-${Date.now()}.txt`, [`镜号\t时长\t文件\t台词`, ...rows].join("\n"));
                  p.say(`已打包素材清单：${p.shots.length} 行`);
                }}
              >
                打包素材
              </button>
              <button
                type="button"
                className="v8-ghost-btn"
                onClick={() => {
                  const srt = toSrt(p.shots);
                  download(`字幕-${Date.now()}.srt`, srt);
                  p.say(srt === "" ? "没有台词，字幕文件是空的" : "字幕已导出，可直接挂进剪辑软件");
                }}
              >
                导出字幕
              </button>
              <button
                type="button"
                className="v8-primary-btn"
                disabled={join.busy}
                onClick={async () => {
                  /* 成片 = 这一集的镜头按分镜顺序硬接。没出片的跳过，拼完把路径报回来。 */
                  const parts = [...p.shots].sort((a, b) => a.no - b.no).map((s) => s.relPath ?? "");
                  if (parts.every((x) => x === "")) {
                    p.say("还没有出片的镜头，没东西可拼");
                    return;
                  }
                  setJoin({ busy: true });
                  const out = await studioConcat({
                    parts,
                    resolution: p.resolution,
                    aspectRatio: p.ratio,
                  });
                  if (!out.ok) {
                    const err = out.error ?? "拼不起来";
                    setJoin({ busy: false, error: err });
                    p.say(err);
                    return;
                  }
                  const skipped = out.skipped?.length ?? 0;
                  setJoin({ busy: false, rel: out.relPath, note: out.note });
                  p.say(
                    `${out.note ?? "成片已拼好"}：${out.relPath ?? ""}${skipped > 0 ? `（${skipped} 镜没出片，已跳过）` : ""}`,
                  );
                }}
              >
                {join.busy ? "正在拼…" : "导出成片"}
              </button>
            </div>
            {missing === 0 ? null : (
              <div className="v8-po-warn">还有 {missing} 镜没出片，导出成片时会跳过</div>
            )}
            {join.rel === undefined && join.error === undefined ? null : (
              <div className="v8-po-joined">
                {join.rel === undefined ? null : (
                  <>
                    <video className="v8-po-video" src={studioMediaUrl(join.rel)} controls playsInline />
                    <span className="v8-po-joined-t" title={join.rel}>
                      {join.note ?? "成片已拼好"}
                      <i>{join.rel}</i>
                    </span>
                  </>
                )}
                {join.error === undefined ? null : <span className="v8-po-joined-e">{join.error}</span>}
              </div>
            )}
            <button
              type="button"
              className="v8-po-jy"
              onClick={() => {
                const srt = toSrt(p.shots);
                download(`字幕-${Date.now()}.srt`, srt === "" ? "" : srt);
                p.say(srt === "" ? "没有台词，剪映那边没有字幕可导" : "字幕已按 .srt 导出，剪映可直接导入");
              }}
            >
              转剪映继续剪 ↗
            </button>
          </aside>
        </div>

        <div className="v8-po-tools">
          {["选择"].map((t) => (
            <button
              type="button"
              key={t}
              className={`v8-po-tool${tool === t ? " is-on" : ""}`}
              onClick={() => {
                setTool(t);
              }}
            >
              {t}
            </button>
          ))}
          <span className="v8-po-tools-note">点片段定位 · 精剪在剪映里做</span>
          <span className="v8-po-zoom">
            缩放 {zoom}%
            <button
              type="button"
              aria-label="缩小"
              onClick={() => setZoom((z) => Math.max(50, z - 25))}
            >
              －
            </button>
            <button type="button" aria-label="放大" onClick={() => setZoom((z) => Math.min(200, z + 25))}>
              ＋
            </button>
          </span>
        </div>

        <div className="v8-po-tracks">
          <div className="v8-po-ruler">
            {[0, 0.25, 0.5, 0.75, 1].map((t) => (
              <span key={t}>{formatSec(totalSec * t)}</span>
            ))}
          </div>

          <div className="v8-po-track">
            <div className="v8-po-head">
              <b>V1</b>
              <span>画面</span>
            </div>
            <div className="v8-po-lane">
              {p.shots.map((s, i) => (
                <button
                  type="button"
                  key={s.id}
                  className={`v8-po-clip${s.relPath === undefined ? " gap" : ""}`}
                  style={{
                    flex: Math.max(1, Number(s.dur) || 3),
                    backgroundImage: s.relPath === undefined ? undefined : `url(${studioMediaUrl(s.relPath)})`,
                  }}
                  title="点一下在预览里定位"
                  onClick={() => {
                    const before = p.shots.slice(0, i).reduce((sum, v) => sum + shotSec(v.dur), 0);
                    setPos(before);
                    p.say(`跳到镜 ${String(i + 1).padStart(2, "0")}，${formatSec(before)} 处`);
                  }}
                >
                  <span>{String(i + 1).padStart(2, "0")}</span>
                </button>
              ))}
              {p.shots.length === 0 ? <div className="v8-po-clip gap" style={{ flex: 6 }}><span>空</span></div> : null}
            </div>
          </div>

          <div className="v8-po-track">
            <div className="v8-po-head">
              <b>S1</b>
              <span>字幕</span>
            </div>
            <div className="v8-po-lane">
              {subs.length === 0 ? (
                <div className="v8-po-sub" style={{ flex: 8 }}>
                  还没有台词
                </div>
              ) : (
                subs.map((s) => (
                  <div key={s.id} className="v8-po-sub" style={{ flex: Math.max(2, Number(s.dur) || 3) }}>
                    {s.line}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="v8-po-track">
            <div className="v8-po-head">
              <b>A1</b>
              <span>声音</span>
            </div>
            <div className="v8-po-lane">
              <div className="v8-po-sub" style={{ flex: 1 }}>
                这一版拼接只拼画面，成片没有声轨：配音与音效请在剪映里配
              </div>
            </div>
          </div>

          <div className="v8-po-track">
            <div className="v8-po-head">
              <b>A2</b>
              <span>音效</span>
            </div>
            <div className="v8-po-lane">
              <div className="v8-po-sub" style={{ flex: 8 }}>
                音效不在这一版做
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
