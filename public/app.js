
"use strict";

const $ = selector => document.querySelector(selector);
const app = $("#app");
const dialog = $("dialog");
const admin = "/api/admin/v1";
const loading = '<p class="museum-label">Loading…</p>';
const empty = '<p class="museum-label empty">No_records_available</p>';
const notice = '<div class="notice" role="alert"></div>';
const esc = value => String(value ?? "").replace(/[&<>"']/g, char =>
  ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);
const pretty = value => JSON.stringify(value, null, 2);
const block = value => `<pre>${esc(typeof value === "string" ? value : pretty(value))}</pre>`;
const pill = (text, color = "") => `<span class="pill ${color}">${esc(text)}</span>`;
const stamp = date => date ? new Date(date).toLocaleString() : "—";
let session = {};
let page = new AbortController();

function toast(message) {
  const element = document.createElement("div");
  element.className = "toast";
  element.textContent = message;
  $("#toasts").append(element);
  setTimeout(() => element.remove(), 4500);
}

async function api(path, body, method = body === undefined ? "GET" : "POST") {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && session.csrfToken) headers["X-CSRF-Token"] = session.csrfToken;
  const signal = page.signal;
  const response = await fetch(path, {
    method, headers, credentials:"same-origin", body:JSON.stringify(body),
    signal:method === "GET" ? signal : undefined
  });
  const data = await response.json().catch(() => ({}));
  signal.throwIfAborted();
  if (!response.ok || data.ok !== true) {
    if (session.authenticated && (data.error === "Unauthorized" || data.error === "Invalid CSRF token")) {
      initialize();
      throw new DOMException("Session expired", "AbortError");
    }
    const retry = data.retryAfterSec ? ` Retry in ${data.retryAfterSec}s.` : "";
    throw Object.assign(new Error((data.error || `Request failed (${response.status})`) + retry),
      { status:response.status, confirm:data.requiresConfirmation });
  }
  return data;
}

function report(error, target = $("#app .notice")) {
  if (error.name === "AbortError") return;
  if (target) target.textContent = error.message;
  else toast(error.message);
}

async function busy(button, action) {
  if (button.disabled) return;
  const target = button.closest("dialog, form")?.querySelector(".notice") || $("#app .notice");
  if (target) target.textContent = "";
  const text = button.textContent;
  button.disabled = true;
  button.textContent = "Working…";
  try { await action(); }
  catch (error) { report(error, target); }
  finally {
    button.disabled = false;
    button.textContent = text;
  }
}

function submit(form, action) {
  form.addEventListener("submit", event => {
    event.preventDefault();
    busy(form.querySelector("button[type=submit]"), () => action(new FormData(form)));
  });
}

function modal(title, content) {
  dialog.innerHTML = `<div class="stack">
    <div class="split rule"><div><div class="museum-label">System_archive_override</div>
    <h2 id="dialog-title">${esc(title)}</h2></div>
    <button class="ghost sm" id="close">Close</button></div>${notice}${content}</div>`;
  $("#close").onclick = () => dialog.close();
  dialog.showModal();
  dialog.scrollTop = 0;
}
dialog.addEventListener("close", () => {
  if (!dialog.open) dialog.replaceChildren();
});

function confirmAction(title, content, apply = false) {
  modal(title, `<form>${content}
    ${apply ? '<label>Type APPLY to continue<input required pattern="APPLY" autocomplete="off"></label>' : ""}
    <div class="row"><button type="button" class="ghost" id="cancel">Cancel</button>
    <button type="submit">Confirm</button></div></form>`);
  return new Promise(resolve => {
    $("#cancel").onclick = () => dialog.close();
    dialog.addEventListener("close", () => resolve(false), { once:true });
    $("dialog form").onsubmit = event => {
      event.preventDefault();
      resolve(true);
      dialog.close();
    };
  });
}

function reveal(title, records) {
  modal(title, `<p class="bad">Copy now, it will not be shown again.</p>
    ${records.map(([label,value]) => `<section class="secret stack">
      <div class="split"><span class="museum-label">${esc(label)}</span>
      <button class="ghost sm">Copy</button></div>${block(value)}</section>`).join("")}
    <button id="done">Done</button>`);
  dialog.querySelectorAll(".secret button").forEach(button => {
    button.onclick = async () => {
      const pre = button.closest("section").querySelector("pre");
      try {
        await navigator.clipboard.writeText(pre.textContent);
        button.textContent = "Copied";
      } catch {
        window.getSelection().selectAllChildren(pre);
        $("dialog .notice").textContent = "Use your device’s copy command on the selected text.";
      }
    };
  });
  $("#done").onclick = () => dialog.close();
  return new Promise(resolve => dialog.addEventListener("close", resolve, { once:true }));
}

function showTotp(totp) {
  return reveal("Authenticator setup", [["TOTP secret",totp.secret],["otpauth URL",totp.otpauthUrl]]);
}

function password(label, name, fresh = false) {
  return `<label>${label}<input type="password" name="${name}" required placeholder="${fresh ? "At least 12 characters" : "••••••••"}"
    ${fresh ? 'minlength="12" autocomplete="new-password"' : 'autocomplete="current-password"'}></label>`;
}

async function initialize() {
  page.abort();
  page = new AbortController();
  dialog.close();
  session = {};
  app.innerHTML = loading;
  try {
    session = await api("/api/auth/session");
    if (session.authenticated) return shell();
    const setup = session.bootstrapRequired;
    app.innerHTML = `<section class="auth">
      <div class="museum-label bad"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="10" width="16" height="12" rx="2"/><path d="M7 10V7a5 5 0 0110 0v3"/></svg>${setup ? "ARCHIVE INITIALIZATION /" : "Secure archive access"}</div>
      <h1>IDENTIFICATION<br> REQUIRED</h1>
      <form>${notice}
        ${setup ? '<label>Bootstrap Token<input class="mono" name="bootstrapToken" type="password" autocomplete="off" required></label>' : ""}
        ${password("Admin Password","password",setup)}
        ${setup ? '<label class="check"><input type="checkbox" name="enableTotp">Enable TOTP</label>' : session.totpEnabled === false ? "" :
          `<label>${session.totpEnabled ? "TOTP" : "TOTP (optional)"}<input class="mono" inputmode="numeric" name="totp" autocomplete="one-time-code" placeholder="000000" pattern="[0-9]{6}" ${session.totpEnabled ? "required" : ""}></label>`}
        <button class="lg" type="submit">${setup ? "INITIALIZE_ARCHIVE" : "AUTHORIZE_ACCESS"}</button>
      </form></section>`;
    submit($("form"), async fields => {
      const body = Object.fromEntries(fields);
      if (setup) body.enableTotp = fields.has("enableTotp");
      else if (!body.totp) delete body.totp;
      const data = await api(`/api/auth/${setup ? "setup" : "login"}`, body);
      $("form").reset();
      if (data.totp) await showTotp(data.totp);
      toast("Access authorized");
      await initialize();
    });
  } catch (error) {
    if (error.name === "AbortError") return;
    app.innerHTML = `${notice}<button>Retry</button>`;
    report(error);
    $("#app button").onclick = initialize;
  }
}

function signOut(event) {
  busy(event.currentTarget, async () => {
    await api("/api/auth/logout", {});
    await initialize();
  });
}

const screens = { Overview:overview, Catalog:catalog, Clients:clients, Playground:playground,
  Logs:logs, Updates:updates, Settings:settings };

function shell() {
  app.innerHTML = `<header>
    <div><div class="museum-label bad">RUNTIME CONTROL PLANE</div><h1>HELA ARCHIVE</h1></div>
    <div class="row"><div class="row" id="status"></div><button class="ghost" id="logout">Sign out</button></div>
    </header><nav aria-label="Console">${Object.keys(screens).map(name => `<button>${name}</button>`).join("")}</nav>
    ${notice}<section id="view"></section><footer><span>HeLa / Runtime archive</span><span id="sync"></span></footer>`;
  $("#logout").onclick = signOut;
  document.querySelectorAll("nav button").forEach(button => {
    button.onclick = () => navigate(button.textContent);
  });
  navigate("Overview");
}

function navigate(name, tool) {
  page.abort();
  page = new AbortController();
  document.querySelectorAll("nav button").forEach(button => {
    if (button.textContent === name) button.setAttribute("aria-current","page");
    else button.removeAttribute("aria-current");
  });
  $("#app .notice").textContent = "";
  const view = $("#view");
  view.replaceChildren();
  if (name !== "Overview") statusInfo().catch(error => report(error));
  screens[name](view, tool);
}

async function statusInfo() {
  const s = await api(`${admin}/status`);
  $("#status").innerHTML = pill(`v${s.version}`) + pill(s.profile) +
    pill(s.readiness,s.ready ? "ok" : "bad") + pill(s.authEnabled ? "Auth on" : "Auth off");
  $("#sync").textContent = `PID ${s.pid} / Sync ${stamp(Date.now())}`;
  return s;
}

function poll(action) {
  let pending = false;
  async function run() {
    if (pending) return;
    pending = true;
    try { await action(); }
    catch (error) { report(error); }
    finally { pending = false; }
  }
  const timer = setInterval(run, 5000);
  page.signal.addEventListener("abort", () => clearInterval(timer), { once:true });
  run();
  return run;
}

function eventRow(e) {
  const info = [e.kind,e.event,e.action,e.cell,e.tool,e.tokenId,e.ip,
    e.durationMs == null ? "" : `${e.durationMs} ms`,e.error].filter(Boolean).join(" · ");
  return `<div class="event ${e.ok === false ? "bad" : ""}"><time>${esc(stamp(e.ts))}</time>${e.ok === false ? "FAIL / " : ""}${esc(info)}</div>`;
}

function cellCard(cell) {
  const c = cell.counters;
  const color = new Map([["running","ok"],["starting","warn"],["crashed","bad"]]).get(cell.state);
  const stats = [["Starts",c.starts],["Restarts",c.restarts],["Failures",c.failures],
    ["Calls",c.toolCalls],["Avg ms",c.avgMs],["Max ms",c.maxMs]];
  return `<article class="card stack"><div class="split rule">
    <h3 class="mono">${esc(cell.id)}</h3>${pill(cell.state,color)}</div>
    <div class="split"><h2>${esc(cell.tools)} tools</h2>
    ${cell.state === "running" ? `<button class="ghost sm" data-restart="${esc(cell.id)}">Restart</button>` : ""}</div>
    <div class="stats">${stats.map(([label,value]) => `<div><small>${label}</small><strong>${esc(value)}</strong></div>`).join("")}</div>
    <footer>Manifest / ${esc(cell.manifestSource)}</footer></article>`;
}

function overview(view) {
  view.innerHTML = `<div class="metrics">${loading}</div><div class="split"><h2>Cell specimens</h2>
    <span class="museum-label">Auto sync / 5s</span></div><div class="grid">${loading}</div>
    <section class="card"><h2>Recent events</h2><div id="recent">${loading}</div></section>`;
  const refresh = poll(async () => {
    const [s, {cells}, {events}] = await Promise.all([statusInfo(),api(`${admin}/cells`),api(`${admin}/logs?limit=15`)])
      .catch(error => {
        if (!page.signal.aborted && view.isConnected && error.name !== "AbortError") {
          $("#status").innerHTML = pill("Signal_dormant","bad");
          view.querySelectorAll(".metrics > p, .grid > p, #recent > p").forEach(node => {
            node.textContent = "Unavailable · retrying in 5s";
          });
        }
        throw error;
      });
    const seconds = Math.floor(s.uptimeSec);
    const uptime = `${Math.floor(seconds/3600)}h ${Math.floor(seconds/60)%60}m ${seconds%60}s`;
    const metrics = [["Version",s.version],["Profile",s.profile],["Readiness",s.readiness],
      ["Uptime",uptime],["Transport / Auth",`${s.transport} / ${s.authEnabled ? "On" : "Off"}`]];
    $(".metrics").innerHTML = metrics.map(([label,value]) =>
      `<article class="card"><span class="museum-label">${label}</span><strong class="value">${esc(value)}</strong></article>`).join("");
    const grid = $(".grid");
    const focused = document.activeElement.dataset.restart;
    grid.innerHTML = cells.map(cellCard).join("") || empty;
    if (focused) [...grid.querySelectorAll("button")].find(b => b.dataset.restart === focused)?.focus({preventScroll:true});
    $("#recent").innerHTML = events.map(eventRow).join("") || empty;
    $("#app .notice").textContent = "";
  });
  $(".grid").onclick = event => {
    const id = event.target.dataset.restart;
    if (!id) return;
    busy(event.target, async () => {
      if (!await confirmAction("Restart cell?", `<p>Restart ${esc(id)}? Active calls may be interrupted.</p>`)) return;
      await api(`${admin}/cells/${encodeURIComponent(id)}/restart`, {});
      toast(`${id} restarted`);
      await refresh();
    });
  };
}


function catalog(view) {
  view.innerHTML = `<h2>Tool catalog</h2><div class="row">
    <label>Search tools<input type="search" id="query" placeholder="Name or description"></label>
    <label>Cell<select id="cell"><option value="">All cells</option></select></label></div>
    <section class="card stack"><div class="museum-label" id="count"></div>
    <div id="tools">${loading}</div><button class="ghost" id="more" hidden>Load more</button></section>`;
  const query = $("#query"), cell = $("#cell"), list = $("#tools"), more = $("#more");
  let cursor, timer, revision = 0;
  async function load(next = false) {
    const current = ++revision;
    const params = new URLSearchParams({q:query.value.trim(),cell:cell.value,limit:"100"});
    if (next) params.set("cursor",cursor);
    try {
      const data = await api(`${admin}/catalog?${params}`);
      if (revision !== current) return;
      if (cell.length === 1) data.cells.forEach(({id}) => cell.add(new Option(id,id)));
      if (!next) list.replaceChildren();
      for (const tool of data.tools) {
        const button = document.createElement("button");
        button.className = "tool";
        button.innerHTML = `<span class="split"><span>${esc(tool.name)}</span><span>${esc(tool.cell)} ${pill(tool.live ? "Live" : "Cached",tool.live ? "ok" : "")}</span></span>
          <span class="description">${esc(tool.description)}</span>`;
        button.onclick = () => {
          modal(tool.name, `<p>${esc(tool.description)}</p><div class="museum-label">${esc(tool.cell)} / Input schema</div>
            ${block(tool.inputSchema || {})}<button id="use">Use in playground</button>`);
          $("#use").onclick = () => {
            dialog.close();
            navigate("Playground",tool.name);
          };
        };
        list.append(button);
      }
      if (!list.childElementCount) list.innerHTML = empty;
      $("#count").textContent = `${data.matched} matches / ${data.total} tools`;
      cursor = data.nextCursor;
      more.hidden = !cursor;
    } catch (error) {
      if (current !== revision || error.name === "AbortError") return;
      if (!next) list.textContent = "Catalog unavailable";
      report(error);
    }
  }
  function search(delay) {
    clearTimeout(timer);
    revision++;
    more.hidden = true;
    list.innerHTML = loading;
    timer = setTimeout(load,delay);
  }
  query.oninput = () => search(300);
  cell.onchange = () => search(0);
  more.onclick = () => busy(more, () => load(true));
  page.signal.addEventListener("abort", () => clearTimeout(timer));
  load();
}

const runtimeTools = ["hela.catalog.list","hela.catalog.search","hela.pipe","hela.agent.plan",
  "hela.agent.run","hela.update.check","hela.update.apply"];

function choices(title, name, values) {
  return `<fieldset><legend>${title}</legend>${values.map(value =>
    `<label class="check"><input type="checkbox" name="${name}" value="${esc(value)}">${esc(value)}</label>`).join("")}</fieldset>`;
}

async function createToken(refresh) {
  const {cells} = await api(`${admin}/catalog?limit=1`);
  const ids = cells.map(cell => cell.id).filter(id => id !== "__runtime__");
  const read = ["hela-membrane","hela-genome","hela-enzyme"];
  const standard = [...read,"hela-cytosol","hela-phenotype","hela-mitosis","hela-plastid"].filter(id => ids.includes(id));
  const presets = {
    "read-only":[read,runtimeTools.slice(0,2)],
    standard:[standard,runtimeTools.slice(0,4)],
    full:[null,null]
  };
  modal("Create token", `<form>
    <label>Label<input required name="label" maxlength="80" pattern=".*\\S.*" autocomplete="off"></label>
    <label>Scope preset<select name="preset"><option>read-only</option><option>standard</option><option>full</option><option>custom</option></select></label>
    <div id="scope" class="mono"></div>
    <div class="columns" id="custom" hidden>${choices("Allowed cells","cells",ids)}${choices("Runtime tools","tools",runtimeTools)}</div>
    <label>Expiry (optional, local time)<input type="datetime-local" name="expiry"></label>
    <button type="submit">Create token</button></form>`);
  const preset = $("dialog select");
  preset.onchange = () => {
    $("#custom").hidden = preset.value !== "custom";
    $("#scope").textContent = preset.value === "custom" ? "Select permitted cells and tools." :
      preset.value === "full" ? "All cells and runtime tools" : presets[preset.value].flat().join(" · ");
  };
  preset.onchange();
  submit($("dialog form"), async fields => {
    const [allowedCells,allowedRuntimeTools] = presets[fields.get("preset")] ||
      [fields.getAll("cells"),fields.getAll("tools")];
    const expiry = fields.get("expiry");
    if (expiry && Date.parse(expiry) <= Date.now()) throw new Error("Expiry must be in the future.");
    const body = {label:fields.get("label").trim(),allowedCells,allowedRuntimeTools,
      expiresAt:expiry ? new Date(expiry).toISOString() : null};
    const {token} = await api(`${admin}/tokens`,body);
    const config = {mcpServers:{hela:{url:`${location.origin}/mcp`,headers:{Authorization:`Bearer ${token}`}}}};
    await reveal("Client credentials",[["Access token",token],["MCP client config",config]]);
    await refresh();
  });
}

function clients(view) {
  view.innerHTML = `<div class="split"><h2>Client tokens</h2><button id="create">Create token</button></div>
    <section class="card scroll" id="tokens">${loading}</section>`;
  const panel = $("#tokens");
  async function refresh() {
    const {tokens} = await api(`${admin}/tokens`);
    panel.innerHTML = tokens.length ? `<table><thead><tr>${["Label","Key ID","Scope","Created","Last used","Status","Action"].map(s => `<th>${s}</th>`).join("")}</tr></thead>
      <tbody>${tokens.map((t,i) => `<tr><td>${esc(t.label)}</td><td class="mono">${esc(t.keyId.slice(0,10))}</td>
        <td>${esc(t.profile)}<br>${t.allowedCells?.length ?? "All"} cells / ${t.allowedRuntimeTools?.length ?? "All"} runtime tools</td>
        <td>${esc(stamp(t.createdAt))}</td><td>${esc(stamp(t.lastUsedAt))}</td>
        <td>${t.active ? pill("Active","ok") : pill(t.revokedAt ? "Revoked" : "Expired","bad")}</td>
        <td>${t.active ? `<button class="ghost sm" data-index="${i}">Revoke</button>` : "—"}</td></tr>`).join("")}</tbody></table>` : empty;
    panel.querySelectorAll("button").forEach(button => {
      const token = tokens[button.dataset.index];
      button.onclick = () => busy(button, async () => {
        if (!await confirmAction("Revoke token?", `<p>Remove access for ${esc(token.label)} (${esc(token.keyId)})?</p>`)) return;
        const result = await api(`${admin}/tokens/${encodeURIComponent(token.id)}`,undefined,"DELETE");
        toast(result.revoked ? "Token revoked" : "Token already inactive");
        await refresh();
      });
    });
  }
  $("#create").onclick = event => busy(event.currentTarget, () => createToken(refresh));
  refresh().catch(error => { panel.textContent = "Tokens unavailable"; report(error); });
}

function formatText(text) {
  try { return pretty(JSON.parse(text)); } catch { return text; }
}

function playground(view, selected = "") {
  view.innerHTML = `<div class="columns"><form class="card">
    <div class="split"><h2>Playground</h2><label class="check"><input type="checkbox" id="pipe">Pipe</label></div>
    <label>Tool<input class="mono" required list="names" id="tool" autocomplete="off" value="${esc(selected)}"></label>
    <datalist id="names"></datalist>
    <label>JSON arguments<textarea required id="args" spellcheck="false" rows="12">{}</textarea></label>
    <button type="submit">Invoke</button></form>
    <section class="card stack"><h2>Result</h2><div id="result" aria-live="polite"><span class="museum-label">Signal_dormant</span></div></section></div>`;
  const tool = $("#tool"), args = $("#args"), pipe = $("#pipe"), result = $("#result");
  const names = $("#names");
  async function populate() {
    let cursor = "";
    do {
      const data = await api(`${admin}/catalog?limit=500&cursor=${encodeURIComponent(cursor)}`);
      data.tools.forEach(item => names.append(new Option(item.cell,item.name)));
      cursor = data.nextCursor;
    } while (cursor);
  }
  populate().catch(error => report(error));
  let draft, pipeDraft = pretty({steps:[{cell:"",tool:"",args:{}}],onError:"stop"});
  pipe.onchange = () => {
    tool.readOnly = pipe.checked;
    if (pipe.checked) {
      draft = [tool.value,args.value];
      tool.value = "hela.pipe";
      args.value = pipeDraft;
    } else {
      pipeDraft = args.value;
      [tool.value,args.value] = draft;
    }
  };
  submit($("form"), async () => {
    result.replaceChildren();
    const body = {tool:tool.value.trim(),args:JSON.parse(args.value)};
    if (!body.tool || !body.args || typeof body.args !== "object" || Array.isArray(body.args))
      throw new Error("Provide a tool name and a JSON object.");
    if (pipe.checked && (!Array.isArray(body.args.steps) || !body.args.steps.length ||
        body.args.steps.some(step => !step?.cell || !step.tool)))
      throw new Error("Provide a cell and tool for each pipe step.");
    result.innerHTML = loading;
    let response;
    try {
      try { response = await api(`${admin}/invoke`,body); }
      catch (error) {
        if (error.status !== 409 || !error.confirm) throw error;
        if (!await confirmAction("Confirm invocation", block(body))) {
          result.textContent = "Invocation cancelled";
          return;
        }
        response = await api(`${admin}/invoke`,{...body,confirm:true});
      }
      const failed = response.isError || response.result?.isError;
      const output = response.result?.content?.filter(item => item.type === "text").map(item => formatText(item.text)).join("\n");
      result.innerHTML = `${pill(failed ? "Error" : "Success",failed ? "bad" : "ok")}
        ${block(output || response.result)}<details><summary>Raw JSON response</summary>${block(response)}</details>`;
    } catch (error) {
      result.innerHTML = pill("Error","bad");
      throw error;
    }
  });
}


function logs(view) {
  view.innerHTML = `<div class="columns"><section class="card stack">
    <div class="split"><h2>Runtime events</h2><span id="stream" class="museum-label">Connecting…</span></div>
    <div class="scroll" id="events">${loading}</div></section>
    <section class="card stack"><h2>Audit trail</h2>
    <form><div class="row"><label>Token ID<input name="tokenId"></label><label>Cell<input name="cell"></label></div>
      <button type="submit" class="ghost">Refresh</button></form>
    <div class="scroll" id="audit">${loading}</div></section></div>`;
  const events = $("#events"), audit = $("#audit"), stream = $("#stream");
  const form = $("form");
  async function refreshAudit(fields) {
    const data = await api(`${admin}/audit?${new URLSearchParams(fields)}`);
    audit.innerHTML = data.events.map(eventRow).join("") || empty;
  }
  submit(form,refreshAudit);
  form.requestSubmit();
  async function history() {
    const data = await api(`${admin}/logs`);
    events.innerHTML = data.events.map(eventRow).join("") || empty;
  }
  const signal = page.signal;
  let source;
  function fallback() {
    source?.close();
    if (signal.aborted || stream.textContent === "Polling / 5s") return;
    stream.textContent = "Polling / 5s";
    poll(history);
  }
  history().then(() => {
    if (signal.aborted) return;
    source = new EventSource("/api/admin/v1/events");
    signal.addEventListener("abort", () => source.close());
    source.onopen = () => { stream.textContent = "Live"; };
    source.onerror = fallback;
    source.addEventListener("runtime", event => {
      try {
        const row = JSON.parse(event.data);
        events.querySelector(".empty")?.remove();
        events.insertAdjacentHTML("afterbegin",eventRow(row));
        if (events.childElementCount > 200) events.lastElementChild.remove();
      } catch { fallback(); }
    });
  }).catch(fallback);
}

function updates(view) {
  view.innerHTML = `<section class="card stack"><h2>Runtime updates</h2>
    <div class="row"><button id="check">Check for updates</button>
    <button class="ghost" id="apply">Apply update</button></div>
    <div class="stack" id="update" aria-live="polite"></div></section>`;
  const output = $("#update");
  async function run(apply) {
    if (apply && !await confirmAction("Apply update?", "<p>Install the latest verified snapshot. A restart may interrupt runtime calls.</p>",true)) return;
    const other = $(apply ? "#check" : "#apply");
    other.disabled = true;
    try {
      const {result} = apply ? await api(`${admin}/updates/apply`,{confirm:true}) : await api(`${admin}/updates/check`);
      const restart = result?.restartRequired || result?.requiresRestart || result?.restart_required ||
        result?.restartNeeded || result?.restart === true || /restart required|requires? (?:a )?restart/i.test(result?.message || result?.text || "");
      output.innerHTML = `${restart ? '<p class="notice">Restart required · Restart the runtime and reconnect clients.</p>' : ""}${block(result)}`;
    } finally { other.disabled = false; }
  }
  $("#check").onclick = event => busy(event.currentTarget, () => run(false));
  $("#apply").onclick = event => busy(event.currentTarget, () => run(true));
}

function settings(view) {
  const enabled = session.totpEnabled;
  view.innerHTML = `<div class="columns">
    <form class="card" id="password"><h2>Change password</h2>
      ${password("Current password","currentPassword")}
      ${password("New password","newPassword",true)}
      ${password("Confirm new password","confirm",true)}
      <button type="submit">Change password</button></form>
    <div class="stack">
      <form class="card" id="totp"><div class="split"><h2>Authenticator</h2>${pill(enabled ? "TOTP on" : "TOTP off",enabled ? "ok" : "")}</div>
        ${password("Admin password","password")}
        <button type="submit">${enabled ? "Disable" : "Enable"} TOTP</button></form>
      <section class="card stack"><h2>Sessions</h2>
        <p>Sessions expire after 8 hours idle or 24 hours total. Changing your password signs out all other sessions. Restarting the console signs everyone out.</p>
        <button class="ghost" id="exit">Sign out</button></section></div></div>`;
  $("#exit").onclick = signOut;
  const change = $("#password");
  submit(change, async fields => {
    const {currentPassword,newPassword,confirm} = Object.fromEntries(fields);
    if (newPassword !== confirm) throw new Error("Passwords do not match.");
    await api("/api/settings/password",{currentPassword,newPassword});
    change.reset();
    toast("Password changed");
  });
  submit($("#totp"), async fields => {
    const data = await api("/api/settings/totp",{password:fields.get("password"),enable:!enabled});
    session.totpEnabled = data.totpEnabled;
    settings(view);
    if (data.totp) await showTotp(data.totp);
    toast(data.totpEnabled ? "TOTP enabled" : "TOTP disabled");
  });
}

initialize();

