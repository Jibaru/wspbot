import "server-only";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ffmpeg, FfmpegError, inScratch } from "./ffmpeg";

/**
 * Encoding audio the way WhatsApp voice notes are actually encoded.
 *
 * This exists because of a bug worth remembering: the bot originally sent mp3, which plays
 * perfectly in WhatsApp Web and often not at all in the mobile app. The browser will decode
 * whatever the OS can; the app expects a voice note to be Opus in an Ogg container and does not
 * reliably fall back. "It works on my screen" hid it completely.
 *
 * The four settings below are the format, not preferences:
 *
 *   libopus   the codec WhatsApp voice notes use
 *   ogg       the container it is carried in
 *   48000 Hz  Opus's native rate; anything else is resampled on the way in
 *   1 channel voice notes are mono, and stereo doubles the size for nothing
 */

export const VOICE_NOTE_MIMETYPE = "audio/ogg";
export const VOICE_NOTE_FILENAME = "voice.ogg";

/** Speech at 32k mono is transparent enough; the ceiling is WhatsApp's patience, not fidelity. */
const BITRATE = "32k";

export const toVoiceNote = async (source: Buffer): Promise<Buffer> =>
  inScratch(async (dir) => {
    const input = join(dir, "input");
    const output = join(dir, VOICE_NOTE_FILENAME);
    await writeFile(input, source);

    await ffmpeg([
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", input,
      "-vn",
      "-c:a", "libopus",
      "-b:a", BITRATE,
      "-ar", "48000",
      "-ac", "1",
      // Tunes the encoder for speech rather than music.
      "-application", "voip",
      "-f", "ogg",
      output,
    ]);

    return readFile(output);
  });

/**
 * The sound a sticker carries — WhatsApp's "audio sticker", in beta since November 2026.
 *
 * On the wire it is an ordinary sticker with a second, separately encrypted audio blob beside
 * it, and that blob is the same thing a voice note is: Opus in Ogg. What differs is everything
 * around it, and each difference below is somebody else's debugging session:
 *
 *   the mimetype   on the message has to name the codec — `audio/ogg; codecs=opus` — or the
 *                  sticker arrives and stays silent, with no error anywhere. wapi writes that
 *                  itself when it builds the message; the upload is plain `audio/ogg`, the
 *                  same as a voice note, because that is only where the bytes wait.
 *   -map 0:a:0   takes the first audio stream and nothing else. An mp3 with cover art becomes
 *                  an Ogg with a Theora stream in it under ffmpeg's defaults, and that did not
 *                  play. `-vn` alone is not the same instruction.
 *   audio, 64k     a sticker's sound is an effect or a clip of a video as often as speech, and
 *                  the voip tuning that suits a voice note smears those.
 *
 * The limits are observations, not a specification: one tester saw the sound stop playing
 * somewhere between 952KB and 983KB, and the app's own editor stops at ten seconds. Ten seconds
 * at 64k is about 100KB, so the duration is the limit that ever binds; the byte ceiling is
 * checked anyway because a sticker that arrives mute is indistinguishable from a broken one.
 */
export const STICKER_SOUND_MIMETYPE = "audio/ogg";
export const STICKER_SOUND_FILENAME = "sticker.ogg";
export const STICKER_SOUND_MAX_SECONDS = 10;
export const STICKER_SOUND_MAX_BYTES = 900 * 1024;

const STICKER_SOUND_BITRATE = "64k";

/**
 * `seconds` exists for a sticker made from a video: the picture is cut to six seconds, and a
 * sound that runs on for four more is describing something nobody is shown.
 */
export const toStickerSound = async (
  source: Buffer,
  seconds: number = STICKER_SOUND_MAX_SECONDS,
): Promise<Buffer> =>
  inScratch(async (dir) => {
    const input = join(dir, "input");
    const output = join(dir, STICKER_SOUND_FILENAME);
    await writeFile(input, source);

    await ffmpeg([
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", input,
      // Fails, rather than writing an empty file, when the source has no sound at all.
      "-map", "0:a:0",
      "-t", String(Math.min(seconds, STICKER_SOUND_MAX_SECONDS)),
      "-c:a", "libopus",
      "-b:a", STICKER_SOUND_BITRATE,
      "-ar", "48000",
      "-ac", "1",
      "-application", "audio",
      "-f", "ogg",
      output,
    ]);

    const bytes = await readFile(output);
    if (bytes.length > STICKER_SOUND_MAX_BYTES) {
      throw new FfmpegError("the sound is too large for a sticker to carry");
    }
    return bytes;
  });
