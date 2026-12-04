/**
 * 剧本 → 镜头的确定性拆解，以及体检 / 优化 / 大纲。
 *
 * 这几件事先不依赖模型：规则能算准的部分（断句、按字数估时长、长段切分）
 * 当场算，估不准的（画面怎么拍）留给分镜检查器由人改。
 */

export type ShotSeed = {
  brief: string;
  line?: string;
  /** 谁在说这句；预览里要标出来，否则镜头表看不出这句话是谁的。 */
  who?: string;
  scene?: string;
  dur: number;
};

export type CheckItem = {
  level: "warn" | "info";
  title: string;
  hint: string;
  /** 指向正文里出问题的那一行（0 基），点「查」跳过去。 */
  at?: number;
};

type Line = {
  index: number;
  text: string;
  kind: "ep" | "scene" | "dialog" | "body" | "meta";
  who?: string;
  /** 括号里的表演提示：自语 / 录音 / 画外音，留着比丢掉有用。 */
  cue?: string;
};

type DialogHit = { who: string; cue?: string; text: string };

export type { Line as ScriptLine };

const EP_RE = /^第\s*[0-9一二三四五六七八九十]+\s*[集话]/;
/** 场次：`场 3 …`、`第 3 场 …`、`内景/外景…`、`INT.`。stripMarkup 已剥掉 `###`。 */
const SCENE_RE = /^(?:场\s*\d+|第\s*\d+\s*场|内景|外景|内\/外景|INT\.|EXT\.)/i;
const DIALOG_RE = /^([^\s：:，。（）()]{1,6})\s*[：:]/;
/** `名字（动作）台词`：剧本里台词最常见的就是这种写法。 */
const CUE_RE = /^([^\s：:，。（）()]{1,6})\s*[（(]\s*([^)）]{0,10})\s*[)）]\s*[：:]?\s*(.+)$/;
const NARRATOR_RE = /^(旁白|画外音|内心|字幕)[\s　：:]*(.+)$/;
const NOT_A_NAME =
  /^(收件人|寄件人|备注|地址|时间|地点|镜号|标题|类型|时长|画幅|字幕|一句话|新订单|电话|微信|短信|系统|提示)$/;

/** 去掉 markdown 的装饰标记：标题井号、加粗、引用、列表点、表格竖线。 */
export function stripMarkup(raw: string): string {
  let t = raw.trim();
  t = t.replace(/^#{1,6}\s*/, "");
  t = t.replace(/^>\s*/, "");
  t = t.replace(/^[-*+]\s+/, "");
  t = t.replace(/^\d+[.)]\s+/, "");
  t = t.replace(/\*\*|__|`/g, "");
  t = t.replace(/(^|\s)\*(?=[^\s*])/g, "$1");
  if (/^\|.*\|$/.test(t)) t = t.slice(1, -1).replace(/\|/g, " · ");
  return t.trim();
}

function isDivider(t: string): boolean {
  return /^[-=*_\s]{3,}$/.test(t);
}

/** 一个 `#` 小标题下的内容。找不到就返回空串，让调用方自己决定退到哪。 */
function sectionOf(text: string, head: RegExp): string {
  const lines = text.split(/\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l.trim()) && head.test(l));
  if (start < 0) return "";
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(l.trim())) break;
    out.push(l);
  }
  return out.join("\n");
}

/**
 * 剧本正文：优先取「## …正文」那一节。
 *
 * 上传的 .md 里除了正文还有一句话简介、人物表、定妆图提示词、出片顺序——
 * 那些全当正文拆，就会拆出一堆「### 场 2」「A 26-year-old Chinese woman…」的镜头。
 */
export function scriptBody(text: string): string {
  const lines = text.split(/\n/);
  const levelOf = (i: number): number => /^(#{1,6})\s/.exec((lines[i] ?? "").trim())?.[1]?.length ?? 0;
  const heads = lines.map((_, i) => i).filter((i) => levelOf(i) > 0);
  if (heads.length === 0) return tidy(lines.join("\n"));
  // 同名段要连同子标题一起取：「## 二、剧本正文」下一行就是「### 场 1」，
  // 只切到下一个标题的话正文是空的，于是整份文件都成了剧本。
  const slice = (i: number): string => {
    const level = levelOf(i);
    const out: string[] = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const lv = levelOf(j);
      if (lv > 0 && lv <= level) break;
      out.push(lines[j] ?? "");
    }
    return out.join("\n");
  };
  const named = heads.find((i) => /正文/.test(lines[i] ?? "") && levelOf(i) > 1);
  if (named !== undefined && tidy(slice(named)) !== "") return tidy(slice(named));
  // 没「正文」小标题就按场次密度找：场次最密的那一节才是剧本，其余是简介、人物表、提示词。
  const best = heads
    .map((i) => {
      const body = slice(i);
      return { body, hits: (body.match(/^\s*#{0,3}\s*场\s*\d+/gm) ?? []).length };
    })
    .filter((s) => s.hits > 0)
    .sort(
      (a, b) =>
        b.hits / Math.max(1, b.body.split("\n").length) - a.hits / Math.max(1, a.body.split("\n").length),
    )[0];
  if (best !== undefined) return tidy(best.body);
  return tidy(lines.filter((l) => !/^#{1,6}\s/.test(l.trim())).join("\n"));
}

function tidy(body: string): string {
  return body
    .split(/\n/)
    .filter((l) => !isDivider(stripMarkup(l)))
    .join("\n")
    .trim();
}

/** 人物表里的名字：人物/角色那一节里以 `**名字**` 开头的行，最长 4 字。 */
export function castOf(text: string): string[] {
  const section = sectionOf(text, /人物|角色/);
  const names: string[] = [];
  for (const raw of section.split(/\n/)) {
    const m = /^\s*\*\*\s*([^*]{2,6})\s*\*\*/.exec(raw);
    const name = m?.[1]?.trim() ?? "";
    if (name === "" || name.length > 4) continue;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** 认人名：有表就以表为准（「收件人：」才不会跟成台词）；没表时退到 2–4 字的短词。 */
function isCast(name: string, cast: ReadonlySet<string>): boolean {
  if (cast.has(name)) return true;
  if (cast.size > 0) return false;
  // 屏幕文字、表单字段：正文里长得像「名字：内容」，但没人会念。
  if (NOT_A_NAME.test(name)) return false;
  if (!/^[\u4e00-\u9fff·A-Za-z]{2,4}$/.test(name)) return false;
  return !/(的|了|着|过|是|在|不|没|我|你|他|她|它|们|这|那)/.test(name);
}

/** 英文提示词 / 代码 / 链接：不是给人念的台词，也不该占一镜。 */
function isOffScript(t: string): boolean {
  const cjk = (t.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (t.match(/[A-Za-z]/g) ?? []).length;
  return latin > 12 && latin > cjk * 2;
}

function asDialog(t: string, cast: ReadonlySet<string>): DialogHit | null {
  const cue = CUE_RE.exec(t);
  if (cue?.[1] !== undefined && isCast(cue[1], cast)) {
    const said = (cue[3] ?? "").trim();
    if (said !== "") {
      const mark = (cue[2] ?? "").trim();
      return { who: cue[1], text: said, ...(mark === "" ? {} : { cue: mark }) };
    }
  }
  const narrator = NARRATOR_RE.exec(t);
  if (narrator?.[1] !== undefined && (narrator[2] ?? "").trim() !== "") {
    return { who: narrator[1], text: (narrator[2] ?? "").trim() };
  }
  const colon = DIALOG_RE.exec(t);
  if (colon?.[1] !== undefined && isCast(colon[1], cast)) {
    const said = t.slice(colon[0].length).trim();
    if (said !== "") return { who: colon[1], text: said };
  }
  return null;
}

export function parseLines(text: string, only?: ReadonlySet<string>): Line[] {
  const cast = only ?? new Set(castOf(text));
  const out: Line[] = [];
  text.split(/\n/).forEach((raw, index) => {
    const t = stripMarkup(raw);
    if (t === "" || isDivider(t)) return;
    if (EP_RE.test(t)) {
      out.push({ index, text: t, kind: "ep" });
      return;
    }
    if (SCENE_RE.test(t)) {
      out.push({ index, text: t, kind: "scene" });
      return;
    }
    const dlg = asDialog(t, cast);
    if (dlg !== null) {
      out.push({ index, text: dlg.text, kind: "dialog", who: dlg.who, ...(dlg.cue === undefined ? {} : { cue: dlg.cue }) });
      return;
    }
    if (isOffScript(t)) {
      out.push({ index, text: t, kind: "meta" });
      return;
    }
    out.push({ index, text: t, kind: "body" });
  });
  return out;
}

/** 口播速度按 5 字/秒估，一镜 2–8 秒。 */
export function durOf(text: string): number {
  const n = text.replace(/\s+/g, "").length;
  return Math.min(8, Math.max(2, Math.ceil(n / 5)));
}

function cut(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= 60 ? t : `${t.slice(0, 58)}…`;
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[。！？!?；;])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * 拆成分镜：场次行只换场景，不给镜头；一句台词或一到两句叙述给一镜。
 * 长叙述按句切，两小句并一镜，免得一镜只够眨眼。
 */
/** 一句一镜；相邻两句都很短就并进同一镜，不让 1 秒一个切。 */
function groupSentences(text: string, limit = 12): string[] {
  const out: string[] = [];
  let buf = "";
  for (const part of sentences(text)) {
    if (buf === "") {
      buf = part;
      continue;
    }
    if (buf.length + part.length <= limit) {
      buf += part;
    } else {
      out.push(buf);
      buf = part;
    }
  }
  if (buf !== "") out.push(buf);
  return out;
}

export function splitScript(text: string): ShotSeed[] {
  const seeds: ShotSeed[] = [];
  let scene = "";
  for (const line of parseLines(scriptBody(text), new Set(castOf(text)))) {
    if (line.kind === "ep" || line.kind === "meta") continue;
    if (line.kind === "scene") {
      scene = line.text;
      continue;
    }
    if (line.kind === "dialog") {
      const mark = line.cue === undefined ? "" : `（${line.cue}）`;
      seeds.push({
        brief: cut(`${scene === "" ? "" : `${scene} · `}${line.who ?? "角色"}${mark}说话`),
        line: line.text,
        who: line.who ?? "角色",
        ...(scene === "" ? {} : { scene }),
        dur: durOf(line.text),
      });
      continue;
    }
    for (const part of groupSentences(line.text)) seeds.push(push(part));
  }
  return seeds;

  function push(body: string): ShotSeed {
    return {
      brief: cut(`${scene === "" ? "" : `${scene} · `}${body}`),
      ...(scene === "" ? {} : { scene }),
      dur: durOf(body),
    };
  }
}

/** 体检：只看能确定的问题，不编分数。 */
export function checkScript(text: string): CheckItem[] {
  const body = scriptBody(text);
  const lines = parseLines(body, new Set(castOf(text)));
  const items: CheckItem[] = [];
  const compact = body.replace(/\s+/g, "");
  if (compact === "") {
    return [{ level: "warn", title: "剧本是空的", hint: "先写第一场，再谈拆镜" }];
  }
  const dialogs = lines.filter((l) => l.kind === "dialog");
  if (dialogs.length === 0) {
    items.push({ level: "warn", title: "一句台词都没有", hint: "对白是正反打的依据，至少给一句" });
  }
  const sceneCount = lines.filter((l) => l.kind === "scene").length;
  if (sceneCount < 2) {
    items.push({ level: "info", title: `只有 ${sceneCount} 个场`, hint: "加一场换景，节奏更稳" });
  }
  const longOnes = lines.filter((l) => l.text.length > 40);
  if (longOnes.length > 0) {
    items.push({
      level: "warn",
      title: `${longOnes.length} 段超过 40 字`,
      hint: "长段朗读会拖，按句拆成两镜",
      at: longOnes[0]?.index,
    });
  }
  const longDialog = dialogs.filter((l) => l.text.length > 24);
  if (longDialog.length > 0) {
    items.push({
      level: "warn",
      title: `${longDialog.length} 句台词超过 24 字`,
      hint: "一口播不完，逗号处切开",
      at: longDialog[0]?.index,
    });
  }
  const tiny = dialogs.filter((l) => l.text.replace(/\s+/g, "").length < 3);
  if (tiny.length > 0) {
    items.push({ level: "info", title: `${tiny.length} 句台词过短`, hint: "「嗯」这类可以并进上一镜" });
  }
  if (items.length === 0) {
    items.push({ level: "info", title: "可以拆了", hint: `${dialogs.length} 句台词、${sceneCount} 个场，结构够分镜` });
  }
  return items;
}

export type OptimizeResult = { text: string; changed: number };

/**
 * 一键优化（确定性）：统一冒号、长段按句换行、过长台词在逗号处断开。
 * 不改剧情、不添词，改了什么就在返回里数出来。
 */
export function optimizeScript(text: string): OptimizeResult {
  let changed = 0;
  const out: string[] = [];
  for (const raw of text.split(/\n/)) {
    const t = raw.trim();
    if (t === "") {
      out.push("");
      continue;
    }
    const line = t.replace(/^([^\s：:，。]{1,6})\s*:/, "$1：");
    if (line !== t) changed += 1;
    if (line.length > 40) {
      const parts = sentences(line);
      if (parts.length > 1) {
        out.push(...parts);
        changed += 1;
        continue;
      }
    }
    const dlg = DIALOG_RE.exec(line);
    if (dlg?.[1] !== undefined && line.length > 30) {
      const who = dlg[1];
      const body = line.slice(dlg[0].length);
      const idx = body.lastIndexOf("，", 20);
      if (idx > 0) {
        out.push(`${who}：${body.slice(0, idx + 1)}`);
        out.push(`${who}：${body.slice(idx + 1)}`);
        changed += 1;
        continue;
      }
    }
    out.push(line);
  }
  return { text: out.join("\n").replace(/\n{3,}/g, "\n\n").trim(), changed };
}

export type OutlineRow = { scene: string; summary: string; shots: number; chars: number };

/** 分集大纲：按场汇总正文，shooting 前先看结构。 */
export function buildOutline(text: string): OutlineRow[] {
  const rows: OutlineRow[] = [];
  let scene = "";
  for (const line of parseLines(scriptBody(text), new Set(castOf(text)))) {
    if (line.kind === "ep" || line.kind === "meta") continue;
    if (line.kind === "scene") {
      scene = line.text;
      rows.push({ scene, summary: "", shots: 0, chars: 0 });
      continue;
    }
    if (rows.length === 0) rows.push({ scene: "开场", summary: "", shots: 0, chars: 0 });
    const row = rows[rows.length - 1];
    if (row === undefined) continue;
    const body = line.kind === "dialog" ? `${line.who ?? ""}：${line.text}` : line.text;
    row.summary = row.summary === "" ? body.slice(0, 40) : row.summary;
    row.chars += body.length;
    row.shots += line.kind === "dialog" ? 1 : groupSentences(line.text).length;
  }
  return rows;
}
