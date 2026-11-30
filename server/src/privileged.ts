// Host-side privileged handlers.
//
// The only handler packs this panel's own source tree into a zip so the
// settings page can offer a one-click "download source package" for the
// user's GitHub repo (Oracle-mianban). The include/exclude rules below are
// deliberate: only repo-ready source files are packed. Runtime data is
// never included — no app.db (tenancy credentials live there), no real
// standalone/config.json, no .env, no private keys, no node_modules, no
// build output.

import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import {
  definePrivilegedContracts,
  definePrivilegedHandlers,
  z,
} from "@hatch/space-sdk";

export const privileged = definePrivilegedContracts({
  buildSourcePackage: {
    request: z.object({}),
    response: z.object({
      filename: z.string(),
      contentBase64: z.string(),
      fileCount: z.number(),
      totalBytes: z.number(),
    }),
    timeoutMs: 60000,
  },
});

/* ---------------- source tree discovery ---------------- */

const ROOT_MARKERS = ["space.json", "standalone/executor.mjs", "client/src/App.tsx"];

async function isArtifactRoot(dir: string): Promise<boolean> {
  for (const marker of ROOT_MARKERS) {
    try {
      const s = await stat(join(dir, marker));
      if (!s.isFile()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function findArtifactRoot(): Promise<string> {
  const starts: string[] = [];
  try {
    starts.push(dirname(fileURLToPath(import.meta.url)));
  } catch {
    // import.meta.url unavailable — fall through to cwd / env candidates.
  }
  starts.push(process.cwd());
  const slug = process.env.HATCH_SPACE_SLUG;
  const home = process.env.HOME;
  if (slug && home) starts.push(join(home, "workspace", "ts-spaces", slug));

  for (const start of starts) {
    let dir = start;
    for (let i = 0; i < 10; i++) {
      if (await isArtifactRoot(dir)) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error("找不到源码目录，无法生成源码包");
}

/* ---------------- include / exclude rules ---------------- */

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".space-build",
  ".space-build-cvm",
  ".harness",
  "audits",
  "dist",
  "dist-cvm",
  ".generated",
  "__pycache__",
]);

const SKIP_RELS = new Set([
  "standalone/config.json",
  "standalone/state.json",
  "standalone/logs.jsonl",
  "icon.webp",
  ".xmds-icon",
  // Builder-harness docs, not product source for the repo.
  "AGENTS.md",
  "DATA-PLAN.md",
]);

function skipFile(rel: string, name: string): boolean {
  if (SKIP_RELS.has(rel)) return true;
  if (name === ".env") return true;
  if (name.startsWith("app.db")) return true;
  if (name.includes(".tsbuildinfo")) return true;
  if (name.endsWith(".pem") || name.endsWith(".key")) return true;
  return false;
}

interface SourceFile {
  rel: string; // posix-style path inside the zip, without the top folder
  abs: string;
  mtime: Date;
}

async function collectFiles(root: string): Promise<SourceFile[]> {
  const out: SourceFile[] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = relative(root, abs).split(sep).join("/");
      if (skipFile(rel, entry.name)) continue;
      const s = await stat(abs);
      if (s.size > 8 * 1024 * 1024) continue; // never pack oversized blobs
      out.push({ rel, abs, mtime: s.mtime });
    }
  }
  await walk(root);
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return out;
}

/* ---------------- minimal zip writer (deflate, UTF-8 names) ---------------- */

const CRC_TABLE: number[] = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table.push(c >>> 0);
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = (CRC_TABLE[(crc ^ (buf[i] as number)) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const time =
    (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date =
    ((Math.max(0, d.getFullYear() - 1980) & 0x7f) << 9) |
    ((d.getMonth() + 1) << 5) |
    d.getDate();
  return { time, date };
}

function buildZip(files: { name: string; data: Uint8Array; mtime: Date }[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const crc = crc32(file.data);
    const compressed = deflateRawSync(file.data);
    const method = compressed.length < file.data.length ? 8 : 0;
    const payload = method === 8 ? compressed : file.data;
    const { time, date } = dosDateTime(file.mtime);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 filename flag
    local.setUint16(8, method, true);
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, payload.length, true);
    local.setUint32(22, file.data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, payload);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, method, true);
    cen.setUint16(12, time, true);
    cen.setUint16(14, date, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, payload.length, true);
    cen.setUint32(24, file.data.length, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);

    offset += 30 + nameBytes.length + payload.length;
  }

  const centralStart = offset;
  let centralSize = 0;
  for (const c of central) centralSize += c.length;
  chunks.push(...central);

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, centralStart, true);
  chunks.push(new Uint8Array(end.buffer));

  const total = chunks.reduce((n, c) => n + c.length, 0);
  const zip = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    zip.set(c, pos);
    pos += c.length;
  }
  return zip;
}

/* ---------------- handler ---------------- */

export const privilegedHandlers = definePrivilegedHandlers(privileged, {
  async buildSourcePackage() {
    const root = await findArtifactRoot();
    const files = await collectFiles(root);
    if (files.length === 0) throw new Error("源码目录是空的，无法生成源码包");

    const packed: { name: string; data: Uint8Array; mtime: Date }[] = [];
    let totalBytes = 0;
    for (const f of files) {
      const data = new Uint8Array(await readFile(f.abs));
      totalBytes += data.length;
      packed.push({ name: `Oracle-mianban/${f.rel}`, data, mtime: f.mtime });
    }
    const zip = buildZip(packed);
    return {
      filename: "Oracle-mianban-source.zip",
      contentBase64: Buffer.from(zip).toString("base64"),
      fileCount: packed.length,
      totalBytes,
    };
  },
});
