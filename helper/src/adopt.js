// `remote adopt`: continue a chat that was started in a terminal from the phone, as a copy of it.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { childEnv } from './runner.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROMPT =
  'This is now a copy of the chat, used from the phone app. Background jobs stay with the terminal session: ' +
  'do not restart or stop them. Say in a few lines where we are.';

const defaultClaudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

/** The saved transcript of a session and the folder it was started in. */
export function findSession(sessionId, claudeDir = defaultClaudeDir()) {
  const projects = path.join(claudeDir, 'projects');
  let names = [];
  try {
    names = fs.readdirSync(projects);
  } catch {}
  const name = names.find((n) => fs.existsSync(path.join(projects, n, `${sessionId}.jsonl`)));
  if (!name) throw new Error(`No saved session ${sessionId} on this laptop (looked in ${projects}).`);
  const file = path.join(projects, name, `${sessionId}.jsonl`);
  // Claude Code files a session under its starting folder; later lines may name other folders.
  let first = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    let cwd;
    try {
      cwd = JSON.parse(line).cwd;
    } catch {
      continue;
    }
    if (!cwd) continue;
    first ??= cwd;
    if (cwd.replace(/[^a-z0-9]/gi, '-') === name) return { file, cwd };
  }
  if (!first) throw new Error(`Cannot tell which folder the session was started in (${file}).`);
  return { file, cwd: first };
}

/** Runs one reply without any tools on a fork, so the original session is only read. */
function fork(claudePath, sessionId, cwd) {
  const args = ['-p', PROMPT, '--resume', sessionId, '--fork-session', '--tools', '', '--strict-mcp-config', '--output-format', 'json'];
  return new Promise((resolve, reject) => {
    const child = execFile(
      claudePath,
      args,
      { cwd, env: childEnv(), maxBuffer: 50_000_000, timeout: 10 * 60_000 },
      (error, stdout, stderr) => {
        let result = null;
        try {
          const out = JSON.parse(stdout);
          result = Array.isArray(out) ? out.find((m) => m.type === 'result') : out;
        } catch {}
        if (!error && result?.session_id && result.session_id !== sessionId && !result.is_error) return resolve(result);
        const why = result?.result || stderr.trim().split('\n').slice(-3).join('\n') || error?.message || 'no new session came back';
        reject(new Error(`Could not copy the session, nothing was added: ${why}`));
      },
    );
    child.stdin?.end();
  });
}

export async function adoptSession(db, config, { sessionId, title, claudePath, claudeDir, home = os.homedir() }) {
  if (!UUID.test(sessionId ?? '')) throw new Error('Usage: remote adopt <session-id> [title]');
  const { cwd } = findSession(sessionId, claudeDir);
  if (!fs.existsSync(cwd)) throw new Error(`The folder ${cwd}, where the session was started, no longer exists.`);
  const result = await fork(claudePath || config.claudePath || 'claude', sessionId, cwd);
  const { data: row, error } = await db
    .from('conversations')
    .insert({
      user_id: config.ownerId,
      device_id: config.deviceId,
      cwd: cwd === home ? null : cwd,
      claude_session_id: result.session_id,
      title: title || 'From the terminal',
      status: 'idle',
      last_text: 'Copied from the terminal',
    })
    .select()
    .maybeSingle();
  if (error || !row) {
    throw new Error(`The session was copied (${result.session_id}) but the chat could not be added: ${error?.message ?? 'no row'}`);
  }
  const added = await db
    .from('events')
    .insert({ conversation_id: row.id, user_id: config.ownerId, kind: 'text', body: { text: String(result.result ?? '') } });
  if (added.error) throw new Error(`The chat was added, but not its summary: ${added.error.message}`);
  return { conversationId: row.id, sessionId: result.session_id, cwd };
}
