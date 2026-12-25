import { TerminalRoom } from './room.js';

export { TerminalRoom };

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

// 连接码字母表：去掉容易混淆的 I / O / 0 / 1
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LEN = 12;

/** 把用户输入的各种写法（小写、带不带横线/空格）统一成 12 位大写码；不合法返回 null。 */
function normalizeCode(input) {
  if (typeof input !== 'string') return null;
  const s = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.length !== CODE_LEN) return null;
  for (const ch of s) {
    if (!CODE_ALPHABET.includes(ch)) return null;
  }
  return s;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    try {
      // 预检连接码：网页端在建立 WebSocket 前先问一下这个码是否存在
      if (pathname === '/api/room' && request.method === 'GET') {
        const code = normalizeCode(url.searchParams.get('code') || '');
        if (!code) return json({ error: 'bad code' }, 400);
        const st = await env.ROOM.get(env.ROOM.idFromName('room:' + code)).status();
        return json(st, st.exists ? 200 : 404);
      }

      if (pathname === '/ws/web' || pathname === '/ws/agent') {
        const code = normalizeCode(url.searchParams.get('code') || '');
        if (!code) return new Response('连接码格式不正确', { status: 400 });
        // 连接码本身就是房间名：同一台电脑的 agent 和网页端用同一个码落到同一个 Durable Object
        return await env.ROOM.get(env.ROOM.idFromName('room:' + code)).fetch(request);
      }

      if (pathname.startsWith('/ws/') || pathname.startsWith('/api/')) {
        return new Response('not found', { status: 404 });
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      console.error('worker error', err?.stack || err);
      return new Response('internal error', { status: 500 });
    }
  },
};
