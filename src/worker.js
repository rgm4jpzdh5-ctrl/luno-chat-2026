import { DurableObject } from "cloudflare:workers";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("WebSocket upgrade required", { status: 426 });
      }
      const id = env.LOBBY.idFromName("global-lobby");
      return env.LOBBY.get(id).fetch(request);
    }
    if (url.pathname.startsWith("/api/")) {
      const id = env.LOBBY.idFromName("global-lobby");
      return env.LOBBY.get(id).fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.waiting = null;
    this.clients = new Map();
  }

  async isAdmin(request) {
    const session = await this.ctx.storage.get("admin_session");
    const token = (request.headers.get("Authorization") || "").replace(/^Bearer\\s+/i, "");
    return Boolean(session && session.token === token && session.expiresAt > Date.now());
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/api/report" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const report = {
        id: crypto.randomUUID(),
        reason: String(body.reason || "غير محدد").slice(0, 300),
        details: String(body.details || "").slice(0, 1000),
        createdAt: new Date().toISOString()
      };
      const reports = await this.ctx.storage.get("reports") || [];
      reports.push(report);
      await this.ctx.storage.put("reports", reports.slice(-1000));
      return Response.json({ ok: true });
    }

    if (url.pathname === "/api/admin/login" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const expected = this.env.ADMIN_PASSWORD;
      if (!expected || typeof body.password !== "string" || body.password !== expected) {
        return Response.json({ error: "بيانات الدخول غير صحيحة" }, { status: 401 });
      }
      const token = crypto.randomUUID() + crypto.randomUUID();
      await this.ctx.storage.put("admin_session", {
        token,
        expiresAt: Date.now() + 12 * 60 * 60 * 1000
      });
      return Response.json({ token, expiresIn: 43200 });
    }

    if (url.pathname === "/api/admin/logout" && request.method === "POST") {
      if (!(await this.isAdmin(request))) {
        return Response.json({ error: "انتهت الجلسة أو الدخول غير مصرح" }, { status: 401 });
      }
      await this.ctx.storage.delete("admin_session");
      return Response.json({ ok: true });
    }

    if (url.pathname === "/api/admin/reports" && request.method === "GET") {
      if (!(await this.isAdmin(request))) {
        return Response.json({ error: "انتهت الجلسة أو الدخول غير مصرح" }, { status: 401 });
      }
      const reports = await this.ctx.storage.get("reports") || [];
      return Response.json({ reports: reports.slice().reverse() });
    }

    if (url.pathname.startsWith("/api/admin/reports/") && request.method === "DELETE") {
      if (!(await this.isAdmin(request))) {
        return Response.json({ error: "انتهت الجلسة أو الدخول غير مصرح" }, { status: 401 });
      }
      const reportId = decodeURIComponent(url.pathname.split("/").pop());
      const reports = await this.ctx.storage.get("reports") || [];
      const updated = reports.filter(report => report.id !== reportId);
      await this.ctx.storage.put("reports", updated);
      return Response.json({ ok: true, deleted: reports.length - updated.length });
    }

    if (url.pathname === "/ws") return this.connect(request);
    return new Response("Not found", { status: 404 });
  }

  connect(request) {
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    const id = crypto.randomUUID();
    this.clients.set(id, server);
    server.send(JSON.stringify({ type: "status", value: "connected" }));

    if (this.waiting && this.waiting !== id && this.clients.has(this.waiting)) {
      const otherId = this.waiting;
      this.waiting = null;
      const room = crypto.randomUUID();
      this.clients.get(id).send(JSON.stringify({ type: "matched", room }));
      this.clients.get(otherId).send(JSON.stringify({ type: "matched", room }));
      this.rooms ||= new Map();
      this.rooms.set(id, otherId);
      this.rooms.set(otherId, id);
    } else {
      this.waiting = id;
      server.send(JSON.stringify({ type: "searching" }));
    }

    server.addEventListener("message", event => {
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.type === "next") {
        const peerId = this.rooms?.get(id);
        if (peerId) {
          const peer = this.clients.get(peerId);
          try { peer?.send(JSON.stringify({ type: "ended" })); } catch {}
          this.rooms.delete(peerId);
          this.rooms.delete(id);
        }
        this.clients.delete(id);
        try { server.close(); } catch {}
        return;
      }
      if (data.type === "message") {
        const text = String(data.text || "").trim().slice(0, 2000);
        if (!text) return;
        const peerId = this.rooms?.get(id);
        const peer = peerId && this.clients.get(peerId);
        try { peer?.send(JSON.stringify({ type: "message", text, from: "stranger" })); } catch {}
      }
    });

    const cleanup = () => {
      this.clients.delete(id);
      if (this.waiting === id) this.waiting = null;
      const peerId = this.rooms?.get(id);
      if (peerId) {
        const peer = this.clients.get(peerId);
        try { peer?.send(JSON.stringify({ type: "ended" })); } catch {}
        this.rooms.delete(peerId);
        this.rooms.delete(id);
      }
    };
    server.addEventListener("close", cleanup);
    server.addEventListener("error", cleanup);
    return new Response(null, { status: 101, webSocket: client });
  }
}
