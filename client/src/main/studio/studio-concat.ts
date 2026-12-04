// 一集的镜头拼成一条成片。
//
// 和「分段续拍」的拼接不是一回事：续拍是同一台引擎连出来的同尺寸段，
// 直接 concat 就接得上；这里是一集几十个各自出的镜头，尺寸、有无音轨都可能不一样，
// 所以每一路先进 scale+pad+setsar 归一化，再按帧序硬接（不走 concat demuxer，
// 它按时间戳接，各段都从 0 起算时会互相盖掉）。
//
// 缺镜不报错：没出片的镜头直接跳过，并把跳过的名字带回去，让界面说清「拼了几镜、少了哪几镜」。

import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { resolveFfmpeg, runFfmpeg } from "./studio-ffmpeg";
import { mlxSizeFor } from "./studio-generate-mlx";

export interface StudioConcatParams {
  /** 按分镜顺序排好的工作区相对路径；没出片的那几位传空串或干脆不传。 */
  parts?: readonly string[];
  /** 输出文件名（工作区相对）。不给就落到 `产物/成片-<时间戳>.mp4`。 */
  filename?: string;
  /** 成片画布：跟生成时的画幅一致，镜头尺寸不齐时按它补齐。 */
  resolution?: string;
  aspectRatio?: string;
}

export type StudioConcatResult =
  | {
      ok: true;
      relPath: string;
      bytes: number;
      /** 真正拼进去的镜头数 */
      parts: number;
      /** 想拼但没找到文件/跳出工作区的那些，原样带回 */
      skipped: string[];
      note: string;
    }
  | { ok: false; error: string; skipped: string[] };

/** 工作区相对路径归一：去掉绝对前缀，任何一段是 `..` 就判为逃逸。 */
export function insideWorkspace(rel: string): string | null {
  const norm = rel.replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (norm === "") return null;
  if (norm.split("/").some((seg) => seg === "..")) return null;
  return norm;
}

/** 分出来哪些真能拼：文件在、不是空文件。剩下的原样报回去。 */
async function usable(
  workspace: string,
  rels: readonly string[],
): Promise<{ abs: string[]; skipped: string[] }> {
  const abs: string[] = [];
  const skipped: string[] = [];
  for (const raw of rels) {
    if (typeof raw !== "string" || raw.trim() === "") continue;
    const norm = insideWorkspace(raw);
    if (norm === null) {
      skipped.push(raw);
      continue;
    }
    const full = path.join(workspace, norm);
    try {
      const st = await stat(full);
      if (!st.isFile() || st.size === 0) {
        skipped.push(raw);
        continue;
      }
      abs.push(full);
    } catch {
      skipped.push(raw);
    }
  }
  return { abs, skipped };
}

/**
 * 拼成片。任何一步失败都把原因说清楚：找不到 ffmpeg、某一段读不了、编码器报错。
 *
 * 音轨分两种走法：先试「带声」（每路音量归一后一起接），只要有一段没音轨
 * 就退成纯视频——短剧的台词本来走字幕轨，静音成片比拼不出来好。
 */
export async function concatShots(
  workspace: string,
  params: StudioConcatParams,
  env: NodeJS.ProcessEnv = process.env,
): Promise<StudioConcatResult> {
  const { abs, skipped } = await usable(workspace, params.parts ?? []);
  if (abs.length === 0) {
    return { ok: false, error: "这一集还没有出片的镜头，没有可拼的", skipped };
  }

  const asked = (params.filename ?? "").trim();
  const rel =
    insideWorkspace(asked === "" ? `产物/成片-${Date.now().toString(36)}.mp4` : asked) ??
    `产物/成片-${Date.now().toString(36)}.mp4`;
  const outRel = rel.endsWith(".mp4") ? rel : `${rel}.mp4`;
  const outAbs = path.join(workspace, outRel);
  await mkdir(path.dirname(outAbs), { recursive: true });

  // 只有一镜：直接复制，别为了一段白跑一次 ffmpeg 转码。
  if (abs.length === 1) {
    await copyFile(abs[0]!, outAbs);
    const st = await stat(outAbs);
    return {
      ok: true,
      relPath: outRel,
      bytes: st.size,
      parts: 1,
      skipped,
      note: "这一集只有一镜出片，原样当整集",
    };
  }

  const bin = resolveFfmpeg(env);
  if (bin === null) {
    return {
      ok: false,
      error: "找不到 ffmpeg：装一个（brew install ffmpeg）或放到 ~/.mlx-serve/bin/ffmpeg，否则多镜拼不成一条",
      skipped,
    };
  }

  const [w, h] = mlxSizeFor(params.resolution, params.aspectRatio);
  const n = abs.length;
  const norm = abs
    .map(
      (_, i) =>
        `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1[v${i}]`,
    )
    .join(";");
  const audio = abs.map((_, i) => `[${i}:a]aresample=48000,asetpts=N/SR/TB[a${i}]`).join(";");
  const vcat = abs.map((_, i) => `[v${i}]`).join("");
  const acat = abs.map((_, i) => `[a${i}]`).join("");

  const attempts: { filter: string; maps: string[] }[] = [
    {
      filter: `${norm};${audio};${vcat}${acat}concat=n=${n}:v=1:a=1[v][a]`,
      maps: ["-map", "[v]", "-map", "[a]", "-c:a", "aac", "-b:a", "192k"],
    },
    {
      filter: `${norm};${vcat}concat=n=${n}:v=1:a=0[v]`,
      maps: ["-map", "[v]", "-an"],
    },
  ];

  let lastErr = "";
  for (const attempt of attempts) {
    const args = ["-y"];
    for (const part of abs) args.push("-i", part);
    args.push(
      "-filter_complex",
      attempt.filter,
      ...attempt.maps,
      "-r",
      "24",
      "-pix_fmt",
      "yuv420p",
      "-c:v",
      "libx264",
      "-crf",
      "18",
      "-movflags",
      "+faststart",
      outAbs,
    );
    const err = await runFfmpeg(bin, args);
    if (err === null) {
      const st = await stat(outAbs).catch(() => null);
      if (st === null || st.size === 0) {
        return { ok: false, error: "ffmpeg 说成功了，但成片是空的", skipped };
      }
      return {
        ok: true,
        relPath: outRel,
        bytes: st.size,
        parts: n,
        skipped,
        note: `${n} 镜拼成一条${attempt.maps.includes("-an") ? "（没有音轨，静音）" : ""}`,
      };
    }
    lastErr = err;
  }
  return { ok: false, error: `镜头拼不起来：${lastErr}`, skipped };
}
