import { DurableObject } from 'cloudflare:workers';

/**
 * 每个连接码对应一个 DO 实例，只负责在网页端与 agent 之间转发、维护在线状态。
 * 终端回放缓冲保存在 agent 端：新网页接入时由 agent 把最近输出发回来，DO 不存终端内容。
 * 连接码 = 房间密钥：agent 用码接入，网页端输入同一个码即可进入。
 */
export class TerminalRoom extends DurableObject {
  _meta = null;
  _proto = 0;

  constructor(ctx, env) {
    super(ctx, env);
    // 心跳 "ping" -> "pong" 由运行时自动应答，不会唤醒休眠中的 DO，也不计费。
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** 给 Worker 的预检用：这个连接码是否存在过、电脑端是否在线 */
  async status() {
    const meta = await this.loadMeta();
    const online = this.ctx.getWebSockets('agent').length > 0;
    return { exists: Boolean(meta) || online, online };
  }

  async loadMeta() {
    if (!this._meta) this._meta = (await this.ctx.storage.get('meta')) || null;
    return this._meta;
  }

  async saveMeta(patch) {
    const prev = (await this.loadMeta()) || {};
    this._meta = { ...prev, ...patch, updatedAt: Date.now() };
    await this.ctx.storage.put('meta', this._meta);
    return this._meta;
  }

  /** agent 协议版本：2 支持由 agent 推送回放缓冲；旧版（hello 不带 proto）视为 1 */
  async loadProto() {
    if (!this._proto) {
      const v = await this.ctx.storage.get('agentProto');
      this._proto = Number(v) >= 2 ? 2 : 1;
    }
    return this._proto;
  }

  async saveProto(v) {
    this._proto = Number(v) >= 2 ? 2 : 1;
    await this.ctx.storage.put('agentProto', this._proto);
    return this._proto;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const role = url.pathname === '/ws/agent' ? 'agent' : 'web';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const meta = await this.loadMeta();
    const online = this.ctx.getWebSockets('agent').length > 0;

    // 这个连接码从来没有任何 agent 接入过：直接告诉网页端无效
    if (role === 'web' && !meta && !online) {
      this.ctx.acceptWebSocket(server, ['web']);
      server.serializeAttachment({ role: 'web', id: '', ready: true, reset: false });
      try {
        server.send(JSON.stringify({ type: 'error', reason: 'no_agent' }));
      } catch {}
      return new Response(null, { status: 101, webSocket: client });
    }

    this.ctx.acceptWebSocket(server, [role]);

    if (role === 'agent') {
      server.serializeAttachment({ role: 'agent' });
      // 同一连接码只保留最新的 agent 连接，旧的踢掉
      for (const old of this.ctx.getWebSockets('agent')) {
        if (old !== server) {
          try {
            old.close(4001, 'replaced');
          } catch {}
        }
      }
      try {
        server.send(JSON.stringify({ type: 'welcome', role: 'agent' }));
      } catch {}
      this.broadcastWeb(JSON.stringify({ type: 'status', agent: true, meta }));
    } else {
      const id = crypto.randomUUID();
      const proto = await this.loadProto();
      // 新 agent 支持推送缓冲：先挂起该网页，等 agent 回放完再放行实时输出，保证顺序且不重复
      const waitReplay = online && proto >= 2;
      server.serializeAttachment({ role: 'web', id, ready: !waitReplay, reset: waitReplay });
      try {
        server.send(JSON.stringify({ type: 'status', agent: online, meta }));
      } catch {}
      if (waitReplay) {
        this.sendToAgent(JSON.stringify({ type: 'web_join', id }));
      } else if (online) {
        // 旧版 agent 不支持推送缓冲：让它重绘一次当前画面，避免新网页黑屏
        this.sendToAgent(JSON.stringify({ type: 'redraw' }));
      }
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const att = ws.deserializeAttachment() || {};

    if (att.role === 'agent') {
      if (typeof message === 'string') {
        let m;
        try {
          m = JSON.parse(message);
        } catch {
          return;
        }
        if (m.type === 'hello') {
          const proto = await this.saveProto(m.proto);
          const meta = await this.saveMeta({
            name: m.name || '未命名终端',
            host: m.host,
            os: m.os,
            shell: m.shell,
            cwd: m.cwd,
          });
          this.broadcastWeb(JSON.stringify({ type: 'status', agent: true, meta }));
          if (proto >= 2) {
            // agent 刚（重新）连上：让已连接的网页端重新同步一次终端输出
            for (const w of this.ctx.getWebSockets('web')) {
              const wa = w.deserializeAttachment() || {};
              if (!wa.id) continue;
              w.serializeAttachment({ ...wa, ready: false, reset: true });
              this.sendToAgent(JSON.stringify({ type: 'web_join', id: wa.id }));
            }
          } else {
            // 旧版 agent：至少触发一次重绘
            this.sendToAgent(JSON.stringify({ type: 'redraw' }));
          }
        } else if (m.type === 'exit') {
          this.broadcastWeb(JSON.stringify({ type: 'exit', code: m.code ?? null }));
        } else if (m.type === 'replay') {
          // agent 推送的回放数据：只发给目标网页端
          const target = this.findWeb(m.to);
          if (!target) return;
          const ta = target.deserializeAttachment() || {};
          try {
            if (ta.reset) {
              // 重连/重新同步时先让前端清屏，再写入回放内容，避免重复叠加
              target.serializeAttachment({ ...ta, reset: false });
              target.send(JSON.stringify({ type: 'reset' }));
            }
            const b64 = String(m.data || '');
            if (b64) target.send(base64ToBytes(b64));
          } catch {}
        } else if (m.type === 'replay_done') {
          const target = this.findWeb(m.to);
          if (!target) return;
          const ta = target.deserializeAttachment() || {};
          try {
            target.serializeAttachment({ ...ta, ready: true, reset: false });
          } catch {}
        } else {
          this.broadcastWeb(message);
        }
      } else {
        const bytes = message instanceof Uint8Array ? message : new Uint8Array(message);
        for (const w of this.ctx.getWebSockets('web')) {
          const wa = w.deserializeAttachment() || {};
          // 还在等待回放的网页端先不接收实时输出（agent 回放里已经包含这些字节）
          if (!wa.ready) continue;
          try {
            w.send(bytes);
          } catch {}
        }
      }
      return;
    }

    // 来自网页端
    if (typeof message === 'string') {
      if (message === 'ping') return; // 交给 auto response
      let m;
      try {
        m = JSON.parse(message);
      } catch {
        return;
      }
      if (m.type === 'ping') {
        try {
          ws.send(JSON.stringify({ type: 'pong', t: m.t ?? null }));
        } catch {}
        return;
      }
      if (m.type === 'resize' || m.type === 'restart') {
        this.sendToAgent(message);
      }
    } else {
      this.sendToAgent(message);
    }
  }

  async webSocketClose(ws, code, reason, wasClean) {
    // 完成关闭握手（部分运行时/本地模拟需要显式回应）
    try {
      ws.close(code && code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1000, reason || '');
    } catch {}
    const att = ws.deserializeAttachment() || {};
    if (att.role === 'web') {
      // 通知 agent 该网页端已断开，用于「3 天无人访问自动退出」判定
      if (att.id) this.sendToAgent(JSON.stringify({ type: 'web_leave', id: att.id }));
      return;
    }
    if (att.role !== 'agent') return;
    const remaining = this.ctx.getWebSockets('agent').filter((s) => s !== ws).length;
    if (remaining > 0) return;
    this.broadcastWeb(JSON.stringify({ type: 'status', agent: false, meta: await this.loadMeta() }));
  }

  async webSocketError(ws, error) {
    console.error('websocket error', error?.message || error);
  }

  // ---------- 内部工具 ----------

  findWeb(id) {
    if (!id) return null;
    for (const w of this.ctx.getWebSockets('web')) {
      const att = w.deserializeAttachment() || {};
      if (att.id === id) return w;
    }
    return null;
  }

  broadcastWeb(data) {
    for (const w of this.ctx.getWebSockets('web')) {
      try {
        w.send(data);
      } catch {}
    }
  }

  sendToAgent(data) {
    for (const a of this.ctx.getWebSockets('agent')) {
      try {
        a.send(data);
      } catch {}
    }
  }
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
