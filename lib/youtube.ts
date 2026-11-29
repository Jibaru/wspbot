import "server-only";
import { AgenticYt, type AgenticYtError } from "@agentic-yt/sdk";
import { generateText } from "ai";
import { openai } from "@ai-sdk/openai";
import { config } from "./config";
import * as usage from "./usage";
import { fetchMedia, AUDIBLE } from "./fetch-media";
import { toAudioFile, AUDIO_FILE_MAX_SECONDS } from "./audio";
import { toWhatsAppVideo } from "./video";

/**
 * YouTube, through agentic-yt.
 *
 * The extraction happens on that service's server: this app makes HTTP calls with its SDK and is
 * handed URLs of files that already exist. That is the whole reason the image carries no yt-dlp,
 * and it should stay that way — the day a download is done in this container is the day YouTube
 * starts blocking the address the WhatsApp session lives on.
 *
 * What is ours, rather than the service's:
 *
 *   the limits      A video is refused by its length *before* a download is asked for. The
 *                   service will happily fetch four hours; WhatsApp will not carry it, and the
 *                   quota is a thousand operations a day shared by every group.
 *   the re-encode   The file it returns is not the file that is sent. Audio becomes Ogg/Opus and
 *                   video becomes H.264/AAC, for the reasons `lib/audio.ts` and `lib/video.ts`
 *                   already give — an mp3 and a VP9 both look fine from a laptop.
 *   the wording     Every failure is turned into a sentence the model can repeat, with the one
 *                   thing it must not do — retry — said out loud where that applies.
 */

/** A failure already phrased for the model. Anything else thrown here is a bug, not an answer. */
export class YoutubeError extends Error {}

export const configured = (): boolean => config.youtube() !== null;

/**
 * Is this one of the service's errors? Decided by shape, not by `instanceof`.
 *
 * The SDK ships an ESM build and a CommonJS one, and a process can end up holding both — this
 * module loaded one way, a caller the other. Each has its own `AgenticYtError` class, so an
 * error thrown by one is not an instance of the other, and every branch below fell through to
 * "some other error" and repeated the service's raw message. `youtube-check` found it on its
 * first run. The name and the code are the same in both copies.
 */
export const isServiceError = (err: unknown): err is AgenticYtError =>
  err instanceof Error &&
  err.name === "AgenticYtError" &&
  typeof (err as { code?: unknown }).code === "string";

/**
 * Cached on `globalThis` beside the token it was built with, so a hot reload does not rebuild
 * it per edit and a changed token is not ignored until the next restart.
 */
const g = globalThis as unknown as { wspbotYoutube?: { token: string; client: AgenticYt } };

const client = (): AgenticYt => {
  const cfg = config.youtube();
  if (!cfg) throw new YoutubeError("YouTube is not set up on this deployment");
  if (g.wspbotYoutube?.token === cfg.token) return g.wspbotYoutube.client;

  const built = new AgenticYt({
    token: cfg.token,
    ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}),
    // One retry, not the default two: somebody is waiting in a chat, and the SDK's own backoff
    // on a blocked request is better spent telling them than sitting on it.
    maxRetries: 1,
  });
  g.wspbotYoutube = { token: cfg.token, client: built };
  return built;
};

/**
 * How long a video may be to be sent whole. Decisions, not measurements of the service:
 *
 *   video   Ten minutes at 360p is roughly what sixteen megabytes holds once re-encoded, and
 *           only for footage that compresses well — past that it would be refused after the
 *           download instead of before it.
 *   audio   An hour of Opus at 32k is under fifteen megabytes. See `lib/audio.ts`.
 */
export const MAX_VIDEO_SECONDS = 10 * 60;
export const MAX_AUDIO_SECONDS = AUDIO_FILE_MAX_SECONDS;

/**
 * Downloads one person may ask for in an hour. The service allows a thousand uncached
 * operations a day across every group this bot sits in, and a download is the only request
 * here that is also twenty seconds of somebody else's server.
 */
export const DOWNLOADS_PER_HOUR = 6;

/**
 * What the service may hand back before it is re-encoded. Read off the job, so an oversized
 * file is refused without a byte of it being fetched.
 */
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;

/** `1:02:03`, or `4:05`. Written for a chat, so no leading zero on the largest unit. */
export const clock = (seconds: number): string => {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};

/**
 * Why this video will not be sent, or null when it may be.
 *
 * Pure, and asked before the download: the answer depends only on what the metadata says, and
 * a refusal that arrives after twenty seconds of waiting and one unit of quota is the same
 * refusal, later and dearer.
 */
export const refusal = (
  kind: "audio" | "video",
  video: { duration_seconds: number | null; is_live?: boolean | null },
): string | null => {
  if (video.is_live || video.duration_seconds === null) {
    return "that is a live stream, which has no end to download";
  }
  const limit = kind === "video" ? MAX_VIDEO_SECONDS : MAX_AUDIO_SECONDS;
  if (video.duration_seconds <= limit) return null;
  return kind === "video"
    ? `that video is ${clock(video.duration_seconds)} long and the most that can be sent as a video is ${clock(limit)}. Its audio can be sent up to ${clock(MAX_AUDIO_SECONDS)}, and what it says can be read from the transcript at any length`
    : `that video is ${clock(video.duration_seconds)} long and the most that can be sent as audio is ${clock(limit)}. What it says can still be read from the transcript`;
};

/**
 * A failure, as something to say.
 *
 * Branches on the service's `code`, which is a closed set, never on its message. The message is
 * still passed along where it carries the specific reason — "private", "age-restricted" — since
 * that is the part a person wants.
 */
export const explain = (err: unknown): string => {
  if (err instanceof YoutubeError) return err.message;
  if (!isServiceError(err)) return err instanceof Error ? err.message : String(err);

  /*
   * A job that failed carries the real reason inside it. `job_failed` on its own says "try once
   * more", which is the wrong advice when what is inside is YouTube refusing the service or a
   * quota that is spent — so the inner code, when there is one, is the one that gets worded.
   */
  const inner = err.code === "job_failed" ? err.job?.error?.code : undefined;
  const code = inner && inner !== "job_failed" ? inner : err.code;

  switch (code) {
    case "video_unavailable":
      return `that video cannot be read — ${err.message} Trying again will not change it.`;
    case "account_required":
      return "that video needs a signed-in YouTube account — it is private, members-only or age-restricted — and this bot has none. It cannot be done.";
    case "too_long":
      return "that video is over four hours, which is more than the YouTube service will fetch. Its transcript can still be read.";
    case "quota_exceeded":
      return "today's YouTube allowance for this bot is used up; it comes back at midnight UTC. Say so, and do not try again in this conversation.";
    case "rate_limited":
      return "too many YouTube requests are running at once. Say it is busy and to ask again in a moment — do not retry now.";
    case "youtube_blocked":
      return "YouTube refused the request just now, which happens. Say to try again in a few minutes — do not retry now.";
    case "not_found":
      return `nothing was found for that — ${err.message}`;
    case "validation_failed":
      return `that is not something YouTube understands — ${err.message}`;
    case "unauthorized":
    case "forbidden":
      // The service's own message can name the token; this one must never reach a chat.
      return "this bot's access to the YouTube service is not working. Somebody has to fix it on the server; say that it is unavailable.";
    case "timeout":
    case "network_error":
      return "the YouTube service did not answer in time. Say to try again in a moment.";
    case "job_failed":
      return `the download failed on the YouTube service's side${err.job?.error?.message ? ` — ${err.job.error.message}` : ""}. One more try later may work.`;
    default:
      return "the YouTube service hit an error of its own. Say to try again in a moment.";
  }
};

export type Found = {
  id: string;
  url: string;
  title: string;
  channel: string | null;
  seconds: number | null;
  views: number | null;
  live: boolean;
};

export const search = async (query: string, limit = 5): Promise<Found[]> => {
  const { results } = await client().search(query, { type: "video", limit });
  return results.flatMap((r) =>
    r.type === "video"
      ? [
          {
            id: r.id,
            url: r.url,
            title: r.title,
            channel: r.channel?.name ?? null,
            seconds: r.duration_seconds,
            views: r.view_count,
            live: Boolean(r.is_live),
          },
        ]
      : [],
  );
};

const count = (n: number | null): string => (n === null ? "" : n.toLocaleString("en-US"));

/** One result per block, link included: a result nobody can open is not a result. */
export const renderResults = (found: Found[]): string =>
  found.length === 0
    ? "Nothing came back for that search."
    : found
        .map((v, i) =>
          [
            `${i + 1}. ${v.title}`,
            `   ${[v.channel, v.live ? "live now" : v.seconds === null ? null : clock(v.seconds), v.views === null ? null : `${count(v.views)} views`].filter(Boolean).join(" · ")}`,
            `   ${v.url}`,
          ].join("\n"),
        )
        .join("\n");

export type Info = Awaited<ReturnType<AgenticYt["videos"]["get"]>>;

export const info = (video: string): Promise<Info> => client().videos.get(video);

/** Description and chapters included, because "what is this video" is usually answered there. */
export const renderInfo = (v: Info): string =>
  [
    v.title,
    `${v.channel.name ?? "unknown channel"} · ${v.is_live ? "live now" : v.duration_seconds === null ? "unknown length" : clock(v.duration_seconds)}${v.view_count === null ? "" : ` · ${count(v.view_count)} views`}${v.like_count === null ? "" : ` · ${count(v.like_count)} likes`}${v.published_at ? ` · published ${v.published_at.slice(0, 10)}` : ""}`,
    v.url,
    ...(v.chapters.length
      ? ["Chapters:", ...v.chapters.map((c) => `- ${clock(c.start)} ${c.title}`)]
      : []),
    ...(v.description.trim() ? ["Description:", v.description.trim().slice(0, 1500)] : []),
  ].join("\n");

/**
 * How much transcript goes into a turn as it is. About an hour of speech — a few cents of input
 * on the reply model, re-sent on each later step of the turn, which is the part that adds up.
 */
export const TRANSCRIPT_WHOLE_CHARS = 48_000;

/** A piece small enough for the cheap model to read closely. */
const TRANSCRIPT_CHUNK_CHARS = 30_000;

/** Split on whitespace, so no word is cut in half at a boundary. */
export const chunks = (text: string, size = TRANSCRIPT_CHUNK_CHARS): string[] => {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > size) {
    const cut = rest.lastIndexOf(" ", size);
    const at = cut > size / 2 ? cut : size;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
};

/**
 * A long transcript, reduced to notes part by part.
 *
 * Done on the cheap tier and in order, so the notes keep the video's own sequence. The result is
 * labelled as notes wherever it is used: the model answering must not quote from it as though it
 * were the speaker's words.
 */
const condense = async (parts: string[], chat: string | undefined): Promise<string> => {
  const notes: string[] = [];
  for (const [i, part] of parts.entries()) {
    const result = await generateText({
      model: openai(config.visionModel()),
      system:
        "You are given one part of a video's transcript. Write dense notes of what is said in it, in the transcript's own language: every claim, name, number, step and conclusion, in the order they come. No introduction, no commentary, no markdown headings. At most 1500 characters.",
      prompt: `Part ${i + 1} of ${parts.length}:\n\n${part}`,
    });
    await usage.record({
      kind: "transcript",
      model: config.visionModel(),
      ...(chat ? { chat } : {}),
      usage: result.usage,
    });
    notes.push(`Part ${i + 1} of ${parts.length}:\n${result.text.trim()}`);
  }
  return notes.join("\n\n");
};

export type Transcript = {
  language: string;
  kind: string;
  text: string;
  condensed: boolean;
  /** Whether each line carries the second it is said at. Never true of condensed notes. */
  timed: boolean;
};

/**
 * Segments as lines that each begin with the second they start at.
 *
 * Seconds, not a clock: the only use for these is to be passed back as the `start` of a clip,
 * and a model asked to turn `1:02:03` into a number is a model given a chance to be wrong.
 * Neighbouring segments are joined up to a line's length, since captions arrive three words at
 * a time and a marker on each would double the size for nothing.
 */
export const timedLines = (segments: { start: number; text: string }[]): string => {
  const lines: string[] = [];
  let at = 0;
  let line = "";
  for (const s of segments) {
    const words = s.text.replace(/\s+/g, " ").trim();
    if (!words) continue;
    if (!line) at = s.start;
    line = line ? `${line} ${words}` : words;
    if (line.length >= 90) {
      lines.push(`[${Math.floor(at)}s] ${line}`);
      line = "";
    }
  }
  if (line) lines.push(`[${Math.floor(at)}s] ${line}`);
  return lines.join("\n");
};

/**
 * What is said in a video.
 *
 * A video with no captions in the language asked for answers `not_found`; the languages it does
 * have are looked up and put in the error, since "no transcript" and "no transcript in Spanish,
 * but there is one in English" lead to different next steps.
 */
export const transcript = async (
  video: string,
  lang: string | undefined,
  chat: string | undefined,
  timed = false,
): Promise<Transcript> => {
  let got;
  try {
    got = await client().videos.transcript(video, {
      format: timed ? "json" : "txt",
      ...(lang ? { lang } : {}),
    });
  } catch (err) {
    if (!isServiceError(err) || err.code !== "not_found") throw err;
    const available = await client()
      .videos.transcriptLanguages(video)
      .then((r) => [...new Set(r.languages.map((l) => l.lang))])
      .catch(() => [] as string[]);
    throw new YoutubeError(
      available.length
        ? `that video has no captions${lang ? ` in "${lang}"` : ""}; it has them in: ${available.join(", ")}. Call again with one of those`
        : "that video has no captions at all, so there is nothing to read. Say so rather than guessing what it is about",
    );
  }

  const text = (timed ? timedLines(got.segments ?? []) : (got.content ?? "")).trim();
  if (!text) throw new YoutubeError("the transcript came back empty");

  if (text.length <= TRANSCRIPT_WHOLE_CHARS) {
    return { language: got.language, kind: got.kind, text, condensed: false, timed };
  }
  /*
   * Too long to hand over whole. With timestamps wanted, the answer is the beginning as it is
   * rather than notes of all of it: notes have no seconds in them, and somebody looking for the
   * moment a line is said needs the lines.
   */
  if (timed) {
    const cut = text.lastIndexOf("\n", TRANSCRIPT_WHOLE_CHARS);
    const kept = text.slice(0, cut > 0 ? cut : TRANSCRIPT_WHOLE_CHARS);
    return {
      language: got.language,
      kind: got.kind,
      text: `${kept}\n[the transcript continues past this point and was cut here]`,
      condensed: false,
      timed,
    };
  }
  return {
    language: got.language,
    kind: got.kind,
    text: await condense(chunks(text), chat),
    condensed: true,
    timed: false,
  };
};

export type Fetched = { bytes: Buffer; title: string; seconds: number; url: string };

/**
 * Ask for a file, wait for it, and bring its bytes here.
 *
 * The asset lives on a different host from the API — the service's object storage — so it goes
 * through `fetchMedia` like any other link. Not because the service is distrusted: the URL
 * arrives in a response body, and "never fetch a URL you were handed without the guard" has no
 * exception worth the day it is wrong. Nothing about the guard was loosened for it; only the
 * content type and the size are this caller's to set.
 */
const download = async (
  kind: "audio" | "video",
  about: Info,
): Promise<{ source: Buffer; seconds: number }> => {
  // Asked again here although every caller has asked already: it is pure, and this is the
  // function that spends the quota.
  const why = refusal(kind, about);
  if (why) throw new YoutubeError(why);
  const seconds = about.duration_seconds as number;

  const job = await client().videos.download(
    about.id,
    kind === "audio"
      ? // Small on purpose: it is re-encoded here whatever arrives, so fidelity above the
        // target is only download time.
        { audio: true, format: "opus", audio_bitrate: 64 }
      : // 480p is worth having for something short; past a few minutes it will not fit.
        { format: "mp4", quality: seconds <= 4 * 60 ? "480p" : "360p" },
    { timeoutMs: 4 * 60 * 1000 },
  );

  const asset = job.result?.assets[0];
  if (!asset) throw new YoutubeError("the YouTube service finished without producing a file");
  if (asset.bytes > MAX_DOWNLOAD_BYTES) {
    throw new YoutubeError(
      `that ${kind} came out at ${Math.round(asset.bytes / 1024 / 1024)}MB, too large to bring into WhatsApp`,
    );
  }

  const { bytes } = await fetchMedia(asset.url, {
    accept: AUDIBLE,
    maxBytes: MAX_DOWNLOAD_BYTES,
    timeoutMs: 120_000,
  });
  return { source: bytes, seconds };
};

/**
 * A few seconds cut out of a video, picture and sound together — what a sticker is made from.
 *
 * Cut by the service rather than here, so a six-second sticker from a three-hour film costs a
 * six-second download. That is also why the length limits above do not apply: nothing whole is
 * fetched. A live stream is still refused, having no fixed second to start from.
 */
export const clip = async (about: Info, start: number, seconds: number): Promise<Buffer> => {
  if (about.is_live || about.duration_seconds === null) {
    throw new YoutubeError("that is a live stream, which cannot be cut from");
  }
  if (start >= about.duration_seconds) {
    throw new YoutubeError(
      `that video is only ${clock(about.duration_seconds)} long, so nothing starts at ${clock(start)}`,
    );
  }
  const end = Math.min(start + seconds, about.duration_seconds);

  const job = await client().videos.clip(
    about.id,
    { start, end, format: "mp4", quality: "480p" },
    { timeoutMs: 3 * 60 * 1000 },
  );
  const asset = job.result?.assets[0];
  if (!asset) throw new YoutubeError("the YouTube service finished without producing a clip");

  const { bytes } = await fetchMedia(asset.url, {
    accept: AUDIBLE,
    maxBytes: MAX_DOWNLOAD_BYTES,
    timeoutMs: 60_000,
  });
  return bytes;
};

/** The audio of a video, as Ogg/Opus ready to upload. */
export const audio = async (about: Info): Promise<Fetched> => {
  const { source, seconds } = await download("audio", about);
  return { bytes: await toAudioFile(source, seconds), title: about.title, seconds, url: about.url };
};

/** A video, as H.264/AAC MP4 ready to upload. */
export const videoFile = async (about: Info): Promise<Fetched> => {
  const { source, seconds } = await download("video", about);
  const bytes = await toWhatsAppVideo(source, {
    maxSeconds: MAX_VIDEO_SECONDS,
    // Past three minutes the soundtrack is a real share of sixteen megabytes.
    audioBitrate: seconds > 3 * 60 ? "64k" : "128k",
  });
  return { bytes, title: about.title, seconds, url: about.url };
};
