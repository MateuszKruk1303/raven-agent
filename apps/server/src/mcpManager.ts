/**
 * Local MCP process manager.
 *
 * Tracks child processes spawned by the server for "local" MCP servers.
 * All state is in-memory; it resets on server restart.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Walk up from `startDir` until we find a directory containing `bun.lock`.
 * Falls back to `startDir` if not found (shouldn't happen in normal usage).
 */
function findProjectRoot(startDir: string): string {
  let dir = startDir;
  while (true) {
    if (existsSync(path.join(dir, 'bun.lock'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return startDir; // reached filesystem root
    dir = parent;
  }
}

/** Absolute path to the monorepo root. */
const PROJECT_ROOT = process.env['RAVEN_ROOT'] ?? findProjectRoot(process.cwd());

/**
 * Resolve the HTTP entry point for a local MCP app by name.
 * Convention: apps/{appName}/src/http.ts
 */
export function resolveAppScript(appName: string): string {
  return path.join(PROJECT_ROOT, 'apps', appName, 'src', 'http.ts');
}

const processes = new Map<string, ChildProcess>();
/** Last N lines of output collected per process, surfaced on crash */
const outputBuffers = new Map<string, string[]>();

const MAX_OUTPUT_LINES = 30;

export interface SpawnOptions {
  serverId: string;
  /** App directory name under /apps, e.g. "files-mcp" */
  appName: string;
  port: number;
  /** Additional environment variables passed to the child process */
  env?: Record<string, string>;
}

/** Spawn a local MCP server process using bun. */
export function spawnMcp({ serverId, appName, port, env = {} }: SpawnOptions): void {
  if (processes.has(serverId)) {
    throw new Error(`MCP server ${serverId} is already running`);
  }

  const scriptPath = resolveAppScript(appName);

  if (!existsSync(scriptPath)) {
    throw new Error(`App script not found: ${scriptPath}`);
  }

  const proc = spawn('bun', ['run', scriptPath], {
    env: {
      ...process.env,
      ...env,
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false,
  });

  const lines: string[] = [];
  outputBuffers.set(serverId, lines);

  const collect = (data: Buffer) => {
    for (const line of data.toString().split('\n')) {
      if (line) lines.push(line);
      if (lines.length > MAX_OUTPUT_LINES) lines.shift();
    }
  };

  proc.stdout?.on('data', (d: Buffer) => {
    collect(d);
    process.stdout.write(`[mcp:${serverId}] ${d.toString()}`);
  });
  proc.stderr?.on('data', (d: Buffer) => {
    collect(d);
    process.stderr.write(`[mcp:${serverId}] ${d.toString()}`);
  });
  proc.on('exit', (code) => {
    process.stderr.write(`[mcp:${serverId}] exited (code=${code})\n`);
    processes.delete(serverId);
  });
  proc.on('error', (err) => {
    process.stderr.write(`[mcp:${serverId}] error: ${err.message}\n`);
    processes.delete(serverId);
  });

  processes.set(serverId, proc);
}

/** Kill a running local MCP server process. */
export function killMcp(serverId: string): void {
  const proc = processes.get(serverId);
  if (!proc) return;
  proc.kill('SIGTERM');
  processes.delete(serverId);
  outputBuffers.delete(serverId);
}

/** Returns whether a local MCP server is currently running. */
export function isMcpRunning(serverId: string): boolean {
  return processes.has(serverId);
}

/** Returns the last captured output lines for a server (useful for crash diagnostics). */
export function getLastOutput(serverId: string): string[] {
  return outputBuffers.get(serverId) ?? [];
}

/** Returns a map of { serverId → "running" | "stopped" } for all tracked servers. */
export function getLiveStatuses(serverIds: string[]): Record<string, 'running' | 'stopped'> {
  const result: Record<string, 'running' | 'stopped'> = {};
  for (const id of serverIds) {
    result[id] = processes.has(id) ? 'running' : 'stopped';
  }
  return result;
}

/** Gracefully stop all running processes (called on server shutdown). */
export function killAll(): void {
  for (const [id, proc] of processes) {
    proc.kill('SIGTERM');
    processes.delete(id);
    outputBuffers.delete(id);
  }
}
