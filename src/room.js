import { DurableObject } from 'cloudflare:workers';

/**
 * 每个连接码对应一个 DO 实例，在网页端与 agent 之间转发，并保留最近输出供重连回放。
 * 连接码 = 房间密钥：agent 用码接入，网页端输入同一个码即可进入。
 */
const MAX_BUFFER = 256 * 1024;

export class TerminalRoom extends DurableObject {
  _meta = null;
  buffer = [];
  bufferSize = 0;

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

  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const role = url.pathname === '/ws/agent' ? 'agent' : 'web';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const meta = await this.loadMeta();

    // 这个连接码从来没有任何 agent 接入过：直接告诉网页端无效
    if (role === 'web' && !meta && this.ctx.getWebSockets('agent').length === 0) {
      this.ctx.acceptWebSocket(server, ['web']);
      server.serializeAttachment({ role: 'web' });
      try {
        server.send(JSON.stringify({ type: 'error', reason: 'no_agent' }));
      } catch {}
      return new Response(null, { status: 101, webSocket: client });
    }

    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role });

    if (role === 'agent') {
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
      // 新打开 / 重连的网页端：先发状态，再回放缓冲输出
      const online = this.ctx.getWebSockets('agent').length > 0;
      try {
        server.send(
          JSON.stringify({ type: 'status', agent: online, meta, bufferBytes: this.bufferSize || 0 }),
        );
      } catch {}
      if (this.buffer.length) {
        try {
          server.send(this.concatBuffer());
        } catch {}
      } else if (online) {
        // 回放缓冲是内存态，DO 休眠/重启后会丢失；此时让 agent 触发一次终端重绘，
        // 否则网页端刷新后只能看到黑屏，要按回车 shell 才会重新输出提示符。
        for (const a of this.ctx.getWebSockets('agent')) {
          try {
            a.send(JSON.stringify({ type: 'redraw' }));
          } catch {}
        }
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
          const meta = await this.saveMeta({
            name: m.name || '未命名终端',
            host: m.host,
            os: m.os,
            shell: m.shell,
            cwd: m.cwd,
          });
          this.broadcastWeb(JSON.stringify({ type: 'status', agent: true, meta }));
          // 首个提示符可能在 WebSocket 建立前就已输出而被丢弃；缓冲为空时让 agent 触发一次重绘
          if (this.buffer.length === 0) this.sendToAgent(JSON.stringify({ type: 'redraw' }));
        } else if (m.type === 'exit') {
          this.broadcastWeb(JSON.stringify({ type: 'exit', code: m.code ?? null }));
        } else {
          this.broadcastWeb(message);
        }
      } else {
        const bytes = message instanceof Uint8Array ? message : new Uint8Array(message);
        this.pushBuffer(bytes);
        for (const w of this.ctx.getWebSockets('web')) {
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
    if (att.role !== 'agent') return;
    const remaining = this.ctx.getWebSockets('agent').filter((s) => s !== ws).length;
    if (remaining > 0) return;
    this.broadcastWeb(JSON.stringify({ type: 'status', agent: false, meta: this._meta }));
  }

  async webSocketError(ws, error) {
    console.error('websocket error', error?.message || error);
  }

  // ---------- 内部工具 ----------

  pushBuffer(bytes) {
    this.buffer.push(bytes);
    this.bufferSize += bytes.byteLength;
    while (this.bufferSize > MAX_BUFFER && this.buffer.length > 1) {
      const dropped = this.buffer.shift();
      this.bufferSize -= dropped.byteLength;
    }
    // 单块超大时直接截断保留尾部
    if (this.buffer.length === 1 && this.buffer[0].byteLength > MAX_BUFFER) {
      const tail = this.buffer[0].slice(this.buffer[0].byteLength - MAX_BUFFER);
      this.buffer = [tail];
      this.bufferSize = tail.byteLength;
    }
  }

  concatBuffer() {
    if (this.buffer.length === 1) return this.buffer[0];
    const out = new Uint8Array(this.bufferSize);
    let offset = 0;
    for (const chunk of this.buffer) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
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
