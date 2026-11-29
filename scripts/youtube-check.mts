/**
 * YouTube, through agentic-yt: the decisions that are ours, and the service itself.
 *
 * Three layers, each proving something the one before cannot:
 *
 *   offline   the limits, the wording of every failure, the transcript chunking, and that the
 *             long-audio encoder really produces Ogg/Opus mono 48kHz — per ffprobe, at each
 *             bitrate the length selects. Needs ffmpeg and nothing else.
 *   no token  one real request with a token that cannot be valid. It proves the SDK reaches the
 *             API, that a refusal arrives as the typed error `explain` branches on, and that
 *             the sentence built from it does not contain the token.
 *   a token   search, metadata, a transcript, and one short video fetched both ways and probed.
 *             This is the only layer that touches YouTube, so it is the only one that spends
 *             quota: a handful of operations, most of them cache hits on a second run.
 *
 * Nothing is sent to WhatsApp. Whether a phone plays the result is learned from a phone.
 *
 *   npm run youtube-check
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgenticYtError } from "@agentic-yt/sdk";
import * as youtube from "../lib/youtube.js";
import { config } from "../lib/config.js";
import { toStickerSound } from "../lib/audio.js";
import { toSticker as encodeSticker, MAX_SECONDS as STICKER_SECONDS } from "../lib/sticker-maker.js";
import {
  toAudioFile,
  audioFileBitrate,
  AUDIO_FILE_MAX_BYTES,
  AUDIO_FILE_MAX_SECONDS,
} from "../lib/audio.js";

const dir = mkdtempSync(join(tmpdir(), "youtube-check-"));

let failures = 0;
const check = (label: string, pass: boolean, detail = "") => {
  if (!pass) failures++;
  console.log(pass ? "  PASS" : "  FAIL", label, detail);
};

const probe = (file: string, select: string) => {
  const out = execFileSync("ffprobe", [
    "-v", "error",
    "-select_streams", select,
    "-show_entries", "format=format_name,duration",
    "-show_entries", "stream=codec_name,sample_rate,channels,pix_fmt",
    "-of", "default=nw=1",
    file,
  ]).toString();
  const get = (k: string) => new RegExp(`${k}=(.+)`).exec(out)?.[1]?.trim();
  return {
    format: get("format_name"),
    codec: get("codec_name"),
    sampleRate: get("sample_rate"),
    channels: get("channels"),
    pixFmt: get("pix_fmt"),
    duration: Number(get("duration")),
  };
};

const streamCount = (file: string) =>
  execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=index", "-of", "csv=p=0", file])
    .toString()
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "").length;

const main = async () => {
  /** The limits: asked before a download, so they have to be right from metadata alone. */
  console.log("\nlimits:");
  const at = (seconds: number | null, live = false) => ({ duration_seconds: seconds, is_live: live });
  check("a video at the limit is sent", youtube.refusal("video", at(youtube.MAX_VIDEO_SECONDS)) === null);
  check(
    "one second over is refused",
    youtube.refusal("video", at(youtube.MAX_VIDEO_SECONDS + 1)) !== null,
  );
  check(
    "and the refusal says how long it is and what the limit is",
    /10:01/.test(youtube.refusal("video", at(601)) ?? "") &&
      /10:00/.test(youtube.refusal("video", at(601)) ?? ""),
    `— ${youtube.refusal("video", at(601))}`,
  );
  check(
    "a video too long to send as video may still go as audio",
    youtube.refusal("audio", at(youtube.MAX_VIDEO_SECONDS + 1)) === null,
  );
  check("audio at an hour is sent", youtube.refusal("audio", at(3600)) === null);
  check("audio past an hour is refused", youtube.refusal("audio", at(3601)) !== null);
  check("a live stream is refused either way", youtube.refusal("audio", at(120, true)) !== null);
  check("and so is a video with no length", youtube.refusal("video", at(null)) !== null);
  check(
    "the audio limit is the encoder's own",
    youtube.MAX_AUDIO_SECONDS === AUDIO_FILE_MAX_SECONDS,
  );

  console.log("\nclock:");
  check("minutes and seconds", youtube.clock(245) === "4:05", `— ${youtube.clock(245)}`);
  check("hours", youtube.clock(3723) === "1:02:03", `— ${youtube.clock(3723)}`);
  check("under a minute", youtube.clock(7) === "0:07", `— ${youtube.clock(7)}`);

  /**
   * Every code the service can answer with becomes a sentence, and three of them have to say
   * "do not retry" — a model told only that something failed tries again, which is how one
   * request turns into the rest of a quota.
   */
  console.log("\nfailures, as sentences:");
  const said = (code: string, message = "the service's own words") =>
    youtube.explain(new AgenticYtError(code as never, message, { status: 400 }));
  const CODES = [
    "unauthorized", "forbidden", "validation_failed", "not_found", "video_unavailable",
    "account_required", "youtube_blocked", "quota_exceeded", "too_long", "rate_limited",
    "job_failed", "internal", "network_error", "timeout",
  ];
  check(
    "every code has wording of its own",
    CODES.every((c) => said(c).length > 20),
    `— ${CODES.length} codes`,
  );
  for (const code of ["quota_exceeded", "rate_limited", "youtube_blocked"]) {
    check(`${code} says not to retry`, /do not (try|retry)/i.test(said(code)));
  }
  check(
    "a bad token never puts the service's message in the chat",
    !said("unauthorized", "Invalid token ayt_pat_SECRET").includes("ayt_pat_"),
  );
  check(
    "an unavailable video keeps the specific reason",
    said("video_unavailable", "This video is private.").includes("This video is private."),
  );
  check(
    "one of ours passes through as written",
    youtube.explain(new youtube.YoutubeError("exactly this")) === "exactly this",
  );

  console.log("\ntranscript chunking:");
  const words = Array.from({ length: 30_000 }, (_, i) => `word${i}`).join(" ");
  const parts = youtube.chunks(words, 10_000);
  check("a long text is split", parts.length > 1, `— ${parts.length} parts`);
  check("no part is over the size", parts.every((p) => p.length <= 10_000));
  check("nothing is lost and no word is cut", parts.join(" ") === words);
  check("a short text is one part", youtube.chunks("short").length === 1);
  check(
    "an hour of speech fits whole, without a second model",
    youtube.TRANSCRIPT_WHOLE_CHARS >= 45_000,
  );

  /**
   * The markers are what `youtube_sticker` is given as `start`, so they are seconds and they
   * are the second the *line* begins — not the last caption joined into it.
   */
  console.log("\ntimed transcript:");
  const timed = youtube.timedLines([
    { start: 83.4, text: "por qué tan" },
    { start: 84.9, text: "elegante" },
    { start: 86.2, text: "  " },
    { start: 300, text: "x".repeat(95) },
    { start: 310, text: "the end" },
  ]);
  console.log(timed.split("\n").map((l) => `    ${l.slice(0, 60)}`).join("\n"));
  check("a line is marked with the second it starts at", timed.includes("[83s] por qué tan elegante"));
  check("captions are joined rather than marked one by one", !timed.includes("[84s]"));
  check("an empty caption adds nothing", !timed.includes("[86s]"));
  check("a long caption closes its line", timed.includes("[310s] the end"));

  console.log("\nresults, as text:");
  const rendered = youtube.renderResults([
    { id: "a", url: "https://www.youtube.com/watch?v=a", title: "First", channel: "Ch", seconds: 245, views: 1234567, live: false },
    { id: "b", url: "https://www.youtube.com/watch?v=b", title: "Second", channel: null, seconds: null, views: null, live: true },
  ]);
  check("each result carries its link", rendered.includes("watch?v=a") && rendered.includes("watch?v=b"));
  check("and its length and views", rendered.includes("4:05") && rendered.includes("1,234,567 views"));
  check("a live one says so instead of a length", rendered.includes("live now"));
  check("no results is said plainly", /nothing/i.test(youtube.renderResults([])));

  /**
   * The long-audio encoder. Same format as a voice note for the same reason; what is new is the
   * bitrate chosen from the length, so each step of that ladder is probed.
   */
  console.log("\nlong audio:");
  check("up to 20 minutes is 64k", audioFileBitrate(20 * 60) === "64k");
  check("up to 40 minutes is 48k", audioFileBitrate(40 * 60) === "48k");
  check("up to an hour is 32k", audioFileBitrate(60 * 60) === "32k");
  for (const [bitrate, minutes] of [[64, 20], [48, 40], [32, 60]] as const) {
    const megabytes = (bitrate * 1000 * minutes * 60) / 8 / 1024 / 1024;
    check(
      `${minutes} minutes at ${bitrate}k fits`,
      megabytes < AUDIO_FILE_MAX_BYTES / 1024 / 1024,
      `— ${megabytes.toFixed(1)}MB`,
    );
  }

  // Stereo, 44.1kHz, with a video stream beside it: everything the output must not be.
  const source = join(dir, "source.mp4");
  execFileSync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=20:sample_rate=44100",
    "-f", "lavfi", "-i", "color=c=red:s=160x120:d=20",
    "-ac", "2", "-c:a", "aac", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest",
    source,
  ]);
  const encoded = await toAudioFile(readFileSync(source), 20);
  const out = join(dir, "audio.ogg");
  writeFileSync(out, encoded);
  const a = probe(out, "a:0");
  console.log("   ", JSON.stringify(a), `${(encoded.length / 1024).toFixed(1)}KB`);
  check("ogg container", a.format === "ogg");
  check("opus codec", a.codec === "opus");
  check("48kHz", a.sampleRate === "48000");
  check("mono", a.channels === "1");
  check("one stream only — the picture did not come along", streamCount(out) === 1);
  check("the whole length survives", Math.abs(a.duration - 20) < 1, `— ${a.duration}s`);

  /**
   * What a clip becomes. The clip itself comes from the service; this is everything after it,
   * on a stand-in of the same kind — an mp4 with a picture and a soundtrack, longer than a
   * sticker — and it is the path `youtube_sticker` takes: one file in, a picture and a sound out.
   */
  console.log("\na clip, as a sticker with its sound:");
  const clipBytes = readFileSync(source);
  const picture = await encodeSticker(clipBytes, true);
  check(
    "the picture is a WebP",
    picture.subarray(0, 4).toString("ascii") === "RIFF" && picture.subarray(8, 12).toString("ascii") === "WEBP",
  );
  check("and it moves", picture.subarray(0, 4096).includes(Buffer.from("ANIM", "ascii")));
  const stickerSound = await toStickerSound(clipBytes, STICKER_SECONDS);
  const soundFile = join(dir, "sticker.ogg");
  writeFileSync(soundFile, stickerSound);
  const ss = probe(soundFile, "a:0");
  console.log("   ", JSON.stringify(ss), `${(stickerSound.length / 1024).toFixed(1)}KB`);
  check("the sound is ogg/opus, mono, 48kHz", ss.format === "ogg" && ss.codec === "opus" && ss.channels === "1" && ss.sampleRate === "48000");
  check(
    "cut to the length of the sticker, not of the clip",
    Math.abs(ss.duration - STICKER_SECONDS) < 0.5,
    `— ${ss.duration}s`,
  );
  check("one stream only", streamCount(soundFile) === 1);

  /**
   * One real request, with a token shaped correctly and certain to be refused. Runs with or
   * without a real one configured, and puts the real one back afterwards.
   *
   * It is also what caught the two-copies problem `isServiceError` exists for: the error here is
   * thrown by whichever build of the SDK `lib/youtube.ts` loaded, which need not be the build
   * this file imports the class from. So it is recognised by shape, here as there.
   */
  console.log("\nthe service, refusing a bad token:");
  const real = process.env["AGENTIC_YT_TOKEN"];
  process.env["AGENTIC_YT_TOKEN"] = "ayt_pat_youtube_check_not_a_real_token";
  try {
    await youtube.search("anything", 1);
    check("a bogus token is refused", false, "— it was accepted");
  } catch (err) {
    check(
      "it arrives as the SDK's typed error",
      youtube.isServiceError(err),
      `— ${youtube.isServiceError(err) ? `${err.code} (${err.status})` : String(err)}`,
    );
    check("with the code for a bad token", youtube.isServiceError(err) && err.code === "unauthorized");
    check("and what the bot would say names no token", !youtube.explain(err).includes("ayt_pat_"));
  } finally {
    if (real === undefined) delete process.env["AGENTIC_YT_TOKEN"];
    else process.env["AGENTIC_YT_TOKEN"] = real;
  }

  process.env["AGENTIC_YT_TOKEN"] = "not-the-right-shape";
  check("a token of the wrong shape counts as not configured", config.youtube() === null);
  if (real === undefined) delete process.env["AGENTIC_YT_TOKEN"];
  else process.env["AGENTIC_YT_TOKEN"] = real;

  if (!youtube.configured()) {
    console.log("\nthe service, for real: SKIP no AGENTIC_YT_TOKEN set");
    return;
  }

  console.log("\nthe service, for real:");
  const found = await youtube.search("big buck bunny trailer", 10);
  check("search returns videos", found.length > 0, `— ${found.length}`);
  check("each with a link and a title", found.every((v) => v.url.startsWith("https://") && v.title));

  // Short on purpose: this is the one part of the check that moves real files.
  // YOUTUBE_CHECK_VIDEO names one instead: useful when YouTube is refusing the service anything
  // it has not already cached, which is a state it is in from time to time.
  const named = process.env["YOUTUBE_CHECK_VIDEO"];
  const pick = named
    ? { id: named, url: `https://www.youtube.com/watch?v=${named}`, title: "(named)", seconds: 0 }
    : found.find((v) => v.seconds !== null && v.seconds >= 20 && v.seconds <= 150 && !v.live);
  if (!pick) {
    check("a short video to test with", false, "— none under 2:30 in the results");
    return;
  }
  console.log(`    using "${pick.title}" (${youtube.clock(pick.seconds!)}) ${pick.url}`);

  const about = await youtube.info(pick.url);
  check("metadata reads by link", about.id === pick.id, `— ${about.id}`);
  check("and has a length", typeof about.duration_seconds === "number");
  check("rendered with its link", youtube.renderInfo(about).includes(about.url));

  try {
    const t = await youtube.transcript(pick.id, undefined, undefined);
    check("a transcript comes back as text", t.text.length > 0, `— ${t.text.length} chars, ${t.language}, ${t.kind}`);
  } catch (err) {
    // No captions is a property of the video, and the sentence for it is what is being checked.
    check(
      "no captions is explained rather than thrown raw",
      err instanceof youtube.YoutubeError,
      `— ${youtube.explain(err)}`,
    );
  }

  try {
    const lines = await youtube.transcript(pick.id, undefined, undefined, true);
    check("a timed transcript marks its lines", /^\[\d+s\] /.test(lines.text), `— ${lines.text.slice(0, 50)}`);
  } catch (err) {
    check("no captions is explained rather than thrown raw", err instanceof youtube.YoutubeError, `— ${youtube.explain(err)}`);
  }

  // Cut by the service: a few seconds from the middle, with picture and sound.
  const from = Math.max(0, Math.floor((about.duration_seconds ?? 0) / 2) - 3);
  const cut = await youtube.clip(about, from, STICKER_SECONDS);
  const cutFile = join(dir, "clip.mp4");
  writeFileSync(cutFile, cut);
  const cv = probe(cutFile, "v:0");
  console.log("   ", JSON.stringify(cv), `${(cut.length / 1024).toFixed(1)}KB`);
  check("a clip comes back about as long as asked", Math.abs(cv.duration - STICKER_SECONDS) < 2, `— ${cv.duration}s from ${from}s`);
  check("with a soundtrack in it", streamCount(cutFile) >= 2);
  const cutSound = await toStickerSound(cut, STICKER_SECONDS);
  check("which becomes a sticker's sound", cutSound.length > 1000, `— ${(cutSound.length / 1024).toFixed(1)}KB`);
  const cutPicture = await encodeSticker(cut, true);
  check("and a sticker's picture", cutPicture.subarray(8, 12).toString("ascii") === "WEBP");
  let refused = "";
  await youtube.clip(about, (about.duration_seconds ?? 0) + 10, STICKER_SECONDS).catch((e) => (refused = youtube.explain(e)));
  check("a start past the end is refused before asking", /only .* long/.test(refused), `— ${refused}`);

  const audio = await youtube.audio(about);
  const audioFile = join(dir, "yt.ogg");
  writeFileSync(audioFile, audio.bytes);
  const ya = probe(audioFile, "a:0");
  console.log("   ", JSON.stringify(ya), `${(audio.bytes.length / 1024).toFixed(1)}KB`);
  check("the audio is ogg/opus", ya.format === "ogg" && ya.codec === "opus");
  check("mono at 48kHz", ya.channels === "1" && ya.sampleRate === "48000");
  check(
    "and as long as the video",
    Math.abs(ya.duration - (about.duration_seconds ?? 0)) < 3,
    `— ${ya.duration}s of ${about.duration_seconds}s`,
  );

  const video = await youtube.videoFile(about);
  const videoFile = join(dir, "yt.mp4");
  writeFileSync(videoFile, video.bytes);
  const yv = probe(videoFile, "v:0");
  const yva = probe(videoFile, "a:0");
  console.log("   ", JSON.stringify(yv), `${(video.bytes.length / 1024 / 1024).toFixed(1)}MB`);
  check("the video is H.264", yv.codec === "h264");
  check("yuv420p", yv.pixFmt === "yuv420p");
  check("with AAC sound", yva.codec === "aac");
  check("under WhatsApp's sixteen megabytes", video.bytes.length <= 16 * 1024 * 1024);
  check(
    "and not cut short",
    Math.abs(yv.duration - (about.duration_seconds ?? 0)) < 3,
    `— ${yv.duration}s of ${about.duration_seconds}s`,
  );
};

try {
  await main();
} catch (err) {
  failures++;
  console.error("  FAIL the check itself threw:", youtube.explain(err));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nall checks passed\n" : `\n${failures} FAILED\n`);
process.exit(failures === 0 ? 0 : 1);
