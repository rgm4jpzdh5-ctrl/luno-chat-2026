const $ = id => document.getElementById(id);
let socket = null;
let matched = false;
$("year").textContent = new Date().getFullYear();

function addMessage(text, mine=false) {
  const el = document.createElement("div");
  el.className = "bubble" + (mine ? " me" : "");
  el.textContent = text;
  $("messages").appendChild(el);
  $("messages").scrollTop = $("messages").scrollHeight;
}
function connect() {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(scheme + "//" + location.host + "/ws");
  socket.onmessage = event => {
    const data = JSON.parse(event.data);
    if (data.type === "searching") $("status").textContent = "نبحث لك عن شخص...";
    if (data.type === "matched") { matched = true; $("status").textContent = "أنت الآن متصل بشخص جديد"; addMessage("تم الاتصال! ابدأ الحديث 👋"); }
    if (data.type === "message") addMessage(data.text);
    if (data.type === "ended") { matched = false; $("status").textContent = "انتهت المحادثة. اضغط للبحث عن شخص آخر."; addMessage("انتهت المحادثة."); }
  };
  socket.onclose = () => { matched = false; $("status").textContent = "انقطع الاتصال. اضغط للبدء من جديد."; };
  socket.onerror = () => { $("status").textContent = "تعذر الاتصال. حاول مرة أخرى."; };
}
$("start").onclick = () => {
  $("intro").classList.add("hidden"); $("chat").classList.remove("hidden");
  $("messages").innerHTML = ""; connect();
};
$("sendForm").onsubmit = e => {
  e.preventDefault();
  const text = $("message").value.trim();
  if (!text || !socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({type:"message",text}));
  addMessage(text,true); $("message").value = "";
};
$("next").onclick = () => {
  if (socket) socket.close();
  socket = null; matched = false;
  $("messages").innerHTML = '<div class="notice">جاري بدء محادثة جديدة...</div>';
  connect();
};
$("report").onclick = () => $("reportDialog").showModal();
$("reportForm").onsubmit = async e => {
  if (e.submitter && e.submitter.id !== "sendReport") return;
  e.preventDefault();
  await fetch("/api/report",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({reason:$("reason").value,details:$("details").value})});
  $("reportDialog").close(); $("details").value = "";
  addMessage("تم استلام بلاغك، شكراً لمساعدتنا في الحفاظ على مجتمع آمن.");
};
