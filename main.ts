// A working token-radar-01 entry (Node 22, standard library only).
//
// The program reads the sealed snapshot from /input/snapshot.json (or --input <file|dir>), scores
// every pre-token protocol with the model in lib/model.ts, writes the ranked board to
// /output/board.json, and copies this repository's dashboard/ and screenshots/ to /output. Last, it
// writes /output/dossier.json, the summary the judge reads, with the vendored make.fun library.
// Before it exits it re-checks its own output against the gate's seven rows, so a bad board fails
// here, on this machine, instead of at the grade.
//
// The dashboard is a static page, no framework and no network: dashboard/index.html, dashboard/app.css
// and dashboard/app.js read /output/data.js, which this program writes from the same board.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/** Copy one directory's regular files into `to`, skipping names that start with a dot. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

/** The pixel size of a PNG or JPEG buffer, or null when it cannot be read. */
function imageSize(buf: Buffer): { w: number; h: number } | null {
  if (buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && buf.length >= 24) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf.subarray(0, 2).toString('hex') === 'ffd8') {
    let at = 2;
    while (at + 9 < buf.length) {
      if (buf[at] !== 0xff) return null;
      const marker = buf[at + 1]!;
      const len = buf.readUInt16BE(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { h: buf.readUInt16BE(at + 5), w: buf.readUInt16BE(at + 7) };
      }
      at += 2 + len;
    }
  }
  return null;
}

/** The gate's seven rows, re-checked here from the files just written. */
function selfCheck(): string[] {
  const bad: string[] = [];
  const dashDir = join(out, 'dashboard');
  const dashFiles = readdirSync(dashDir).filter((n) => statSync(join(dashDir, n)).isFile());
  if (!dashFiles.includes('index.html')) bad.push('dashboard_files: no index.html');
  if (!dashFiles.some((n) => n.endsWith('.css'))) bad.push('dashboard_files: no .css file');
  if (!dashFiles.some((n) => n.endsWith('.js'))) bad.push('dashboard_files: no .js file');
  if (dashFiles.length > 400) bad.push(`dashboard_files: ${dashFiles.length} files`);
  const dashBytes = dashFiles.reduce((sum, n) => sum + statSync(join(dashDir, n)).size, 0);
  if (dashBytes > 4_194_304) bad.push(`dashboard_files: ${dashBytes} bytes`);
  for (const n of dashFiles) {
    const text = readFileSync(join(dashDir, n), 'utf8');
    if (/(?:src|href)\s*=\s*["']https?:\/\//i.test(text) || /from\s+["']https?:\/\//.test(text)) bad.push(`dashboard_files: ${n} names a network address`);
  }
  const boardText = readFileSync(join(out, 'board.json'), 'utf8');
  const parsed = JSON.parse(boardText) as { rows?: unknown[] };
  const rows = Array.isArray(parsed.rows) ? parsed.rows : [];
  if (rows.length < 100 || rows.length > 4000) bad.push(`board_file: ${rows.length} rows`);
  if (Buffer.byteLength(boardText, 'utf8') > 8_388_608) bad.push('board_file: over 8 MiB');
  const shotDir = join(out, 'screenshots');
  const shotFiles = readdirSync(shotDir).filter((n) => !n.startsWith('.') && statSync(join(shotDir, n)).isFile());
  if (shotFiles.length < 3 || shotFiles.length > 4) bad.push(`screenshots: ${shotFiles.length} images`);
  for (const n of shotFiles) {
    const buf = readFileSync(join(shotDir, n));
    if (buf.length > 524_288) bad.push(`screenshots: ${n} is ${buf.length} bytes`);
    if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' && buf.subarray(0, 3).toString('hex') !== 'ffd8ff') {
      bad.push(`screenshots: ${n} is not a whole PNG or JPEG`);
    }
    const size = imageSize(buf);
    if (size === null) bad.push(`screenshots: ${n} has no readable size`);
    else if (Math.max(size.w, size.h) > 1440 || Math.min(size.w, size.h) < 800) {
      bad.push(`screenshots: ${n} is ${size.w}x${size.h}`);
    }
  }
  const dossier = readFileSync(join(out, 'dossier.json'), 'utf8');
  const rebuilt = buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } });
  if (dossier !== rebuilt) bad.push('dossier_matches: the dossier is not what buildDossier writes');
  if (Buffer.byteLength(dossier, 'utf8') > 1_572_864) bad.push('dossier_matches: the dossier is over 1.5 MiB');
  return bad;
}

const failures = selfCheck();
if (failures.length > 0) {
  for (const f of failures) process.stderr.write(`token radar: self-check failed: ${f}\n`);
  process.exit(1);
}

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside)\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (${readdirSync(join(out, 'dashboard')).length} files), ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n` +
    `token radar: self-check passed: 7 of 7 gate rows hold\n`,
);
