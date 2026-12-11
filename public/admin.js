const $ = id => document.getElementById(id);
let token = sessionStorage.getItem("luno_admin_token") || "";

function showDashboard(show) {
  $("login").classList.toggle("hidden", show);
  $("dashboard").classList.toggle("hidden", !show);
}
async function api(path, options={}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type":"application/json", ...(token ? {Authorization:"Bearer "+token} : {}), ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "حدث خطأ، حاول مرة أخرى");
  return data;
}
function renderReports(reports) {
  $("count").textContent = "عدد البلاغات: " + reports.length;
  $("reports").replaceChildren();
  if (!reports.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "لا توجد بلاغات حالياً.";
    $("reports").append(empty);
    return;
  }
  for (const report of reports) {
    const card = document.createElement("article");
    card.className = "report";
    const head = document.createElement("div");
    head.className = "report-head";
    const reason = document.createElement("strong");
    reason.textContent = report.reason || "بلاغ";
    const date = document.createElement("span");
    date.className = "date";
    date.textContent = new Date(report.createdAt).toLocaleString("ar-SA");
    head.append(reason,date);
    const details = document.createElement("div");
    details.className = "details";
    details.textContent = report.details || "لا توجد تفاصيل إضافية.";
    const remove = document.createElement("button");
    remove.className = "danger";
    remove.textContent = "حذف البلاغ";
    remove.onclick = async () => {
      if (!confirm("هل تريد حذف هذا البلاغ؟")) return;
      try { await api("/api/admin/reports/"+encodeURIComponent(report.id),{method:"DELETE"}); await loadReports(); }
      catch (error) { alert(error.message); }
    };
    card.append(head,details,remove);
    $("reports").append(card);
  }
}
async function loadReports() {
  try {
    const data = await api("/api/admin/reports");
    renderReports(data.reports || []);
  } catch (error) {
    sessionStorage.removeItem("luno_admin_token"); token = "";
    showDashboard(false);
    $("loginError").textContent = error.message;
  }
}
$("loginForm").onsubmit = async event => {
  event.preventDefault();
  $("loginError").textContent = "";
  try {
    const data = await api("/api/admin/login",{method:"POST",body:JSON.stringify({password:$("password").value})});
    token = data.token;
    sessionStorage.setItem("luno_admin_token",token);
    $("password").value = "";
    showDashboard(true);
    await loadReports();
  } catch (error) { $("loginError").textContent = error.message; }
};
$("refresh").onclick = loadReports;
$("logout").onclick = async () => {
  try { await api("/api/admin/logout",{method:"POST"}); } catch {}
  sessionStorage.removeItem("luno_admin_token"); token = ""; showDashboard(false);
};
if (token) { showDashboard(true); loadReports(); }
