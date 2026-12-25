import { mkdir, writeFile, readFile, stat, rename, unlink } from "fs/promises";
import { readFileSync } from "node:fs";
import { join } from "path";
import { createHash } from "crypto";
import { getVoiceName, type VoiceConfig } from "../voice-config.js";
import { NARRATION_PROCESSING_VERSION } from "../narration-manifest.js";

const CACHE_DIR = ".demo-reel-cache/voice";
const VOICE_CACHE_VERSION = NARRATION_PROCESSING_VERSION;

function fileFingerprint(path: string): string {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16);
  } catch {
    return path;
  }
}

export function cacheKey(text: string, voice: VoiceConfig): string {
  // Each part is appended only when present, so keys for providers without it
  // stay byte-identical to previously cached ones.
  const language = "language" in voice && voice.language ? `|${voice.language}` : "";
  const instruct = "instruct" in voice && voice.instruct ? `|instruct:${voice.instruct}` : "";
  const reference =
    "referenceText" in voice && voice.referenceText ? `|reference:${voice.referenceText}` : "";
  const file =
    "voicePath" in voice && typeof voice.voicePath === "string"
      ? `|file:${fileFingerprint(voice.voicePath)}`
      : "";
  return createHash("sha256")
    .update(
      `${VOICE_CACHE_VERSION}|${text}|${voice.provider}|${getVoiceName(voice)}|${voice.speed}${language}${instruct}${reference}${file}`,
    )
    .digest("hex")
    .slice(0, 16);
}

export async function getCached(key: string): Promise<Buffer | null> {
  const path = join(process.cwd(), CACHE_DIR, `${key}.mp3`);
  try {
    await stat(path);
    return await readFile(path);
  } catch {
    return null;
  }
}

export async function setCache(key: string, audio: Buffer): Promise<void> {
  const dir = join(process.cwd(), CACHE_DIR);
  await mkdir(dir, { recursive: true });
  const finalPath = join(dir, `${key}.mp3`);
  const tmpPath = join(dir, `${key}.${process.pid}.tmp.mp3`);
  await writeFile(tmpPath, audio);
  try {
    await rename(tmpPath, finalPath);
  } catch (error) {
    await unlink(tmpPath).catch((cleanupError: unknown) => {
      console.warn(
        `Warning: failed to remove temp cache file ${tmpPath}: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
      );
    });
    throw error;
  }
}
