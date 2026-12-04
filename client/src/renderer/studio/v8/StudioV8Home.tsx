/**
 * 短剧入口页 v8（原型 index.html 的 .sh-page 段）。
 *
 * 只做界面：参数选择、正文输入、att 引用、六个弹层、模式切换都在本地，
 * 「开始创作」把结果交给外部——入口页不关心生成流程。
 */

import { useEffect, useRef, useState } from "react";
import {
  V8CanvasSheet,
  V8EpsSheet,
  V8GenreSheet,
  V8PickSheet,
  V8RefSheet,
  V8SkillsSheet,
  V8StyleSheet,
  type V8SheetKey,
} from "./StudioV8HomeSheets";
import { V8GenBar, type V8Gen, type V8GenRef } from "./StudioV8GenBar";
import {
  V8_DEFAULT_SPEC,
  V8_EXAMPLES,
  V8_RECIPES,
  V8_THUMBS,
  specSummary,
  type V8PickItem,
  type V8Recipe,
  type V8Spec,
} from "./studioV8HomeData";

export type V8HomeMode = "create" | "upload" | "redraw" | "canvas";

/** 能直接读成文本的文稿：其余格式先转成文本，不假装能解析。 */
const TEXT_DOC = /\.(txt|md|markdown|srt|json)$/i;
const MAX_DOC_BYTES = 2 * 1024 * 1024;

type V8Doc = { name: string; text: string };

const MODE_TEXT: readonly { key: V8HomeMode; label: string }[] = [
  { key: "create", label: "创作" },
  { key: "upload", label: "上传剧本" },
  { key: "redraw", label: "转绘" },
  { key: "canvas", label: "短剧画布" },
];

/** 空态提示：只提示怎么写，不预填正文——预填会被当成真需求直接提交。 */
const PROMPT_PH = "写一句话就行：谁、在哪儿、出了什么事；也可以点下面的「试试」套一个题材。";

const CTA_TEXT: Record<V8HomeMode, string> = {
  create: "开始创作",
  upload: "解析并创建",
  redraw: "开始转绘",
  canvas: "打开画布",
};

export type V8HomeProject = {
  id: string;
  title: string;
  sub: string;
  thumb: string;
  pct: number;
  eps: string;
};

export type V8HomeProps = {
  projects: readonly V8HomeProject[];
  /** 生成设置由工作台持有：首页只改，不另存一份，出片用的就是这份。 */
  gen: V8Gen;
  onGen: (patch: Partial<V8Gen>) => void;
  refs: readonly V8GenRef[];
  onPickRefs: () => void;
  onRemoveRef: (rel: string) => void;
  onStart: (payload: {
    prompt: string;
    spec: V8Spec;
    skills: readonly string[];
    gen: V8Gen;
  }) => void;
  onOpenStudio: () => void;
  /** 点项目卡：进那一部自己的详情。 */
  onOpenProject: (id: string) => void;
  /** 新建一部空短剧再进去。 */
  onNewProject: () => void;
  onOpenTools: () => void;
  /** 去当前这一页的短剧画布（分镜排版、连镜头、局部重绘）。 */
  onOpenCanvas: () => void;
};

export function StudioV8Home(props: V8HomeProps) {
  const [mode, setMode] = useState<V8HomeMode>("create");
  const [prompt, setPrompt] = useState<string>("");
  const [spec, setSpec] = useState<V8Spec>(V8_DEFAULT_SPEC);
  const [skills, setSkills] = useState<readonly string[]>(["短剧写作", "分镜脚本"]);
  const [atts, setAtts] = useState<readonly string[]>([]);
  const [pop, setPop] = useState<"add" | "at" | null>(null);
  const [sheet, setSheet] = useState<V8SheetKey | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const promptRef = useRef<HTMLParagraphElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  /** 等参考选的起手式（复刻）：弹层选完再回填正文。 */
  const [pendingRecipe, setPendingRecipe] = useState<V8Recipe | null>(null);
  /** 已经读进来的文稿：开工时拼在正文后面，不动用户手写的那一段。 */
  const [docs, setDocs] = useState<readonly V8Doc[]>([]);
  const summary = specSummary(spec);

  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => setToast(null), 2100);
    return () => clearTimeout(timer);
  }, [toast]);

  /**
   * 进首页就把光标放进输入区：这是「写一句话开工」的页面，光标默认在别处
   * 会让人以为要先点一下那块占位文案才能打字。
   */
  useEffect(() => {
    promptRef.current?.focus();
  }, []);
  const say = (text: string) => setToast(text);

  const patchSpec = (patch: Partial<V8Spec>) => setSpec((prev) => ({ ...prev, ...patch }));

  const writePrompt = (text: string) => {
    setPrompt(text);
    if (promptRef.current !== null) promptRef.current.textContent = text;
  };

  const addAtt = (text: string) => {
    setAtts((prev) => (prev.includes(text) ? prev : [...prev, text]));
    setPop(null);
  };

  /** 读文稿：只收纯文本，读完就挂在正文后面，开工时一并交出去。 */
  const ingest = async (files: FileList | null) => {
    if (files === null || files.length === 0) return;
    const read: V8Doc[] = [];
    const skipped: string[] = [];
    for (const f of Array.from(files).slice(0, 6)) {
      if (!TEXT_DOC.test(f.name) || f.size > MAX_DOC_BYTES) {
        skipped.push(f.name);
        continue;
      }
      const text = await f.text();
      if (text.trim() !== "") read.push({ name: f.name, text });
    }
    if (read.length > 0) {
      setDocs((prev) => [...prev.filter((d) => !read.some((r) => r.name === d.name)), ...read].slice(0, 6));
      say(`已读入 ${read.length} 个文稿`);
    }
    if (skipped.length > 0) say(`只收 txt / md / srt，这些没读：${skipped.join("、")}`);
  };

  /** 斜杠起手式：参数先到位，再写正文；缺材料的先去拿材料。 */
  const applyRecipe = (recipe: V8Recipe) => {
    const next: V8Spec = { ...spec, ...recipe.patch };
    if (recipe.patch !== undefined) setSpec(next);
    if (recipe.need === "reference") {
      setPendingRecipe(recipe);
      setSheet("ref");
      return;
    }
    if (recipe.need !== "none") {
      writePrompt(recipe.build(next, ""));
      setMode("upload");
      say(recipe.tip);
      return;
    }
    writePrompt(recipe.build(next, ""));
    say(recipe.tip);
  };

  const useReference = (ref: string) => {
    const recipe = pendingRecipe;
    setSheet(null);
    setPendingRecipe(null);
    if (recipe === null) return;
    writePrompt(recipe.build({ ...spec, ...recipe.patch }, ref));
    say(`参考已带上：${ref}`);
  };

  const pickTopic = (item: V8PickItem) => {
    writePrompt(
      `写一部${item.cat}短剧：${item.logline} ${spec.episodes} 集，每集 ${spec.episodeSec} 秒，${spec.style}。`,
    );
    say(`已套用选题「${item.title}」`);
  };

  const start = () => {
    if (mode === "canvas") {
      // 「短剧画布」不是第三种开工方式，而是已经开好的那张画布的入口。
      props.onOpenCanvas();
      return;
    }
    const body = promptRef.current?.textContent?.trim() ?? prompt.trim();
    if (body === "" && docs.length === 0) {
      say("先写一句想拍什么");
      promptRef.current?.focus();
      return;
    }
    const withDocs = docs.reduce((acc, d) => `${acc}\n\n【${d.name}】\n${d.text}`, body);
    props.onStart({
      prompt: withDocs,
      spec,
      skills,
      gen: props.gen,
    });
  };

  return (
    <div className="v8 v8-sh-page">
      <div className="v8-sh-hero">
        <h1>
          和短剧 Agent <span>聊聊创作想法</span>
        </h1>
        <p>一句话、一个剧本，或者一个题材。它会拆集数、定风格、排分镜，最后出片。</p>
      </div>

      <div className="v8-sh-card" data-mode={mode}>
        <div className="v8-sh-top">
          <div className="v8-sh-modes">
            {MODE_TEXT.map((m) => (
              <button
                key={m.key}
                type="button"
                className={mode === m.key ? "is-on" : undefined}
                onClick={() => setMode(m.key)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="v8-sh-main">
          <div className="v8-sh-prompt">
            <div className={`v8-sh-view${mode === "create" ? " is-on" : ""}`}>
              <div className="v8-sh-text">
                <p
                  ref={promptRef}
                  contentEditable
                  suppressContentEditableWarning
                  data-ph={PROMPT_PH}
                  onInput={(e) => {
                    const el = e.currentTarget;
                    /* 删空后浏览器常留一个 <br>，:empty 就失效了，占位文案会盖在残壳上出不来。 */
                    if ((el.textContent ?? "").trim() === "" && el.innerHTML !== "") el.innerHTML = "";
                    setPrompt(el.textContent ?? "");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      start();
                    }
                  }}
                >
                  {prompt}
                </p>
              </div>
              <div className="v8-sh-ex">
                <span>试试</span>
                <button type="button" onClick={() => writePrompt(V8_EXAMPLES[0]!)}>
                  女巫的药 · 记忆交易
                </button>
                <button type="button" onClick={() => writePrompt(V8_EXAMPLES[1]!)}>
                  雨夜证人 · 犯罪追凶
                </button>
                <button type="button" onClick={() => writePrompt(V8_EXAMPLES[2]!)}>
                  冷宫账本 · 古装权谋
                </button>
              </div>
            </div>

            <div className={`v8-sh-view${mode === "upload" ? " is-on" : ""}`}>
              <button
                type="button"
                className="v8-sh-drop"
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void ingest(e.dataTransfer.files);
                }}
              >
                <span className="v8-di">
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M12 16V5M8 9l4-4 4 4" />
                    <path d="M4.5 15v2.5a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5V15" />
                  </svg>
                </span>
                <b>拖入剧本 / 小说，或点击选择</b>
                <span>txt / md / srt，单个 ≤ 2MB，最多 6 个</span>
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".txt,.md,.markdown,.srt,.json"
                multiple
                hidden
                onChange={(e) => {
                  void ingest(e.target.files);
                  e.target.value = "";
                }}
              />
              <div className="v8-sh-files">
                {docs.map((d) => (
                  <button
                    key={d.name}
                    type="button"
                    className="v8-sh-file"
                    title="点一下就不再带上"
                    onClick={() => setDocs((prev) => prev.filter((x) => x.name !== d.name))}
                  >
                    <span className="v8-fi">{(d.name.split(".").pop() ?? "txt").slice(0, 3).toUpperCase()}</span>
                    <span className="v8-fn">{d.name}</span>
                    <span className="v8-fs">{(d.text.length / 1000).toFixed(1)} 千字</span>
                    <span className="v8-fx">×</span>
                  </button>
                ))}
              </div>
            </div>

            <div className={`v8-sh-view${mode === "redraw" ? " is-on" : ""}`}>
              <button type="button" className="v8-sh-drop" onClick={() => props.onPickRefs()}>
                <span className="v8-di">
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
                    <circle cx="9" cy="10" r="1.6" />
                    <path d="M5.4 17.2 9.6 13l3 3L15 13.6l3.6 3.6" />
                  </svg>
                </span>
                <b>上传要转绘的成片或分镜图</b>
                <span>mp4 / mov / png，单条 ≤ 60s</span>
              </button>
              <div className="v8-sh-ex">
                <span>目标风格</span>
                <button type="button" onClick={() => setSheet("style")}>
                  哥特 3D
                </button>
                <button type="button" onClick={() => setSheet("style")}>
                  暗黑胶片
                </button>
                <button type="button" onClick={() => setSheet("style")}>
                  雨夜霓虹
                </button>
              </div>
            </div>

            <div className={`v8-sh-view${mode === "canvas" ? " is-on" : ""}`}>
              <div className="v8-sh-cvt">
                <button type="button" style={{ backgroundImage: `url(${V8_THUMBS.pot})` }} />
                <button type="button" style={{ backgroundImage: `url(${V8_THUMBS.rain})` }} />
                <button type="button" style={{ backgroundImage: `url(${V8_THUMBS.candle})` }} />
              </div>
              <div className="v8-sh-ex">
                <span>在画布里排分镜、连镜头、局部重绘</span>
                <button type="button" onClick={props.onOpenCanvas}>
                  打开画布
                </button>
              </div>
            </div>
          </div>

          <div className="v8-sh-set">
            <div className="v8-sh-set-h">
              <span>本次创作</span>
              <button
                type="button"
                onClick={() => {
                  setSpec(V8_DEFAULT_SPEC);
                  setSkills(["短剧写作", "分镜脚本"]);
                  say("已重置本次创作参数");
                }}
              >
                重置
              </button>
            </div>
            <div className="v8-ss-style">
              {summary.styleThumb ? <img src={summary.styleThumb} alt="" /> : null}
              <div>
                <b>{summary.styleName}</b>
                <i>{summary.styleDesc || "风格待定"}</i>
              </div>
            </div>
            <div className="v8-ss-tags">
              {summary.genres.length === 0 ? (
                <span className="is-none">题材待定</span>
              ) : (
                summary.genres.map((g) => <span key={g}>{g}</span>)
              )}
            </div>
            <div className="v8-ss-specs">
              <div className="v8-ss-kv">
                <i>画幅</i>
                <b>{summary.ratio}</b>
              </div>
              <div className="v8-ss-kv">
                <i>分辨率</i>
                <b>{summary.res}</b>
              </div>
              <div className="v8-ss-kv">
                <i>帧率</i>
                <b>{summary.fps}fps</b>
              </div>
              <div className="v8-ss-kv">
                <i>篇幅</i>
                <b>
                  {summary.episodes} × {summary.episodeSec}s
                </b>
              </div>
            </div>
            <div className="v8-ss-est">
              <i>预估交付</i>
              <b>
                {summary.estMinutes} 分钟 · {summary.shotCount} 分镜
              </b>
              <span>
                {summary.platform} · {summary.market} · {summary.audience}
              </span>
            </div>
            <button type="button" className="v8-sh-go" onClick={start}>
              <span>{CTA_TEXT[mode]}</span>
            </button>
          </div>
        </div>

        <V8GenBar
          gen={props.gen}
          onChange={props.onGen}
          refs={props.refs}
          onPickRefs={props.onPickRefs}
          onRemoveRef={props.onRemoveRef}
        />

        <div className="v8-sh-foot">
          <div className="v8-sh-brow">
            <button
              type="button"
              className="v8-sh-ic"
              aria-label="添加素材"
              onClick={() => setPop(pop === "add" ? null : "add")}
            >
              ＋
            </button>
            <button
              type="button"
              className="v8-sh-ic"
              aria-label="引用资产"
              onClick={() => setPop(pop === "at" ? null : "at")}
            >
              @
            </button>
            <button type="button" className="v8-sh-tb" onClick={() => setSheet("skills")}>
              技能
            </button>
            <button type="button" className="v8-sh-tb" onClick={() => setSheet("pick")}>
              选题库
            </button>
            <span className="v8-sh-div" />
            <button type="button" className="v8-sp" onClick={() => setSheet("style")}>
              <span>风格</span>
              <em>{summary.styleChip}</em>
              <i>▾</i>
            </button>
            <button type="button" className="v8-sp" onClick={() => setSheet("genre")}>
              <span>题材</span>
              <em>{summary.genreChip}</em>
              <i>▾</i>
            </button>
            <button type="button" className="v8-sp" onClick={() => setSheet("canvas")}>
              <span>画布</span>
              <em>{summary.canvasChip}</em>
              <i>▾</i>
            </button>
            <button type="button" className="v8-sp" onClick={() => setSheet("eps")}>
              <span>集数</span>
              <em>{summary.epsChip}</em>
              <i>▾</i>
            </button>
            <span className="v8-sh-atts">
              {atts.map((a) => (
                <span key={a} className="v8-sh-att">
                  <span>{a}</span>
                  <button
                    type="button"
                    aria-label="移除"
                    onClick={() => setAtts((prev) => prev.filter((x) => x !== a))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </span>
            <span className="v8-sh-count">{prompt.length.toLocaleString("en-US")} / 9,000 字</span>
          </div>

          {pop === "add" ? (
            <div className="v8-sh-pop is-open" style={{ left: "14px" }}>
              <div className="v8-ph">添加素材</div>
              <button type="button" onClick={() => props.onPickRefs()}>
                本地上传<span className="v8-pv">图片 / 视频</span>
              </button>
              <button type="button" onClick={props.onOpenStudio}>
                去资产页选<span className="v8-pv">{props.projects.length}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  writePrompt(`${prompt.trim()}\n\n参考链接：`);
                  promptRef.current?.focus();
                  say("链接写成正文就行，它会带上去");
                }}
              >
                粘链接<span className="v8-pv">写成正文</span>
              </button>
            </div>
          ) : null}

          {pop === "at" ? (
            <div className="v8-sh-pop is-open" style={{ left: "44px" }}>
              <div className="v8-ph">引用项目里已有的</div>
              {props.projects.slice(0, 4).map((p) => (
                <button key={p.id} type="button" onClick={() => addAtt(`短剧 · ${p.title}`)}>
                  @ 短剧 · {p.title}
                </button>
              ))}
              {docs.map((d) => (
                <button key={d.name} type="button" onClick={() => addAtt(`文档 · ${d.name}`)}>
                  @ 文档 · {d.name}
                </button>
              ))}
              {props.projects.length === 0 && docs.length === 0 ? (
                <button type="button" onClick={props.onNewProject}>
                  还没有可引用的，去新建一个
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <div className="v8-sh-slash">
        {V8_RECIPES.map((r) => (
          <button key={r.label} type="button" onClick={() => applyRecipe(r)}>
            / {r.label}
          </button>
        ))}
      </div>

      {props.projects.length === 0 ? (
        <div className="v8-sh-empty">
          <b>还没有短剧项目</b>
          <div className="v8-sh-steps">
            <span>
              <u>1</u>一句话 / 剧本 → 分集大纲
            </span>
            <span>
              <u>2</u>大纲定稿 → 分镜与角色
            </span>
            <span>
              <u>3</u>逐镜出片 → 拼接成集
            </span>
          </div>
        </div>
      ) : (
        <div className="v8-sh-proj">
          <div className="v8-sh-sec">
            <span>我的短剧</span>
            <div>
              <button type="button" className="v8-sh-addp" onClick={props.onNewProject}>
                ＋ 新建短剧
              </button>
            </div>
          </div>
          <div className="v8-sh-pgrid">
            {props.projects.slice(0, 8).map((p) => (
              <button key={p.id} type="button" className="v8-sh-pcard" onClick={() => props.onOpenProject(p.id)}>
                <span
                  className="v8-pc-th"
                  style={p.thumb === "" ? undefined : { backgroundImage: `url(${p.thumb})` }}
                >
                  <em>{p.eps}</em>
                </span>
                <span className="v8-pc-m">
                  <b>{p.title}</b>
                  <i>{p.sub}</i>
                  <span className="v8-pc-bar">
                    <u style={{ width: `${p.pct}%` }} />
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={`v8-sh-toast${toast === null ? "" : " is-on"}`}>
        <u />
        <span>{toast ?? ""}</span>
      </div>

      <V8StyleSheet sheet={sheet} spec={spec} onClose={() => setSheet(null)} onSpec={patchSpec} />
      <V8GenreSheet sheet={sheet} spec={spec} onClose={() => setSheet(null)} onSpec={patchSpec} />
      <V8CanvasSheet sheet={sheet} spec={spec} onClose={() => setSheet(null)} onSpec={patchSpec} />
      <V8EpsSheet sheet={sheet} spec={spec} onClose={() => setSheet(null)} onSpec={patchSpec} />
      <V8PickSheet
        sheet={sheet}
        spec={spec}
        onClose={() => setSheet(null)}
        onSpec={patchSpec}
        onPick={pickTopic}
      />
      <V8SkillsSheet
        sheet={sheet}
        spec={spec}
        onClose={() => setSheet(null)}
        onSpec={patchSpec}
        skills={skills}
        onSkills={(names) => setSkills(names)}
      />
      <V8RefSheet
        sheet={sheet}
        spec={spec}
        onClose={() => {
          setSheet(null);
          setPendingRecipe(null);
        }}
        onSpec={patchSpec}
        projects={props.projects}
        onPick={useReference}
      />
    </div>
  );
}
