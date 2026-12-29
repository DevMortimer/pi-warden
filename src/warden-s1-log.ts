// Bounded, owner-only Warden-S1 log file handling. A leaf module: node builtins only, so the ONNX
// worker can append lifecycle lines without importing the daemon's spawn and lock machinery.
import {
  appendFileSync,
  closeSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

export const DAEMON_LOG_MAX_BYTES = 2 * 1024 * 1024;
export const DAEMON_LOG_MIN_BYTES = 1024;

export function daemonLogPath(stateDir: string): string {
  return join(stateDir, "warden-s1-daemon.log");
}

function closeFdQuiet(fd: number): boolean {
  try {
    closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

function unlinkQuiet(path: string): boolean {
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Moves the active log to `.1` now. A log larger than `limit` contributes only its newest `limit`
 * bytes, so `.1` stays bounded even when it was already oversized; returns whether a rename happened.
 */
function rotateDaemonLogNow(logPath: string, limit: number, size: number): boolean {
  const backupPath = `${logPath}.1`;
  if (size > limit) {
    const tmpPath = `${backupPath}.${process.pid}.tmp`;
    const buf = Buffer.allocUnsafe(limit);
    let bytesRead = 0;
    let srcFd: number | undefined;
    let dstFd: number | undefined;
    try {
      srcFd = openSync(logPath, "r");
      let readPos = size - limit;
      while (bytesRead < limit) {
        const n = readSync(srcFd, buf, bytesRead, limit - bytesRead, readPos + bytesRead);
        if (n <= 0) break;
        bytesRead += n;
      }
      closeSync(srcFd);
      srcFd = undefined;
      dstFd = openSync(tmpPath, "w", 0o600);
      let written = 0;
      while (written < bytesRead) {
        const n = writeSync(dstFd, buf, written, bytesRead - written);
        if (n <= 0) break;
        written += n;
      }
      closeSync(dstFd);
      dstFd = undefined;
      renameSync(tmpPath, backupPath);
      unlinkSync(logPath);
      return true;
    } catch {
      if (srcFd !== undefined) closeFdQuiet(srcFd);
      if (dstFd !== undefined) closeFdQuiet(dstFd);
      unlinkQuiet(tmpPath);
    }
  }
  try {
    renameSync(logPath, backupPath);
    return true;
  } catch {
    return unlinkQuiet(logPath);
  }
}

/**
 * Startup rotation: rotates `warden-s1-daemon.log` to `.1` once its size reaches `maxBytes`, keeping
 * the total on-disk log size at or below `2 * maxBytes`.
 */
export function rotateDaemonLogIfNeeded(logPath: string, maxBytes = DAEMON_LOG_MAX_BYTES): boolean {
  const limit = Math.max(DAEMON_LOG_MIN_BYTES, Math.floor(maxBytes));
  let size: number;
  try {
    size = statSync(logPath).size;
  } catch {
    return false;
  }
  if (size < limit) return false;
  return rotateDaemonLogNow(logPath, limit, size);
}

/**
 * Appends one line, counting its newline, to a log path that is reopened on every call: rotating by
 * rename is therefore safe for a line already written. Rotates once before the append when the line
 * would push a non-empty log past `maxBytes`, so ordinary lines keep active plus `.1` within
 * `2 * maxBytes`. A single line longer than `maxBytes` is written whole (the documented exception) and
 * is never clamped or retried through another stream. Returns false when the append fails; callers drop
 * the line.
 */
export function appendLifecycleLine(logPath: string, line: string, maxBytes = DAEMON_LOG_MAX_BYTES): boolean {
  const limit = Math.max(DAEMON_LOG_MIN_BYTES, Math.floor(maxBytes));
  const data = `${line}\n`;
  const incoming = Buffer.byteLength(data, "utf8");
  try {
    let size = 0;
    try {
      size = statSync(logPath).size;
    } catch {
      size = 0;
    }
    if (size > 0 && size + incoming > limit) rotateDaemonLogNow(logPath, limit, size);
    appendFileSync(logPath, data, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
