export const ADMIN_HTML = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>Revit Relay — админка</title>
<style>
body{font-family:system-ui,sans-serif;margin:24px;max-width:1100px}
table{border-collapse:collapse;width:100%;margin:8px 0 24px}
th,td{border:1px solid #ddd;padding:6px 10px;text-align:left;font-size:14px}
th{background:#f4f4f4}
.on{color:#0a0;font-weight:600}.off{color:#888}.rev{color:#b00}
#newtoken{background:#fff8d6;border:1px solid #e0c000;padding:10px;margin:12px 0;word-break:break-all}
button{cursor:pointer;margin-right:4px}
</style></head><body>
<h1>Revit Relay</h1>
<div><input id="name" placeholder="Имя пользователя" size="30"> <button id="add">Создать токен</button></div>
<div id="newtoken" hidden></div>
<h2>Пользователи</h2><table id="users"></table>
<h2>Активность</h2><table id="log"></table>
<script>
async function api(path, method, body) {
  const r = await fetch(path, { method: method || "GET", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}
function cell(tr, text, cls) { const c = document.createElement("td"); c.textContent = text == null ? "" : String(text); if (cls) c.className = cls; tr.appendChild(c); return c; }
function head(t, cols) { t.textContent = ""; const tr = document.createElement("tr"); cols.forEach(function (x) { const h = document.createElement("th"); h.textContent = x; tr.appendChild(h); }); t.appendChild(tr); }
function fmt(s) { return s ? new Date(s).toLocaleString("ru-RU") : "—"; }
function btn(tr, label, fn) { const td = document.createElement("td"); const b = document.createElement("button"); b.textContent = label; b.onclick = fn; td.appendChild(b); tr.appendChild(td); return td; }
async function refresh() {
  const st = await api("/admin/api/state");
  const ut = document.getElementById("users");
  head(ut, ["Имя", "Статус", "ПК (последний)", "Последнее использование", "Создан", ""]);
  st.users.forEach(function (u) {
    const tr = document.createElement("tr");
    cell(tr, u.name);
    if (u.revoked) cell(tr, "отозван", "rev"); else if (u.online) cell(tr, "онлайн", "on"); else cell(tr, "не в сети", "off");
    cell(tr, (u.online ? u.onlineHost : u.lastHost) || "—");
    cell(tr, fmt(u.lastUsedAt));
    cell(tr, fmt(u.createdAt));
    const td = document.createElement("td");
    if (!u.revoked) { const b = document.createElement("button"); b.textContent = "Отозвать"; b.onclick = async function () { if (confirm("Отозвать токен " + u.name + "?")) { await api("/admin/api/users/" + u.id + "/revoke", "POST"); refresh(); } }; td.appendChild(b); }
    const d = document.createElement("button"); d.textContent = "Удалить"; d.onclick = async function () { if (confirm("Удалить " + u.name + "?")) { await api("/admin/api/users/" + u.id, "DELETE"); refresh(); } }; td.appendChild(d);
    tr.appendChild(td);
    ut.appendChild(tr);
  });
  const lt = document.getElementById("log");
  head(lt, ["Время", "Пользователь", "Событие", "Инструмент", "Статус", "мс"]);
  st.log.forEach(function (e) {
    const tr = document.createElement("tr");
    cell(tr, fmt(e.ts)); cell(tr, e.user); cell(tr, e.event); cell(tr, e.tool || ""); cell(tr, e.status); cell(tr, e.ms == null ? "" : e.ms);
    lt.appendChild(tr);
  });
}
document.getElementById("add").onclick = async function () {
  const name = document.getElementById("name").value.trim();
  if (!name) return;
  const r = await api("/admin/api/users", "POST", { name: name });
  const box = document.getElementById("newtoken");
  box.hidden = false;
  box.textContent = "Токен для «" + name + "» (показывается один раз): " + r.token;
  document.getElementById("name").value = "";
  refresh();
};
refresh(); setInterval(refresh, 5000);
</script></body></html>`;
