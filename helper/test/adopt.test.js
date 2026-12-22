import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { adoptSession, findSession } from '../src/adopt.js';
import { fakeDb } from './fake-db.js';

const config = { deviceId: 'mac', ownerId: 'owner' };
const SESSION = '11111111-2222-3333-4444-555555555555';
const COPY = '99999999-2222-3333-4444-555555555555';
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-')));

/** A saved transcript as Claude Code files it: under a folder name made from the starting folder. */
function transcript(cwd, sessionId = SESSION) {
  const claudeDir = fs.mkdtempSync(path.join(root, 'claude-'));
  const dir = path.join(claudeDir, 'projects', cwd.replace(/[^a-z0-9]/gi, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const lines = [{ type: 'mode' }, { type: 'user', cwd }, { type: 'user', cwd: path.join(cwd, 'deeper') }];
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return claudeDir;
}

/** A fake `claude` that records how it was called and prints the given result. */
function fakeClaude(result, exitCode = 0) {
  const dir = fs.mkdtempSync(path.join(root, 'bin-'));
  const file = path.join(dir, 'claude');
  const seen = path.join(dir, 'seen.json');
  fs.writeFileSync(
    file,
    `#!${process.execPath}
require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
process.stdout.write(${JSON.stringify(JSON.stringify(result))});
process.exitCode = ${exitCode};
`,
    { mode: 0o755 },
  );
  return { file, seen: () => (fs.existsSync(seen) ? JSON.parse(fs.readFileSync(seen, 'utf8')) : null) };
}

const work = fs.mkdtempSync(path.join(root, 'work-'));

test('adopting a session forks it and adds a chat that continues the copy', async () => {
  const db = fakeDb({ conversations: [], events: [] });
  const claude = fakeClaude({ type: 'result', session_id: COPY, result: 'We were fixing tests.' });
  const out = await adoptSession(db, config, { sessionId: SESSION, title: 'Tests', claudePath: claude.file, claudeDir: transcript(work) });

  const { args, cwd } = claude.seen();
  assert.equal(cwd, work);
  assert.equal(args[args.indexOf('--resume') + 1], SESSION);
  assert.ok(args.includes('--fork-session'));
  assert.equal(args[args.indexOf('--tools') + 1], '');
  const [conv] = db.tables.conversations;
  assert.equal(conv.claude_session_id, COPY);
  assert.equal(conv.cwd, work);
  assert.equal(conv.device_id, 'mac');
  assert.equal(conv.user_id, 'owner');
  assert.equal(conv.status, 'idle');
  assert.equal(conv.title, 'Tests');
  assert.equal(db.tables.events[0].body.text, 'We were fixing tests.');
  assert.equal(db.tables.events[0].conversation_id, conv.id);
  assert.equal(out.sessionId, COPY);
});

test('a session started in the home folder is stored without a folder', async () => {
  const db = fakeDb({ conversations: [], events: [] });
  const claude = fakeClaude({ type: 'result', session_id: COPY, result: 'ok' });
  await adoptSession(db, config, { sessionId: SESSION, claudePath: claude.file, claudeDir: transcript(work), home: work });
  assert.equal(db.tables.conversations[0].cwd, null);
});

test('nothing is run or added without a transcript, a folder or a proper id', async () => {
  const db = fakeDb({ conversations: [], events: [] });
  const claude = fakeClaude({ type: 'result', session_id: COPY, result: 'ok' });
  const adopt = (sessionId, claudeDir) => adoptSession(db, config, { sessionId, claudePath: claude.file, claudeDir });
  await assert.rejects(adopt('../../etc', transcript(work)), /Usage/);
  await assert.rejects(adopt(COPY, transcript(work)), /No saved session/);
  await assert.rejects(adopt(SESSION, transcript(path.join(root, 'gone'))), /no longer exists/);
  assert.equal(claude.seen(), null);
  assert.equal(db.tables.conversations.length, 0);
});

test('a copy that fails says why and adds nothing', async () => {
  const db = fakeDb({ conversations: [], events: [] });
  const claude = fakeClaude({ type: 'result', is_error: true, result: 'Claude usage limit reached', session_id: COPY }, 1);
  await assert.rejects(
    adoptSession(db, config, { sessionId: SESSION, claudePath: claude.file, claudeDir: transcript(work) }),
    /nothing was added: Claude usage limit reached/,
  );
  assert.equal(db.tables.conversations.length, 0);
});

test('the folder is the one the transcript is filed under', () => {
  assert.equal(findSession(SESSION, transcript(work)).cwd, work);
});
