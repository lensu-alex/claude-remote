// Notices when this process can no longer reach the database although the laptop can, and replaces it.
// Node can keep reusing a connection that died (seen after a network change), and then every request
// fails for weeks while a freshly started process would work at once.

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const PROBE = fileURLToPath(new URL('./probe.js', import.meta.url));
const REMOTE = fileURLToPath(new URL('../bin/remote.js', import.meta.url));

/**
 * `alive()` is called after each successful heartbeat, `check()` on a timer. Time without a success is
 * counted rather than failures: a request on a dead connection can hang for minutes before it fails.
 */
export function createWatchdog({ now = Date.now, everyMs, stuckMs, gapMs, restartedAt = 0, busy, probe, restart }) {
  let aliveAt = now();
  let checkedAt = now();
  let probedAt = 0;
  let working = false;
  return {
    alive() {
      aliveAt = now();
    },
    async check() {
      const time = now();
      // A long gap between checks means the laptop slept; the silence before it says nothing.
      if (time - checkedAt > everyMs * 4) aliveAt = time;
      checkedAt = time;
      if (working || busy() || time - aliveAt < stuckMs) return;
      if (time - restartedAt < gapMs || time - probedAt < everyMs * 4) return;
      working = true;
      probedAt = time;
      try {
        const seen = aliveAt;
        const verdict = await probe();
        // No answer means the network or the database is down, which a restart would not fix.
        if (!verdict || busy() || aliveAt !== seen) return;
        restartedAt = now();
        await restart(verdict);
      } finally {
        working = false;
      }
    },
  };
}

/** One read in a fresh process: 'active' or 'inactive' (this laptop's row), or null without an answer. */
export function probeDatabase({ timeoutMs = 30_000 } = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [PROBE], { timeout: timeoutMs, killSignal: 'SIGKILL' }, (error, stdout) => {
      const word = String(stdout).trim();
      resolve(!error && (word === 'active' || word === 'inactive') ? word : null);
    });
  });
}

/**
 * Starts a new helper the way `remote on` does and waits for it to say it is up.
 * 'ready': it took over. 'stopped': someone turned it off meanwhile. 'failed': keep the old one.
 */
export function replaceSelf({ pidFile, env = process.env, script = REMOTE, timeoutMs = 90_000 }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, 'run'], {
      detached: true,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      env: { ...env, CLAUDE_REMOTE_RESTARTED_AT: String(Date.now()) },
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const finish = (result) => {
      clearTimeout(timer);
      child.removeAllListeners();
      child.on('error', () => {});
      if (child.connected) child.disconnect();
      child.unref();
      // The pid file must name whichever helper is left running.
      if (result === 'failed') fs.writeFileSync(pidFile, String(process.pid));
      resolve(result);
    };
    // Written at once, so `remote on` and `remote off` never find a gap between the two.
    if (child.pid) fs.writeFileSync(pidFile, String(child.pid));
    child.on('message', (message) => message === 'ready' && finish('ready'));
    child.on('error', () => finish('failed'));
    child.on('exit', (code, signal) => finish(signal === 'SIGTERM' || signal === 'SIGINT' || code === 0 ? 'stopped' : 'failed'));
  });
}
