// The whole restart with real processes: `remote run` against a local HTTP/2 server that goes silent
// on the connections it already has, as happened after a network change.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http2 from 'node:http2';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REMOTE = fileURLToPath(new URL('../bin/remote.js', import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what, check, ms = 30_000) => {
  for (const end = Date.now() + ms; !check(); await sleep(100)) assert.ok(Date.now() < end, `timed out: ${what}`);
};
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

let openssl = true;
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' });
} catch {
  openssl = false;
}

test('a helper stuck on a dead connection replaces itself and reports again', { skip: !openssl && 'needs openssl', timeout: 90_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restart-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });

  // Stand-ins, so the test never touches this laptop's real sleep settings or Claude.
  for (const name of ['caffeinate', 'sudo', 'systemd-inhibit', 'claude']) {
    fs.writeFileSync(path.join(dir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }

  const sessions = new Set();
  const deaf = new WeakSet();
  let heartbeats = 0;
  const server = http2.createSecureServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert), allowHTTP1: true }, (req, res) => {
    req.resume();
    if (deaf.has(req.stream?.session)) return;
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (req.url.startsWith('/auth/')) return send(200, { id: 'owner', user_metadata: {} });
    if (req.url.startsWith('/storage/')) return send(200, []);
    const device = req.url.startsWith('/rest/v1/devices');
    if (device && req.method === 'PATCH' && req.url.includes('select=active')) {
      heartbeats += 1;
      return send(200, [{ active: true }]);
    }
    if (req.method === 'GET') return send(200, device ? [{ active: true }] : []);
    return send(204);
  });
  server.on('session', (session) => {
    sessions.add(session);
    session.on('error', () => {});
    session.on('close', () => sessions.delete(session));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    supabaseUrl: `https://127.0.0.1:${server.address().port}`, secretKey: 'test', publicKey: 'test', deviceId: 'mac',
    deviceName: 'Test', ownerId: '00000000-0000-0000-0000-000000000001', claudePath: path.join(dir, 'claude'),
    heartbeatMs: 300, stuckMs: 2000, restartGapMs: 60_000,
  }));
  const logFile = path.join(dir, 'helper.log');
  const log = () => fs.readFileSync(logFile, 'utf8');
  const pidNow = () => Number(fs.readFileSync(path.join(dir, 'helper.pid'), 'utf8'));
  const env = { ...process.env, CLAUDE_REMOTE_HOME: dir, NODE_EXTRA_CA_CERTS: cert, PATH: `${dir}:${process.env.PATH}` };
  delete env.CLAUDE_REMOTE_RESTARTED_AT;
  const out = fs.openSync(logFile, 'a');
  const first = spawn(process.execPath, [REMOTE, 'run'], { env, stdio: ['ignore', out, out] });
  const pids = new Set([first.pid]);

  t.after(async () => {
    try {
      pids.add(pidNow());
    } catch {}
    for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
    for (const session of sessions) session.destroy();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await until('first heartbeats', () => heartbeats >= 2);
  for (const session of sessions) deaf.add(session);
  const before = heartbeats;

  await until('the old helper to go', () => first.exitCode !== null);
  assert.equal(first.exitCode, 0, log());
  const second = pidNow();
  pids.add(second);
  assert.notEqual(second, first.pid);
  await until('the new helper to report', () => heartbeats >= before + 3);
  assert.ok(alive(second));
  assert.match(log(), /restarting the helper/);
  assert.equal(log().match(/ on: "Test"/g).length, 2);

  process.kill(second, 'SIGTERM');
  await until('the new helper to stop', () => !alive(second));
  assert.ok(!fs.existsSync(path.join(dir, 'helper.pid')));
  t.diagnostic(log().replace(/^\S+ /gm, '').trim().split('\n').join(' | '));
});
