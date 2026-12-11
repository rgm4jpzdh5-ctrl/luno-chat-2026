import { DurableObject } from "cloudflare:workers";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/ws" || url.pathname.startsWith("/api/")) {
      if (url.pathname === "/ws" && request.headers.get("Upgrade") !== "websocket") return new Response("WebSocket upgrade required", { status: 426 });
      const id = env.LOBBY.idFromName("global-lobby");
      return env.LOBBY.get(id).fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx; this.env = env;
    this.waiting = null; this.clients = new Map(); this.rooms = new Map();
  }

  async hashIP(request) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const bytes = new TextEncoder().encode(ip);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2,"0")).join("");
  }

  async isAdmin(request) {
    const session = await this.ctx.storage.get("admin_session");
    const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    return Boolean(session && session.token === token && session.expiresAt > Date.now());
  }
  async requireAdmin(request) {
    if (await this.isAdmin(request)) return null;
    return Response.json({error:"انتهت الجلسة أو الدخول غير مصرح"},{status:401});
  }
  async settings() {
    const saved = await this.ctx.storage.get("site_settings");
    const defaults = { title:"وصل WASL", tagline:"دردشة مجهولة", welcome:"غريب اليوم، صديق بكرة", subtitle:"حديث عابر، بدون حساب وبدون تعقيد.", accent:"#a78bfa", maintenance:false };
    if (!saved) return defaults;
    return { ...defaults, ...saved, title: saved.title === "LUNO" ? "وصل WASL" : saved.title };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/config" && request.method === "GET") {
      const s = await this.settings();
      return Response.json({title:s.title,tagline:s.tagline,welcome:s.welcome,subtitle:s.subtitle,accent:s.accent,maintenance:!!s.maintenance});
    }
    if (url.pathname === "/api/report" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const report = {id:crypto.randomUUID(),reason:String(body.reason||"غير محدد").slice(0,300),details:String(body.details||"").slice(0,1000),createdAt:new Date().toISOString()};
      const reports = await this.ctx.storage.get("reports") || [];
      reports.push(report); await this.ctx.storage.put("reports",reports.slice(-1000));
      return Response.json({ok:true});
    }
    if (url.pathname === "/api/admin/login" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const expected = this.env.ADMIN_PASSWORD;
      if (!expected || typeof body.password !== "string" || body.password !== expected) return Response.json({error:"بيانات الدخول غير صحيحة"},{status:401});
      const token = crypto.randomUUID()+crypto.randomUUID();
      await this.ctx.storage.put("admin_session",{token,expiresAt:Date.now()+12*60*60*1000});
      return Response.json({token,expiresIn:43200});
    }
    if (url.pathname.startsWith("/api/admin/")) {
      const denied = await this.requireAdmin(request); if (denied) return denied;
    }
    if (url.pathname === "/api/admin/logout" && request.method === "POST") {
      await this.ctx.storage.delete("admin_session"); return Response.json({ok:true});
    }
    if (url.pathname === "/api/admin/reports" && request.method === "GET") {
      return Response.json({reports:(await this.ctx.storage.get("reports")||[]).slice().reverse()});
    }
    if (url.pathname === "/api/admin/reports" && request.method === "DELETE") {
      await this.ctx.storage.put("reports",[]); return Response.json({ok:true});
    }
    if (url.pathname.startsWith("/api/admin/reports/") && request.method === "DELETE") {
      const reportId=decodeURIComponent(url.pathname.split("/").pop());
      const reports=await this.ctx.storage.get("reports")||[];
      const updated=reports.filter(r=>r.id!==reportId); await this.ctx.storage.put("reports",updated);
      return Response.json({ok:true,deleted:reports.length-updated.length});
    }
    if (url.pathname === "/api/admin/users" && request.method === "GET") {
      return Response.json({users:[...this.clients.entries()].map(([id,u])=>({id,ipHash:u.ipHash.slice(0,16),banKey:u.ipHash,connectedAt:u.connectedAt,waiting:this.waiting===id}))});
    }
    if (url.pathname === "/api/admin/bans" && request.method === "GET") {
      return Response.json({bans:await this.ctx.storage.get("bans")||[]});
    }
    if (url.pathname === "/api/admin/bans" && request.method === "POST") {
      const body=await request.json().catch(()=>({}));
      const ipHash=String(body.ipHash||"");
      if (!/^[a-f0-9]{64}$/.test(ipHash)) return Response.json({error:"معرّف الحظر غير صالح"},{status:400});
      const bans=await this.ctx.storage.get("bans")||[];
      if (!bans.some(b=>b.ipHash===ipHash)) bans.push({ipHash,reason:String(body.reason||"حظر إداري").slice(0,200),createdAt:new Date().toISOString()});
      await this.ctx.storage.put("bans",bans);
      for (const [id,u] of this.clients) if(u.ipHash===ipHash) { try{u.socket.send(JSON.stringify({type:"banned"}));u.socket.close(1008,"Banned");}catch{} this.removeClient(id); }
      return Response.json({ok:true});
    }
    if (url.pathname.startsWith("/api/admin/bans/") && request.method === "DELETE") {
      const hash=decodeURIComponent(url.pathname.split("/").pop());
      const bans=await this.ctx.storage.get("bans")||[];
      await this.ctx.storage.put("bans",bans.filter(b=>b.ipHash!==hash));
      return Response.json({ok:true});
    }
    if (url.pathname === "/api/admin/settings" && request.method === "GET") return Response.json({settings:await this.settings()});
    if (url.pathname === "/api/admin/settings" && request.method === "PUT") {
      const body=await request.json().catch(()=>({}));
      const current=await this.settings();
      const clean={
        title:String(body.title??current.title).slice(0,40),
        tagline:String(body.tagline??current.tagline).slice(0,80),
        welcome:String(body.welcome??current.welcome).slice(0,100),
        subtitle:String(body.subtitle??current.subtitle).slice(0,180),
        accent:/^#[0-9a-fA-F]{6}$/.test(body.accent)?body.accent:current.accent,
        maintenance:typeof body.maintenance==="boolean"?body.maintenance:current.maintenance
      };
      await this.ctx.storage.put("site_settings",clean);
      return Response.json({ok:true,settings:clean});
    }
    if (url.pathname === "/ws") {
      const ipHash=await this.hashIP(request);
      const bans=await this.ctx.storage.get("bans")||[];
      if(bans.some(b=>b.ipHash===ipHash)) return new Response("تم حظرك من استخدام الموقع",{status:403});
      const settings=await this.settings();
      if(settings.maintenance) return new Response("الموقع تحت الصيانة حالياً",{status:503});
      return this.connect(request,ipHash);
    }
    return new Response("Not found",{status:404});
  }

  removeClient(id) {
    this.clients.delete(id);
    if(this.waiting===id)this.waiting=null;
    const peerId=this.rooms.get(id);
    if(peerId){const peer=this.clients.get(peerId);try{peer?.socket.send(JSON.stringify({type:"ended"}));}catch{}this.rooms.delete(peerId);this.rooms.delete(id);}
  }

  connect(request,ipHash) {
    const pair=new WebSocketPair(),client=pair[0],server=pair[1];
    server.accept();
    const id=crypto.randomUUID();
    this.clients.set(id,{socket:server,ipHash,connectedAt:new Date().toISOString()});
    server.send(JSON.stringify({type:"status",value:"connected"}));
    if(this.waiting&&this.waiting!==id&&this.clients.has(this.waiting)){
      const otherId=this.waiting;this.waiting=null;const room=crypto.randomUUID();
      this.clients.get(id).socket.send(JSON.stringify({type:"matched",room}));
      this.clients.get(otherId).socket.send(JSON.stringify({type:"matched",room}));
      this.rooms.set(id,otherId);this.rooms.set(otherId,id);
    } else {this.waiting=id;server.send(JSON.stringify({type:"searching"}));}
    server.addEventListener("message",event=>{
      let data;try{data=JSON.parse(event.data);}catch{return;}
      if(data.type==="next"){this.removeClient(id);try{server.close();}catch{}return;}
      if(data.type==="message"){
        const message=String(data.text||"").trim().slice(0,2000);if(!message)return;
        const peerId=this.rooms.get(id),peer=peerId&&this.clients.get(peerId);
        try{peer?.socket.send(JSON.stringify({type:"message",text:message,from:"stranger"}));}catch{}
      }
    });
    const cleanup=()=>this.removeClient(id);
    server.addEventListener("close",cleanup);server.addEventListener("error",cleanup);
    return new Response(null,{status:101,webSocket:client});
  }
}
