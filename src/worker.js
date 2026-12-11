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
    this.env = env;
    this.waiting = null;
    this.clients = new Map();
    this.reports = [];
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
      this.reports.push(report);
      this.reports = this.reports.slice(-500);
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/admin/login" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const expected = this.env.ADMIN_PASSWORD;
      if (!expected || body.password !== expected) {
        return Response.json({ error: "بيانات الدخول غير صحيحة" }, { status: 401 });
      }
      const token = crypto.randomUUID() + crypto.randomUUID();
      this.adminToken = token;
      return Response.json({ token });
    }
    if (url.pathname === "/api/admin/reports") {
      const token = request.headers.get("Authorization") || "";
      if (!this.adminToken || token !== this.adminToken) {
        return Response.json({ error: "غير مصرح" }, { status: 401 });
      }
      return Response.json({ reports: this.reports });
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
      this.clients.set(id, server);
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
