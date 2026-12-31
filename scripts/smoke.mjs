// 端到端冒烟测试（连接码模式）：
// agent 启动生成连接码 -> 网页端凭码接入 -> 终端收发 -> 缓冲回放 -> 同码占用 -> 离线状态
// 用法：先 `npm run dev` 启动本地 Worker，再另开终端执行 `npm run smoke`
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import WebSocket from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = (process.env.TERMCATU_BASE || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const WS_BASE = BASE.replace(/^http/, 'ws');
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MARKER = 'TERMCATU_E2E_OK_' + Math.random().toString(36).slice(2, 8);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const children = [];

function check(name, ok, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) failures++;
}

async function waitFor(fn, timeoutMs = 15000, interval = 200) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await sleep(interval);
  }
  return null;
}

function randomCode() {
  let s = '';
  for (let i = 0; i < 12; i++) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return s;
}

function startAgent(extra = []) {
  const proc = spawn(process.execPath, ['agent/agent.js', '--server', BASE, ...extra], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.log = '';
  proc.stdout.on('data', (d) => (proc.log += d.toString()));
  proc.stderr.on('data', (d) => (proc.log += d.toString()));
  proc.exited = new Promise((resolve) => proc.on('exit', (code) => resolve(code)));
  children.push(proc);
  return proc;
}

async function waitCode(proc, timeout = 12000) {
  return waitFor(() => {
    const m = proc.log.match(/(?:连接码|Code)\s*:\s+([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})/);
    return m ? m[1].replace(/-/g, '') : null;
  }, timeout, 100);
}

function openWeb(code) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${WS_BASE}/ws/web?code=${encodeURIComponent(code)}`);
    ws.binaryType = 'nodebuffer';
    const ctx = { ws, chunks: [], controls: [], closed: null, httpStatus: null, opened: false };
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(ctx);
    };
    ctx.output = () => Buffer.concat(ctx.chunks).toString('utf8');
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        ctx.chunks.push(data);
        return;
      }
      const s = data.toString();
      if (s === 'pong') return;
      try {
        ctx.controls.push(JSON.parse(s));
      } catch {}
    });
    ws.on('close', (c) => {
      ctx.closed = c;
      finish();
    });
    ws.on('open', () => {
      ctx.opened = true;
      finish();
    });
    ws.on('unexpected-response', (_req, res) => {
      ctx.httpStatus = res.statusCode;
      finish();
    });
    ws.on('error', () => {});
  });
}

const hasControl = (ctx, pred) => ctx.controls.some(pred);

async function main() {
  // 1. agent 启动并生成连接码
  const agent1 = startAgent();
  const code1 = await waitCode(agent1);
  check('agent 启动生成 12 位连接码', Boolean(code1), code1 ? `code=${code1}` : '\n' + agent1.log);

  // 2. 格式非法的连接码被 Worker 直接拒绝
  const bad = await openWeb('not-a-code');
  check('格式错误的连接码被拒绝 (HTTP 400)', bad.httpStatus === 400, `status=${bad.httpStatus}`);

  // 3. 格式正确但无人使用的连接码
  const unknownCode = randomCode();
  const preUnknown = await fetch(`${BASE}/api/room?code=${unknownCode}`);
  check('不存在的连接码预检返回 404', preUnknown.status === 404, `status=${preUnknown.status}`);
  const preBad = await fetch(`${BASE}/api/room?code=bad`);
  check('格式错误的连接码预检返回 400', preBad.status === 400, `status=${preBad.status}`);

  const unknown = await openWeb(unknownCode);
  const unknownErr = await waitFor(() => unknown.controls.find((m) => m.type === 'error'), 5000);
  check(
    '直接连不存在的连接码会收到 error 帧 (no_agent)',
    unknown.opened && unknownErr?.reason === 'no_agent',
    `reason=${unknownErr?.reason}`,
  );
  unknown.ws.close();

  // 4. 正确连接码 -> 在线
  const web = await openWeb(code1);
  const online = await waitFor(() => web.controls.find((m) => m.type === 'status' && m.agent === true), 8000);
  check('网页端输入连接码后双方连通', web.opened && Boolean(online), online?.meta ? `name=${online.meta.name}` : '');

  // 5. 输入命令 -> PTY -> 回流
  const cmd = process.platform === 'win32' ? `Write-Output ${MARKER}\r` : `echo ${MARKER}\r`;
  web.ws.send(Buffer.from(cmd, 'utf8'));
  const gotOutput = await waitFor(() => web.output().includes(MARKER), 20000);
  check('命令经 PTY -> Worker -> 浏览器 回流', Boolean(gotOutput), gotOutput ? '' : `\n${JSON.stringify(web.output().slice(-300))}\n${agent1.log}`);

  // 6. resize
  web.ws.send(JSON.stringify({ type: 'resize', cols: 100, rows: 30 }));
  await sleep(500);
  check('resize 控制帧正常处理', web.ws.readyState === WebSocket.OPEN);

  // 7. 新连接回放缓冲
  const web2 = await openWeb(code1);
  const replay = await waitFor(() => web2.output().includes(MARKER), 8000);
  check('新连接自动回放最近输出', Boolean(replay));
  web2.ws.close();

  // 8. 心跳自动应答
  const pong = await new Promise((resolve) => {
    const onMsg = (d, isBinary) => {
      if (!isBinary && d.toString() === 'pong') {
        web.ws.off('message', onMsg);
        resolve(true);
      }
    };
    web.ws.on('message', onMsg);
    web.ws.send('ping');
    setTimeout(() => resolve(false), 5000);
  });
  check('应用层心跳 ping -> pong', pong);

  // 9. 重启 shell 后继续交互
  web.ws.send(JSON.stringify({ type: 'restart' }));
  await sleep(1500);
  const marker2 = MARKER + '_2';
  web.ws.send(Buffer.from(process.platform === 'win32' ? `Write-Output ${marker2}\r` : `echo ${marker2}\r`, 'utf8'));
  const got2 = await waitFor(() => web.output().includes(marker2), 20000);
  check('restart 后新 shell 可继续交互', Boolean(got2), got2 ? '' : `\n${JSON.stringify(web.output().slice(-300))}`);
  web.ws.close();

  // 10. 同码占用：后启动的 agent 顶掉先启动的
  const code2 = randomCode();
  const agentA = startAgent(['--code', code2]);
  await waitFor(() => agentA.log.includes('已连接服务器'), 10000);
  const webC = await openWeb(code2);
  await waitFor(() => webC.controls.find((m) => m.type === 'status' && m.agent === true), 8000);

  const agentB = startAgent(['--code', code2]);
  const aExit = await Promise.race([agentA.exited, sleep(8000).then(() => 'timeout')]);
  check('同一连接码后启动的 agent 顶掉旧的（旧进程退出）', aExit === 1, `old exit=${aExit}`);
  await waitFor(() => agentB.log.includes('已连接服务器'), 10000);

  const webCOnline = await waitFor(() => webC.controls.filter((m) => m.type === 'status').some((m) => m.agent === true), 5000);
  check('新 agent 接管后连接码仍可用', Boolean(webCOnline));

  // 11. agent 断开 -> 网页端收到离线状态
  agentB.kill();
  const offlineSeen = await waitFor(
    () => webC.controls.some((m) => m.type === 'status' && m.agent === false),
    10000,
  );
  check('agent 断开后网页端收到离线状态', Boolean(offlineSeen));
  webC.ws.close();

  // 12. 已存在的连接码在 agent 临时离线期间仍允许网页端连接（等待 agent 重连，而不是报无效）
  agent1.kill();
  await sleep(800);
  const webOld = await openWeb(code1);
  const oldStatus = await waitFor(() => webOld.controls.find((m) => m.type === 'status'), 6000);
  check(
    '已用过的连接码在 agent 离线时返回离线状态而非"无效"',
    webOld.opened && oldStatus?.agent === false && !hasControl(webOld, (m) => m.type === 'error'),
  );
  webOld.ws.close();

  // 13. agent 重新启动会生成新的连接码
  const agentNew = startAgent();
  const codeNew = await waitCode(agentNew);
  check('agent 重启后生成新的连接码', Boolean(codeNew) && codeNew !== code1, codeNew ? `new=${codeNew}` : '');
  agentNew.kill();

  console.log(failures === 0 ? '\n全部通过 ✅' : `\n${failures} 项失败 ❌`);
  process.exit(failures === 0 ? 0 : 1);
}

process.on('exit', () => {
  for (const p of children) {
    try {
      p.kill();
    } catch {}
  }
});

main().catch((err) => {
  console.error('smoke failed:', err);
  process.exit(1);
});
