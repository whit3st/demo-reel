#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
const violations = [];

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

const sourceFiles = [...walk(join(root, "src"))].filter((path) => path.endsWith(".ts"));
const rel = (path) => relative(root, path);

function fail(file, line, rule, detail) {
  violations.push(`${rel(file)}:${line}  [${rule}] ${detail}`);
}

// Whole-content matching for patterns whose whitespace may span lines
// (`as unknown\nas`, `catch {\n}`, `z.\nobject(`); line-local matching would
// let those spellings slip past the ratchet.
function failMatches(file, pattern, rule, detail) {
  const content = readFileSync(file, "utf8");
  for (const match of content.matchAll(pattern)) {
    fail(file, content.slice(0, match.index).split("\n").length, rule, detail);
  }
}

// 1. Strict-typing ratchet: no `any` escapes on live source.
for (const file of sourceFiles) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    if (/(?::\s*any\b|\bas\s+any\b|<any>)/.test(line)) {
      fail(file, index + 1, "no-any", "use a real type or `unknown` plus a narrowing boundary");
    }
  });
}

// 2. Pure-core barrier: modules with zero I/O must not reach for the shell.
const pureModules = [
  "src/narration-sync.ts",
  "src/narration-placement.ts",
  "src/step-duration.ts",
  "src/random.ts",
];
const shellImports = [
  /from\s+["'](?:node:)?fs(?:\/promises)?["']/,
  /from\s+["'](?:node:)?child_process["']/,
  /from\s+["']playwright["']/,
  /import\s*\(\s*["'](?:node:)?fs/,
  /import\s*\(\s*["']playwright["']/,
];
for (const module of pureModules) {
  const file = join(root, module);
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    if (shellImports.some((pattern) => pattern.test(line))) {
      fail(
        file,
        index + 1,
        "pure-core",
        `${module} must stay free of filesystem/process/browser I/O`,
      );
    }
  });
}

// 3. Schemas are the validation core; they must not depend on the runners or
//    the recording shell.
for (const file of sourceFiles.filter((path) => rel(path).startsWith("src/schemas/"))) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    if (/from\s+["'](?:playwright|(?:node:)?fs|(?:node:)?child_process)["']/.test(line)) {
      fail(file, index + 1, "cross-layer", "schemas must not import I/O or browser layers");
    }
    if (/from\s+["'][^"']*(?:video-handler|runner\/index|browser\/)["']/.test(line)) {
      fail(file, index + 1, "cross-layer", "schemas must not import runtime execution layers");
    }
  });
}

// 4. One source of truth for duration constants.
const durationOwners = new Set(["src/step-duration.ts"]);
for (const file of sourceFiles) {
  if (durationOwners.has(rel(file))) continue;
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    if (
      /\b(?:TYPING_MS_PER_CHAR|CLICK_DURATION_MS|GOTO_DURATION_MS|DEFAULT_STEP_DURATION_MS)\b/.test(
        line,
      )
    ) {
      fail(
        file,
        index + 1,
        "single-source",
        "step-duration constants live only in src/step-duration.ts",
      );
    }
  });
}

// 5. Signal teardown must go through the cleanup registry. `process.exit` is
//    allowed only at CLI boundaries and in the registry itself. The three
//    script entrypoints below are one-shot commands that never acquire a
//    pooled browser; they are explicitly allowlisted rather than orphaned.
const exitOwners = new Set([
  "src/cli.ts",
  "src/process-cleanup.ts",
  "src/script/crawl-cli.ts",
  "src/script/explore.ts",
  "src/script/voice-cli.ts",
]);
for (const file of sourceFiles) {
  if (exitOwners.has(rel(file))) continue;
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    if (/\bprocess\.exit\s*\(/.test(line)) {
      fail(file, index + 1, "cleanup-owner", "exit through the CLI/process-cleanup registry");
    }
  });
}

// 6. No suppression comments: a suppressor hides the cause instead of fixing
//    it. Use a real type or a narrow, documented boundary instead.
for (const file of sourceFiles) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    if (/@ts-(ignore|expect-error|nocheck)\b|oxlint-disable|eslint-disable/.test(line)) {
      fail(
        file,
        index + 1,
        "no-suppression",
        "fix the cause or use a typed boundary instead of suppressing",
      );
    }
  });
}

// 7. No `as unknown as` double casts: they bypass type safety in two hops.
//    Optional-peer boundaries must runtime-narrow first, then assert once
//    (see src/voice/openai.ts).
for (const file of sourceFiles) {
  failMatches(
    file,
    /as\s+unknown\s+as/g,
    "no-unsafe-cast",
    "narrow through a typed boundary, not a double cast",
  );
}

// 8. Silent catches hide failures. A comment alone is still silent
//    suppression: log the error with console.warn (and context) before
//    swallowing it and continuing with the fallback. This bans statement
//    catches whose body is only whitespace/comments (with or without a
//    binding) and promise handlers with empty/comment-only bodies.
const silentCatchDetail =
  "a comment alone is still silent suppression; log the error with console.warn + context before swallowing";
const commentOnlyBody = String.raw`(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*`;
for (const file of sourceFiles) {
  failMatches(
    file,
    new RegExp(String.raw`\bcatch\s*(?:\([^)]*\)\s*)?\{${commentOnlyBody}\}`, "g"),
    "no-empty-catch",
    silentCatchDetail,
  );
  failMatches(
    file,
    new RegExp(
      String.raw`\.catch\s*\(\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{${commentOnlyBody}\}\s*\)`,
      "g",
    ),
    "no-empty-catch",
    silentCatchDetail,
  );
}

// 9. No ffprobe: ffmpeg-static ships no ffprobe binary, so any ffprobe call is
//    an assumption that breaks in packaged runs. Measure durations with the
//    bundled ffmpeg through src/ffmpeg/utils.ts instead.
for (const file of sourceFiles) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    if (/ffprobe/.test(line)) {
      fail(
        file,
        index + 1,
        "no-ffprobe",
        "measure durations with the bundled ffmpeg via src/ffmpeg/utils.ts; ffmpeg-static ships no ffprobe",
      );
    }
  });
}

// 10. Config schemas must be strict so unknown keys are rejected rather than
//     silently stripped. Applies to the schema barrel and the voice config.
const strictSchemaFiles = sourceFiles.filter(
  (path) => rel(path).startsWith("src/schemas/") || rel(path) === "src/voice-config.ts",
);
for (const file of strictSchemaFiles) {
  failMatches(
    file,
    /z\s*\.\s*object\s*\(/g,
    "strict-schemas",
    "use z.strictObject so unknown config keys are rejected, not silently stripped",
  );
}

// 11. Environment reads are confined to deliberate boundary modules. New env
//     reads must be added here explicitly rather than scattered through src.
const envBoundaryAllowlist = new Set([
  "src/browser/launcher.ts",
  "src/piper.ts",
  "src/voice/elevenlabs.ts",
  "src/voice/piper.ts",
  "src/voice/python-worker.ts",
]);
for (const file of sourceFiles) {
  if (envBoundaryAllowlist.has(rel(file))) continue;
  failMatches(
    file,
    /process\.env\b/g,
    "env-boundary",
    "read env only in the allowlisted boundary modules",
  );
}

if (violations.length > 0) {
  console.error(`Architecture ratchet failed with ${violations.length} violation(s):\n`);
  for (const violation of violations) console.error(`  ${violation}`);
  console.error("\nFix the code or update scripts/check-architecture.mjs deliberately.");
  process.exit(1);
}

console.log(
  `Architecture ratchet passed (${sourceFiles.length} files): no-any, pure-core, cross-layer, single-source, cleanup-owner, no-suppression, no-unsafe-cast, no-empty-catch, no-ffprobe, strict-schemas, env-boundary enforced.`,
);
