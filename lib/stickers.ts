import "server-only";
import { createHash } from "node:crypto";
import { generateObject, generateImage } from "ai";
import { openai } from "@ai-sdk/openai";
import { z } from "zod";
import { config } from "./config";
import { query } from "./db";
import { wapi } from "./wapi";
// Aliased: `toSticker` here already means "database row -> Sticker".
import {
  toSticker as encodeSticker,
  firstFrame,
  StickerError,
  MAX_SECONDS as STICKER_SECONDS,
} from "./sticker-maker";
import { toStickerSound, STICKER_SOUND_MIMETYPE, STICKER_SOUND_FILENAME } from "./audio";
import type { Media } from "./mentions";
import { fetchMedia, looksAnimated } from "./fetch-media";
import { fetchDecrypted } from "./inbound-media";
import * as usage from "./usage";

/**
 * The sticker library — one shared collection, used by every chat.
 *
 * Three things make collecting stickers harder than it sounds:
 *
 * 1. Inbound media is encrypted. The webhook carries a CDN link and a key, not usable bytes.
 * 2. Decryption gives a URL that dies after an hour, so anything kept must be re-uploaded.
 * 3. The bot cannot "see" its library at send time, so each sticker is described once on
 *    arrival and chosen later by that description.
 *
 * A sticker's identity is the sha256 of its bytes, so the same one is uploaded and described
 * exactly once no matter how often, or where, it is sent.
 *
 * The bytes are kept in the database as well as on wapi. That is what makes the library survive
 * a change of number: a new number means a new session, and nothing promises the old upload
 * URLs outlive it — but a sticker whose bytes are held here can simply be uploaded again.
 *
 * Some stickers play a sound. That is a second blob beside the picture — Ogg/Opus, encrypted
 * and decrypted on its own — and it is kept the same way and for the same reason. The sound is
 * part of what the sticker *is*: the same picture with a different sound is a different
 * sticker, and the same picture with none is a third, so the identity hashes both.
 */

export type Sticker = {
  id: string;
  /** Where it was first seen. Provenance only — every chat can use every sticker. */
  chat: string;
  url: string;
  /** The name. Auto-generated on arrival, and renameable afterwards. */
  label: string;
  description: string | null;
  addedBy: string | null;
  /** Whether the bytes are held locally, and so re-uploadable if the URL dies. */
  hasBytes: boolean;
  /** Whether it plays a sound. Sending it that way is a different wapi route. */
  hasSound: boolean;
};

type Row = {
  id: number;
  chat: string;
  sha256: string;
  url: string;
  label: string;
  description: string | null;
  added_by: string | null;
  has_bytes?: boolean;
  has_sound?: boolean;
};

const toSticker = (row: Row): Sticker => ({
  id: `s${row.id}`,
  chat: row.chat,
  url: row.url,
  label: row.label,
  description: row.description,
  addedBy: row.added_by,
  hasBytes: row.has_bytes ?? false,
  hasSound: row.has_sound ?? false,
});

/** Never select `bytes` unless it is actually needed — the rows are hundreds of KB each. */
const COLUMNS =
  "id, chat, sha256, url, label, description, added_by, (bytes is not null) as has_bytes, (sound is not null) as has_sound";

/** Enough for the model to choose from without crowding the prompt. */
const LIST_LIMIT = 60;

/** Refuse anything implausible for a sticker before spending an upload and a vision call. */
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * A received sound larger than this is not kept. Nobody publishes the limit; the one person
 * who measured it saw the sound stop playing a little under a megabyte, so a bigger one could
 * only ever be stored, never heard.
 */
const MAX_SOUND_BYTES = 1024 * 1024;

const parseId = (id: string): number | null => {
  const digits = /^s?(\d+)$/.exec(id.trim());
  return digits?.[1] ? Number(digits[1]) : null;
};

/** The whole library — shared, so there is nothing to scope by. */
export const list = async (): Promise<Sticker[]> => {
  const rows = await query<Row>(
    `select ${COLUMNS} from stickers order by id desc limit $1`,
    [LIST_LIMIT],
  );
  return rows.map(toSticker);
};

/**
 * Exporting the library somewhere else, in two steps: what is there, then only what is wanted.
 *
 * Split deliberately. The library is 313 stickers and 49MB, and a caller that publishes 20MB of
 * it has no business pulling the other 29MB across the wire to decide that — the first version
 * did, and a `select bytes` over the whole table is heavy enough to be cancelled outright.
 * `sizes` is metadata and a byte count; `bytesFor` fetches exactly the chosen rows.
 *
 * A sticker whose bytes were never stored — the library predates that column — has no size and
 * is left out, since there is nothing to export.
 */
export type StickerSize = {
  id: string;
  label: string;
  description: string | null;
  size: number;
};

export const sizes = async (limit = 500): Promise<{ stickers: StickerSize[]; skipped: number }> => {
  const rows = await query<{
    id: number;
    label: string;
    description: string | null;
    size: number | null;
  }>(
    "select id, label, description, length(bytes) as size from stickers order by id desc limit $1",
    [limit],
  );

  const stickers = rows
    .filter((r) => r.size !== null && Number(r.size) > 0)
    .map((r) => ({
      id: String(r.id),
      label: r.label,
      description: r.description,
      size: Number(r.size),
    }));

  return { stickers, skipped: rows.length - stickers.length };
};

/** The bytes of particular stickers, keyed by id. Only ever called with a list that fits. */
export const bytesFor = async (ids: string[]): Promise<Map<string, Buffer>> => {
  if (ids.length === 0) return new Map();
  const numeric = ids.map(Number).filter((n) => Number.isInteger(n));
  const rows = await query<{ id: number; bytes: Buffer | null }>(
    "select id, bytes from stickers where id = any($1::int[])",
    [numeric],
  );
  return new Map(
    rows
      .filter((r): r is { id: number; bytes: Buffer } => r.bytes !== null)
      .map((r) => [String(r.id), Buffer.from(r.bytes)]),
  );
};

export const byId = async (id: string): Promise<Sticker | null> => {
  const numeric = parseId(id);
  if (numeric === null) return null;
  const rows = await query<Row>(`select ${COLUMNS} from stickers where id = $1`, [numeric]);
  return rows[0] ? toSticker(rows[0]) : null;
};

export const remove = async (id: string): Promise<Sticker | null> => {
  const numeric = parseId(id);
  if (numeric === null) return null;
  const rows = await query<Row>(
    `delete from stickers where id = $1 returning ${COLUMNS}`,
    [numeric],
  );
  return rows[0] ? toSticker(rows[0]) : null;
};

/** Give a sticker a name people will actually use to ask for it. */
export const rename = async (id: string, label: string): Promise<Sticker | null> => {
  const numeric = parseId(id);
  if (numeric === null) return null;
  const rows = await query<Row>(
    `update stickers set label = $2 where id = $1 returning ${COLUMNS}`,
    [numeric, label.trim()],
  );
  return rows[0] ? toSticker(rows[0]) : null;
};

/**
 * Rendered into the system prompt so the model can pick one without a lookup round-trip.
 *
 * `withSound` marks the ones that play a sound, and is passed only when the feature is on: with
 * it off they are sent silent, and a list that still said otherwise would have the bot promise
 * a sound nobody hears.
 */
export const render = (stickers: Sticker[], withSound = false): string =>
  stickers.length === 0
    ? "(no stickers saved yet)"
    : stickers
        .map(
          (s) =>
            `- [${s.id}] ${s.label}${withSound && s.hasSound ? " (plays a sound)" : ""}${s.description ? ` — ${s.description}` : ""}`,
        )
        .join("\n");

/**
 * A URL wapi can fetch right now.
 *
 * The stored URL usually works. When it does not — the likeliest reason being that the session
 * which uploaded it is gone, i.e. the number changed — the bytes held in the database are
 * uploaded again and the row repaired. This is the whole point of storing them.
 */
export const liveUrl = async (sticker: Sticker): Promise<string> => {
  const numeric = parseId(sticker.id)!;

  const reachable = await fetch(sticker.url, { method: "HEAD" })
    .then((r) => r.ok)
    .catch(() => false);
  if (reachable) return sticker.url;

  const rows = await query<{ bytes: Buffer | null }>(
    "select bytes from stickers where id = $1",
    [numeric],
  );
  const bytes = rows[0]?.bytes;
  if (!bytes) {
    throw new StickerError(
      `"${sticker.label}" is no longer hosted and there is no local copy to restore it from`,
    );
  }

  const url = await wapi.upload({
    base64: Buffer.from(bytes).toString("base64"),
    mimetype: "image/webp",
    fileName: "sticker.webp",
  });
  await query("update stickers set url = $2 where id = $1", [numeric, url]);
  console.log(`[stickers] re-uploaded ${sticker.id} after its URL went dead`);
  return url;
};

/**
 * The same promise as `liveUrl`, for the sound. The stored link is tried first and the bytes
 * are uploaded again when it has died; a sticker with no sound is the caller's mistake.
 */
export const liveSoundUrl = async (sticker: Sticker): Promise<string> => {
  const numeric = parseId(sticker.id)!;
  const rows = await query<{ sound_url: string | null }>(
    "select sound_url from stickers where id = $1",
    [numeric],
  );
  const stored = rows[0]?.sound_url;

  if (stored) {
    const reachable = await fetch(stored, { method: "HEAD" })
      .then((r) => r.ok)
      .catch(() => false);
    if (reachable) return stored;
  }

  // Selected only now: the common case above never pulls the bytes across the wire.
  const held = await query<{ sound: Buffer | null }>(
    "select sound from stickers where id = $1",
    [numeric],
  );
  const sound = held[0]?.sound;
  if (!sound) throw new StickerError(`"${sticker.label}" has no sound`);

  const url = await uploadSound(Buffer.from(sound));
  await query("update stickers set sound_url = $2 where id = $1", [numeric, url]);
  console.log(`[stickers] re-uploaded the sound of ${sticker.id} after its URL went dead`);
  return url;
};

const uploadSound = (sound: Buffer): Promise<string> =>
  wapi.upload({
    base64: sound.toString("base64"),
    mimetype: STICKER_SOUND_MIMETYPE,
    fileName: STICKER_SOUND_FILENAME,
  });

/**
 * Older rows predate local storage. Filling them in opportunistically means the library becomes
 * portable over time rather than only from here on. Failure is ignored — it is a nicety.
 */
const backfillBytes = async (sticker: Sticker): Promise<void> => {
  if (sticker.hasBytes) return;
  try {
    const res = await fetch(sticker.url);
    if (!res.ok) return;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BYTES) return;
    await query("update stickers set bytes = $2 where id = $1 and bytes is null", [
      parseId(sticker.id),
      bytes,
    ]);
  } catch {
    /* opportunistic only */
  }
};

/** Fire-and-forget: never let a backfill delay or break a send. */
export const ensureStored = (sticker: Sticker): void => {
  void backfillBytes(sticker);
};

/**
 * Ask the model what the sticker shows, so it can be chosen by description later.
 *
 * Best-effort by design: an animated or unusual webp may be rejected, and a sticker with a dull
 * label is far better than a sticker the bot refuses to save.
 */
const describe = async (
  bytes: Buffer,
): Promise<{ label: string; description: string | null }> => {
  try {
    const result = await generateObject({
      model: openai(config.visionModel()),
      schema: z.object({
        label: z
          .string()
          .describe("Two to four words naming it, e.g. 'laughing cat' or 'thumbs up'."),
        description: z
          .string()
          .describe(
            "One sentence: what is shown, the mood, and any text in the image. This is what it will be searched by.",
          ),
      }),
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "This is a WhatsApp sticker. Name it and describe it so someone could ask for it later by meaning — the emotion it conveys matters more than fine visual detail.",
            },
            // A `file` part, not `image`: the image part type is deprecated in the SDK.
            { type: "file", data: bytes, mediaType: "image/webp" },
          ],
        },
      ],
    });
    const object = result.object;
    await usage.record({ kind: "vision", model: config.visionModel(), usage: result.usage });
    return { label: object.label.trim(), description: object.description.trim() };
  } catch (err) {
    console.warn("[stickers] could not describe:", err instanceof Error ? err.message : err);
    return { label: "sticker", description: null };
  }
};

/**
 * Upload, describe and record one finished sticker. A sticker already known by its bytes is
 * returned as-is — no second upload, no second vision call, no duplicate row.
 */
const store = async (
  chat: string,
  senderName: string,
  bytes: Buffer,
  describeFrom: Buffer,
  presetLabel?: string,
  presetDescription?: string,
  sound?: Buffer,
): Promise<Sticker> => {
  // A silent sticker hashes exactly as it always has, so no existing row changes identity.
  const hash = createHash("sha256").update(bytes);
  if (sound) hash.update(sound);
  const sha256 = hash.digest("hex");

  const already = await query<Row>(`select ${COLUMNS} from stickers where sha256 = $1`, [sha256]);
  if (already[0]) {
    const existing = toSticker(already[0]);
    // A name given explicitly now beats one guessed earlier.
    if (presetLabel && presetLabel !== existing.label) {
      return (await rename(existing.id, presetLabel)) ?? existing;
    }
    return existing;
  }

  // The decrypted URL expires in an hour, so the bytes need a permanent home.
  const url = await wapi.upload({
    base64: bytes.toString("base64"),
    mimetype: "image/webp",
    fileName: "sticker.webp",
  });
  const soundUrl = sound ? await uploadSound(sound) : null;

  const { label, description } = presetLabel
    ? { label: presetLabel, description: presetDescription ?? null }
    : await describe(describeFrom);

  const inserted = await query<Row>(
    `insert into stickers (chat, sha256, url, label, description, added_by, bytes, sound, sound_url)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict (sha256) do nothing
     returning ${COLUMNS}`,
    [chat, sha256, url, label, description, senderName, bytes, sound ?? null, soundUrl],
  );

  if (inserted[0]) {
    console.log(`[stickers] saved [${inserted[0].id}] ${label} from ${senderName}`);
    return toSticker(inserted[0]);
  }

  // Lost a race with a concurrent delivery; the winner's row is the answer.
  const raced = await query<Row>(`select ${COLUMNS} from stickers where sha256 = $1`, [sha256]);
  if (!raced[0]) throw new StickerError("could not save the sticker");
  return toSticker(raced[0]);
};

/**
 * What a new sticker should sound like.
 *
 *   a Buffer    this sound, already encoded by `toStickerSound`
 *   "own"       whatever the source itself carries — a video's soundtrack, cut to the length
 *               of the sticker made from it
 *   undefined   nothing
 *
 * "own" is allowed to find nothing. Plenty of videos have no audio stream — everything from
 * the GIF tray is an mp4 without one — and that is not a failure of the sticker, so it comes
 * out silent and `hasSound` on the result tells the caller which one it got. A sound somebody
 * asked for by name is different: failing to produce *that* is raised before this is reached.
 */
export type SoundChoice = Buffer | "own" | undefined;

const resolveSound = async (
  choice: SoundChoice,
  video: Buffer | undefined,
): Promise<Buffer | undefined> => {
  if (choice !== "own") return choice;
  if (!video) return undefined;
  return toStickerSound(video, STICKER_SECONDS).catch(() => undefined);
};

/**
 * A sticker already in the library, with a sound put on it.
 *
 * A new sticker rather than a change to the old one: the identity is the picture and the sound
 * together, and the silent original is still a sticker somebody may want to send. It keeps the
 * original's description — it is the same picture — so nothing is asked of a vision model.
 */
export const withSound = async (
  chat: string,
  senderName: string,
  id: string,
  sound: Buffer,
  label?: string,
): Promise<Sticker | null> => {
  const base = await byId(id);
  if (!base) return null;

  const numeric = String(parseId(base.id));
  const held = (await bytesFor([numeric])).get(numeric);
  const bytes = held ?? (await fetchMedia(await liveUrl(base))).bytes;

  return store(
    chat,
    senderName,
    bytes,
    bytes,
    label ?? base.label,
    base.description ?? undefined,
    sound,
  );
};

/**
 * Build a sticker out of an image, GIF or video someone attached, then store it.
 *
 * Unlike `capture` this one throws: it runs from a tool call, and the person asked for it, so a
 * failure needs to reach them rather than disappear into a log.
 */
export const createFrom = async (
  chat: string,
  senderName: string,
  media: Media,
  label?: string,
  sound?: SoundChoice,
): Promise<Sticker> => {
  const source = await fetchDecrypted(media.node);
  if (source.length === 0) throw new StickerError("the attachment came back empty");

  const kept = await resolveSound(sound, media.kind === "video" ? source : undefined);

  const webp = await encodeSticker(source, media.animated);
  // Vision models cannot read animated WebP, so describe a single rendered frame instead.
  const forDescription = media.animated ? await firstFrame(source) : webp;

  return store(chat, senderName, webp, forDescription, label, undefined, kept);
};

/**
 * Build a sticker from a URL — a GIF someone linked, or one the model found by searching.
 *
 * Whether it animates is decided from the bytes rather than the URL: plenty of CDNs serve a GIF
 * as `application/octet-stream`, and a `.gif` in a path proves nothing.
 */
export const createFromUrl = async (
  chat: string,
  senderName: string,
  url: string,
  label?: string,
  sound?: SoundChoice,
): Promise<Sticker> => {
  const { bytes, contentType } = await fetchMedia(url);
  return createFromBytes(chat, senderName, bytes, contentType, label, sound);
};

/**
 * The same, for bytes that are already here — a clip cut from a YouTube video, which arrives
 * through its own guarded download rather than as a link somebody typed.
 */
export const createFromBytes = async (
  chat: string,
  senderName: string,
  bytes: Buffer,
  contentType: string,
  label?: string,
  sound?: SoundChoice,
): Promise<Sticker> => {
  const animated = looksAnimated(bytes, contentType);
  /**
   * A linked clip can have a soundtrack; a GIF or a picture has nothing to offer. Decided by
   * ruling pictures out rather than ruling video in, for the same reason `looksAnimated` reads
   * the bytes: plenty of CDNs serve an mp4 as `application/octet-stream`, and trusting the
   * header would make every one of those stickers silent. Asking a file with no audio for its
   * sound just finds none.
   */
  const kept = await resolveSound(sound, contentType.startsWith("image/") ? undefined : bytes);

  const webp = await encodeSticker(bytes, animated);
  const forDescription = animated ? await firstFrame(bytes) : webp;

  return store(chat, senderName, webp, forDescription, label, undefined, kept);
};

/**
 * Steers the image model towards something that reads as a sticker rather than a picture.
 *
 * The transparent background is the load-bearing part: without it every sticker arrives as a
 * square photo with a white card behind it, which looks broken next to real ones. Drop shadows
 * and borders are ruled out for the same reason — they turn into visible rectangles once the
 * background is gone.
 */
const STICKER_STYLE =
  "Sticker art: one clear subject, centred, bold clean outlines, simple flat shapes and vivid " +
  "colours. Fully transparent background. No drop shadow, no border, no frame, no background " +
  "scenery, and no text unless the request asks for words.";

/**
 * Draw a sticker from a description.
 *
 * The counterpart to `createFromUrl`: this invents the picture rather than finding one. Better
 * for something that does not exist, worse for a specific meme or a real person, and the prompt
 * steers the model between the two.
 */
export const createFromPrompt = async (
  chat: string,
  senderName: string,
  prompt: string,
  label?: string,
  sound?: Buffer,
): Promise<Sticker> => {
  const result = await generateImage({
    model: openai.image(config.imageModel()),
    prompt: `${prompt.trim()}\n\n${STICKER_STYLE}`,
    // Square in, square out — ffmpeg only has to scale, never pad.
    size: "1024x1024",
    providerOptions: {
      openai: {
        background: "transparent",
        // png keeps the alpha channel intact on the way into ffmpeg.
        outputFormat: "png",
        quality: "medium",
      },
    },
  });

  await usage.record({
    kind: "image",
    model: config.imageModel(),
    chat,
    usage: result.usage,
  });

  const png = Buffer.from(result.image.uint8Array);
  const webp = await encodeSticker(png, false);

  /**
   * No vision call: what it depicts is exactly what was asked for, so the prompt itself is the
   * description, and a better one than a model looking at the result would write.
   */
  return store(
    chat,
    senderName,
    webp,
    webp,
    label ?? prompt.trim().slice(0, 40),
    prompt.trim(),
    sound,
  );
};

/**
 * Store a sticker that just arrived. Silent: never replies, and never throws into the webhook —
 * failing to keep a sticker must not cost the message it came with.
 */
export const capture = async (
  chat: string,
  senderName: string,
  stickerNode: Record<string, unknown>,
  soundNode?: Record<string, unknown>,
): Promise<Sticker | null> => {
  try {
    const bytes = await fetchDecrypted(stickerNode);
    if (bytes.length === 0 || bytes.length > MAX_BYTES) {
      console.warn(`[stickers] skipping, ${bytes.length} bytes`);
      return null;
    }
    const sound = soundNode ? await captureSound(soundNode) : undefined;
    return await store(chat, senderName, bytes, bytes, undefined, undefined, sound);
  } catch (err) {
    console.error("[stickers] capture failed:", err instanceof Error ? err.message : err);
    return null;
  }
};

/**
 * The sound of a sticker that just arrived, as it was sent — it is already what WhatsApp plays,
 * so re-encoding could only lose something.
 *
 * Its own decryption: the sound is a second blob with its own key, and `decrypt-media` reads it
 * as an ordinary audio message once the nested node is lifted out. A sound that cannot be
 * fetched costs the sound, not the sticker, which is kept silent instead.
 */
const captureSound = async (soundNode: Record<string, unknown>): Promise<Buffer | undefined> => {
  try {
    const sound = await fetchDecrypted({ audioMessage: soundNode });
    if (sound.length === 0 || sound.length > MAX_SOUND_BYTES) {
      console.warn(`[stickers] keeping it silent, the sound is ${sound.length} bytes`);
      return undefined;
    }
    return sound;
  } catch (err) {
    console.warn(
      "[stickers] keeping it silent, could not fetch the sound:",
      err instanceof Error ? err.message : err,
    );
    return undefined;
  }
};
