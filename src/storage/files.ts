import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export function fail(statusCode: number, code: string, message: string): never {
  throw Object.assign(new Error(message), { statusCode, code });
}

export function fileError(error: unknown): never {
  if (error && typeof error === 'object' && 'statusCode' in error) throw error;
  switch ((error as NodeJS.ErrnoException)?.code) {
    case 'ENOENT':
    case 'ENOTDIR': fail(404, 'NOT_FOUND', '文件已移动或不存在，请检查目录');
    case 'ENOSPC':
    case 'SQLITE_FULL': fail(507, 'NO_SPACE', '空间不足，已停止保存');
    case 'EACCES':
    case 'EPERM': fail(403, 'FORBIDDEN', '无权访问该文件');
    case 'EBUSY': fail(423, 'BUSY', '文件正在使用，请稍后重试');
    default: fail(500, 'FILE_ERROR', '本地文件操作失败，请检查权限与磁盘状态');
  }
}

export function hash(bytes: string | Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

export const identity = (s: BigIntStats) => s.dev.toString(16) + '-' + s.ino.toString(16);
export const norm = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name;

export function inside(root: string, filename: string) {
  const rel = path.relative(root, filename);
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

export function validName(part: string) {
  return !!part && !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/i.test(part);
}

// Reject even in-root junctions. Never accept user input as an absolute path.
export async function checkPath(root: string, filename: string, rootIdentity?: string, checkResolved?: (filename: string) => void) {
  if (!inside(root, filename)) fail(403, 'OUTSIDE', '路径超出授权目录');
  const {stat:parent,resolved:canonicalRoot} = await checkedRoot(root);
  if (rootIdentity && identity(parent) !== rootIdentity) fail(403, 'ROOT_CHANGED', '目录身份已改变');
  let current = root;
  for (const part of path.relative(root, filename).split(path.sep)) {
    if (!validName(part)) fail(403, 'BAD_PATH', '不允许的路径');
    current = path.join(current, part);
    const s = await lstat(current, { bigint: true });
    if (s.isSymbolicLink() || (current !== filename && !s.isDirectory())) {
      fail(403, 'LINK', '不能访问链接或重解析目录');
    }
    if (current === filename && (!s.isFile() || s.nlink !== 1n)) {
      fail(403, 'LINK', '仅允许访问无硬链接的普通文件');
    }
  }
  const resolved = await realpath(filename);
  // The OS's canonical path is the containment witness, not JavaScript's
  // Unicode lowercase comparison (which can merge distinct NTFS directories).
  const prefix=canonicalRoot.endsWith(path.sep)?canonicalRoot:canonicalRoot+path.sep;
  if(!resolved.startsWith(prefix))fail(403,'OUTSIDE','文件不在授权目录');
  if (norm(resolved) !== norm(filename)) fail(403, 'REDIRECT', '文件发生重定向');
  checkResolved?.(resolved);
  return lstat(filename, { bigint: true });
}

async function checkedRoot(root: string) {
  const s = await lstat(root, {bigint:true});
  if (!s.isDirectory() || s.isSymbolicLink()) fail(403,'BAD_ROOT','根目录包含链接或已被重定向');
  const resolved=await realpath(root);
  if (norm(resolved)!==norm(root)) {
    fail(403, 'BAD_ROOT', '根目录包含链接或已被重定向');
  }
  return {stat:s,resolved};
}
export async function checkRoot(root:string) {return (await checkedRoot(root)).stat;}

export async function stableRead(root: string, filename: string, maxBytes: number, rootIdentity?: string, checkResolved?: (filename: string) => void) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await delay(80 * attempt);
    const before = await checkPath(root, filename, rootIdentity, checkResolved);
    const handle = await open(filename, 'r');
    try {
      const s = await handle.stat({ bigint: true });
      if (!s.isFile() || s.nlink !== 1n || identity(s) !== identity(before)) continue;
      // Bound even if another process grows the file between stat and read.
      const bytes = Buffer.alloc(Math.min(maxBytes, Number(s.size)));
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      const after = await checkPath(root, filename, rootIdentity, checkResolved);
      if (offset !== bytes.length || identity(s) !== identity(after) || s.size !== after.size ||
          s.mtimeNs !== after.mtimeNs || s.ctimeNs !== after.ctimeNs) continue;
      const large = s.size > BigInt(maxBytes);
      const baseRev = identity(s) + ':' + hash(bytes) + (large ? ':' + s.size + ':' + s.mtimeNs : '');
      return { bytes, stat: s, baseRev, large };
    } finally {
      await handle.close();
    }
  }
  fail(423, 'UNSTABLE', '文件正在变化，请稍后重试');
}

export function decode(bytes: Buffer, large = false) {
  const bom = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]));
  let warning = large ? '超过大小限制，仅显示文件开头' : '';
  let raw: string;
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: large });
    if (raw.includes('\0')) warning = '疑似二进制文件，禁止写入';
  } catch {
    warning = '无法严格解码为 UTF-8，禁止写入';
    raw = new TextDecoder().decode(bytes);
  }
  const crlf = raw.includes('\r\n');
  const lf = /(^|[^\r])\n/.test(raw);
  const cr = /\r(?!\n)/.test(raw);
  if (!warning && Number(crlf) + Number(lf) + Number(cr) > 1) warning = '混合换行符，请先在外部统一换行';
  return {
    text: raw.replace(/\r\n?/g, '\n'),
    format: { bom, eol: crlf ? '\r\n' : cr ? '\r' : '\n', finalNewline: /[\r\n]$/.test(raw) },
    warning: warning || undefined,
  };
}

export function encode(text: string, format: ReturnType<typeof decode>['format']) {
  if (typeof text !== 'string' || text.includes('\0') || /[\ud800-\udfff]/u.test(text)) {
    fail(422, 'BAD_TEXT', '文档包含无效字符');
  }
  return Buffer.from((format.bom ? '\uFEFF' : '') + text.replace(/\r\n?|\n/g, format.eol), 'utf8');
}

export async function durableCreate(filename: string, bytes: Buffer) {
  const handle = await open(filename, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    // The exclusive open above succeeded; this is our own incomplete file.
    await unlink(filename).catch(() => {});
    throw error;
  }
}

// File.Replace maps to ReplaceFileW. The original is opened without write sharing
// during the final hash check. The actual displaced file is separately verified.
const replaceScript = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $argsObject = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())) | ConvertFrom-Json
  foreach ($p in @($argsObject.dest, $argsObject.tmp)) {
    while ($p) {
      if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { exit 4 }
      $p = [IO.Path]::GetDirectoryName($p)
    }
  }
  $handle = [IO.File]::Open($argsObject.dest, 'Open', 'Read', [IO.FileShare]::Read -bor [IO.FileShare]::Delete)
  try {
    $actual = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($handle)).Replace('-', '')
    if ($actual -ne $argsObject.expected) { exit 2 }
    if ([IO.File]::Exists($argsObject.bak)) { exit 4 }
    [IO.File]::Replace($argsObject.tmp, $argsObject.dest, $argsObject.bak, $false)
  } finally { $handle.Dispose() }
} catch { exit 3 }
`;

export async function replaceExisting(dest: string, tmp: string, bak: string, expected: string) {
  if (process.platform !== 'win32') {
    // Test/development hosts only. Production targets Windows.
    const { copyFile, constants } = await import('node:fs/promises');
    await copyFile(dest, bak, constants.COPYFILE_EXCL);
    await rename(tmp, dest);
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const proc = spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(replaceScript, 'utf16le').toString('base64')], {
      windowsHide: true, timeout: 20_000, stdio: ['pipe', 'ignore', 'ignore'],
    });
    proc.on('error', reject);
    proc.stdin.on('error', () => { /* exit status determines replacement outcome */ });
    proc.stdin.end(Buffer.from(JSON.stringify({ dest, tmp, bak, expected })).toString('base64') + '\n');
    proc.on('close', code => {
      if (code === 0) return resolve();
      const err = code === 2 ? [409, 'CONFLICT', '磁盘版本已改变'] :
        code === 4 ? [403, 'BAD_PATH', '检测到目录重定向或备份冲突'] :
        [423, 'REPLACE_FAILED', '文件被占用或无法替换，请检查权限后重试'];
      reject(Object.assign(new Error(String(err[2])), { statusCode: err[0], code: err[1] }));
    });
  });
}
