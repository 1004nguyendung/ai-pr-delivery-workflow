/**
 * Shared POSIX process-group & Windows tree-kill lifecycle helpers.
 */

import { execFileSync, type ChildProcess } from "node:child_process";

export function isProcessGroupAlive(child: ChildProcess): boolean {
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException)?.code === "EPERM";
    }
  }
  return child.exitCode === null && child.signalCode === null;
}

export function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, signal);
    } else if (process.platform === "win32" && child.pid) {
      // On Windows, child.kill("SIGTERM") terminates cmd.exe immediately and orphans
      // grandchild servers; always tree-kill via taskkill /T /F so no ports leak.
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 5000,
      });
    } else {
      child.kill(signal);
    }
  } catch {
    // Process group already exited
  }
}

export function waitForProcessGroupExit(
  child: ChildProcess,
  timeoutMs: number,
  { keepAlive = false }: { keepAlive?: boolean } = {}
): Promise<boolean> {
  if (!isProcessGroupAlive(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      child.off("close", onClose);
      resolve(ok);
    };
    const onClose = (): void => {
      if (!isProcessGroupAlive(child)) finish(true);
    };
    const poll = setInterval(() => {
      if (!isProcessGroupAlive(child)) finish(true);
    }, 50);
    if (!keepAlive) poll.unref();
    const timer = setTimeout(() => finish(!isProcessGroupAlive(child)), timeoutMs);
    if (!keepAlive) timer.unref();
    child.once("close", onClose);
  });
}

export async function terminateProcessGroupGracefully(
  child: ChildProcess,
  graceMs = 2000
): Promise<{ exitedGracefully: boolean }> {
  if (!isProcessGroupAlive(child)) return { exitedGracefully: true };
  signalProcessGroup(child, "SIGTERM");
  const exited = await waitForProcessGroupExit(child, graceMs, { keepAlive: true });
  if (!exited) {
    signalProcessGroup(child, "SIGKILL");
    await waitForProcessGroupExit(child, 500, { keepAlive: true });
    return { exitedGracefully: false };
  }
  return { exitedGracefully: true };
}
