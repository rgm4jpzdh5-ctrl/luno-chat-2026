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
    // Community safety: report content and block anonymous community identities.
    if (url.pathname === "/api/community/report" && request.method === "POST") {
      const token = request.headers.get("X-Wasl-Token") || "";
      const sessions = await this.ctx.storage.get("community_sessions") || {};
      const reporterRef = sessions[token];
      if (!reporterRef) return Response.json({ error: "تعذر التحقق من الجلسة." }, { status: 401 });
      const body = await request.json().catch(() => ({}));
      const type = ["post", "comment", "user"].includes(body.type) ? body.type : "";
      const contentId = String(body.contentId || "").slice(0, 100);
      const targetRef = String(body.targetRef || "").slice(0, 100);
      const reason = String(body.reason || "محتوى غير مناسب").trim().slice(0, 200);
      if (!type || (!contentId && !targetRef)) return Response.json({ error: "بيانات البلاغ غير مكتملة." }, { status: 400 });
      const reports = await this.ctx.storage.get("reports") || [];
      reports.push({ id: crypto.randomUUID(), type: "community-" + type, contentId, targetRef, reporterRef, reason, details: String(body.details || "").slice(0, 1000), createdAt: new Date().toISOString(), status: "open" });
      await this.ctx.storage.put("reports", reports.slice(-2000));
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/community/block" && request.method === "POST") {
      const token = request.headers.get("X-Wasl-Token") || "";
      const sessions = await this.ctx.storage.get("community_sessions") || {};
      const me = sessions[token];
      if (!me) return Response.json({ error: "تعذر التحقق من الجلسة." }, { status: 401 });
      const body = await request.json().catch(() => ({}));
      const targetRef = String(body.targetRef || "");
      if (!targetRef || targetRef === me) return Response.json({ error: "لا يمكن حظر هذا المستخدم." }, { status: 400 });
      const blocks = await this.ctx.storage.get("community_blocks") || {};
      blocks[me] = [...new Set([...(blocks[me] || []), targetRef])].slice(-500);
      await this.ctx.storage.put("community_blocks", blocks);
      return Response.json({ ok: true });
    }
    // Anonymous community identity and public feed
    if (url.pathname === "/api/community/session" && request.method === "POST") {
      const token = crypto.randomUUID() + crypto.randomUUID();
      const ref = crypto.randomUUID();
      const sessions = await this.ctx.storage.get("community_sessions") || {};
      sessions[token] = ref;
      await this.ctx.storage.put("community_sessions", sessions);
      return Response.json({ token, ref });
    }
    if (url.pathname.startsWith("/api/community/")) {
      const token = request.headers.get("X-Wasl-Token") || "";
      const sessions = await this.ctx.storage.get("community_sessions") || {};
      const me = sessions[token];
      if (!me) return Response.json({ error: "تعذر التحقق من الجلسة. حدّث الصفحة." }, { status: 401 });
      const read = async key => await this.ctx.storage.get(key) || [];
      const write = async (key, value) => this.ctx.storage.put(key, value);
      if (url.pathname === "/api/community/feed" && request.method === "GET") {
        const blocks = await this.ctx.storage.get("community_blocks") || {};
        const hidden = new Set(blocks[me] || []);
        const posts = (await read("community_posts")).filter(p => !hidden.has(p.authorRef)).slice().reverse().slice(0, 100);
        const comments = await read("community_comments");
        return Response.json({ me, posts: posts.map(p => ({ ...p, comments: comments.filter(c => c.postId === p.id && !hidden.has(c.authorRef)) })) });
      }
      if (url.pathname === "/api/community/posts" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const content = String(body.content || "").trim().slice(0, 1000);
        if (!content) return Response.json({ error: "اكتب محتوى المنشور أولاً." }, { status: 400 });
        const posts = await read("community_posts");
        const recent = posts.filter(p => p.authorRef === me && Date.now() - Date.parse(p.createdAt) < 60000);
        if (recent.length >= 3) return Response.json({ error: "انتظر قليلاً قبل نشر منشور جديد." }, { status: 429 });
        const post = { id: crypto.randomUUID(), authorRef: me, content, createdAt: new Date().toISOString() };
        posts.push(post); await write("community_posts", posts.slice(-500));
        return Response.json({ ok: true, post });
      }
      if (url.pathname.startsWith("/api/community/posts/") && url.pathname.endsWith("/comments") && request.method === "POST") {
        const postId = decodeURIComponent(url.pathname.split("/")[4] || "");
        const posts = await read("community_posts");
        if (!posts.some(p => p.id === postId)) return Response.json({ error: "المنشور غير موجود." }, { status: 404 });
        const body = await request.json().catch(() => ({}));
        const content = String(body.content || "").trim().slice(0, 500);
        if (!content) return Response.json({ error: "اكتب التعليق أولاً." }, { status: 400 });
        const comments = await read("community_comments");
        const recent = comments.filter(c => c.authorRef === me && Date.now() - Date.parse(c.createdAt) < 60000);
        if (recent.length >= 10) return Response.json({ error: "انتظر قليلاً قبل إضافة تعليق." }, { status: 429 });
        const comment = { id: crypto.randomUUID(), postId, authorRef: me, content, createdAt: new Date().toISOString() };
        comments.push(comment); await write("community_comments", comments.slice(-3000));
        return Response.json({ ok: true, comment });
      }
      if (url.pathname === "/api/community/requests" && request.method === "GET") {
        const requests = await read("community_requests");
        return Response.json({ requests: requests.filter(r => r.fromRef === me || r.toRef === me).slice().reverse() });
      }
      if (url.pathname === "/api/community/requests" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const toRef = String(body.toRef || "");
        const postId = String(body.postId || "");
        if (!toRef || toRef === me) return Response.json({ error: "لا يمكنك طلب محادثة مع نفسك." }, { status: 400 });
        const blocks = await this.ctx.storage.get("community_blocks") || {};
        if ((blocks[me] || []).includes(toRef) || (blocks[toRef] || []).includes(me)) return Response.json({ error: "لا يمكن التواصل مع هذا المستخدم." }, { status: 403 });
        const posts = await read("community_posts");
        const commentsForPost = await read("community_comments");
        const targetExists = posts.some(p => p.id === postId && p.authorRef === toRef) || commentsForPost.some(c => c.postId === postId && c.authorRef === toRef);
        if (!targetExists) return Response.json({ error: "صاحب المنشور أو التعليق غير متاح." }, { status: 404 });
        const requests = await read("community_requests");
        if (requests.some(r => r.fromRef === me && r.toRef === toRef && r.postId === postId && r.status !== "rejected")) return Response.json({ error: "سبق أن أرسلت طلباً لهذا الشخص." }, { status: 409 });
        const item = { id: crypto.randomUUID(), fromRef: me, toRef, postId, status: "pending", createdAt: new Date().toISOString() };
        requests.push(item); await write("community_requests", requests.slice(-2000));
        return Response.json({ ok: true, request: item });
      }
      if (url.pathname.startsWith("/api/community/requests/") && request.method === "PATCH") {
        const requestId = decodeURIComponent(url.pathname.split("/").pop());
        const body = await request.json().catch(() => ({}));
        const requests = await read("community_requests");
        const item = requests.find(r => r.id === requestId);
        if (!item || item.toRef !== me || item.status !== "pending") return Response.json({ error: "الطلب غير متاح." }, { status: 404 });
        if (body.action === "reject") item.status = "rejected";
        else if (body.action === "accept") {
          item.status = "accepted";
          const conversations = await read("community_conversations");
          let conversation = conversations.find(c => c.requestId === item.id);
          if (!conversation) { conversation = { id: crypto.randomUUID(), requestId: item.id, users: [item.fromRef, item.toRef], createdAt: new Date().toISOString() }; conversations.push(conversation); await write("community_conversations", conversations); }
          item.conversationId = conversation.id;
        } else return Response.json({ error: "إجراء غير صالح." }, { status: 400 });
        await write("community_requests", requests);
        return Response.json({ ok: true, request: item });
      }
      if (url.pathname === "/api/community/conversations" && request.method === "GET") {
        const conversations = await read("community_conversations");
        const requests = await read("community_requests");
        return Response.json({ conversations: conversations.filter(c => c.users.includes(me)).map(c => ({ ...c, peer: c.users.find(u => u !== me), request: requests.find(r => r.id === c.requestId) })) });
      }
      if (url.pathname.startsWith("/api/community/conversations/") && url.pathname.endsWith("/messages") && request.method === "GET") {
        const conversationId = decodeURIComponent(url.pathname.split("/")[4] || "");
        const conversations = await read("community_conversations");
        if (!conversations.some(c => c.id === conversationId && c.users.includes(me))) return Response.json({ error: "المحادثة غير متاحة." }, { status: 403 });
        const messages = await read("community_messages");
        return Response.json({ messages: messages.filter(m => m.conversationId === conversationId).slice(-200) });
      }
      if (url.pathname.startsWith("/api/community/conversations/") && url.pathname.endsWith("/messages") && request.method === "POST") {
        const conversationId = decodeURIComponent(url.pathname.split("/")[4] || "");
        const conversations = await read("community_conversations");
        if (!conversations.some(c => c.id === conversationId && c.users.includes(me))) return Response.json({ error: "المحادثة غير متاحة." }, { status: 403 });
        const body = await request.json().catch(() => ({}));
        const conversation = conversations.find(c => c.id === conversationId);
        const peer = conversation.users.find(u => u !== me);
        const blocks = await this.ctx.storage.get("community_blocks") || {};
        if ((blocks[me] || []).includes(peer) || (blocks[peer] || []).includes(me)) return Response.json({ error: "تم إيقاف التواصل بينكما." }, { status: 403 });
        const content = String(body.content || "").trim().slice(0, 1000);
        if (!content) return Response.json({ error: "اكتب الرسالة أولاً." }, { status: 400 });
        const messages = await read("community_messages");
        const message = { id: crypto.randomUUID(), conversationId, fromRef: me, content, createdAt: new Date().toISOString() };
        messages.push(message); await write("community_messages", messages.slice(-10000));
        return Response.json({ ok: true, message });
      }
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
    if (url.pathname === "/api/admin/community" && request.method === "GET") {
      return Response.json({
        posts:(await this.ctx.storage.get("community_posts")||[]).slice().reverse(),
        comments:(await this.ctx.storage.get("community_comments")||[]).slice().reverse(),
        requests:(await this.ctx.storage.get("community_requests")||[]).slice().reverse()
      });
    }
    if (url.pathname.startsWith("/api/admin/community/posts/") && request.method === "DELETE") {
      const id=decodeURIComponent(url.pathname.split("/").pop());
      const posts=await this.ctx.storage.get("community_posts")||[];
      await this.ctx.storage.put("community_posts",posts.filter(p=>p.id!==id));
      const comments=await this.ctx.storage.get("community_comments")||[];
      await this.ctx.storage.put("community_comments",comments.filter(c=>c.postId!==id));
      return Response.json({ok:true});
    }
    if (url.pathname.startsWith("/api/admin/community/comments/") && request.method === "DELETE") {
      const id=decodeURIComponent(url.pathname.split("/").pop());
      const comments=await this.ctx.storage.get("community_comments")||[];
      await this.ctx.storage.put("community_comments",comments.filter(c=>c.id!==id));
      return Response.json({ok:true});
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
