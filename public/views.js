// One function per screen; each renders into its own view element.
import { $, $$, admin, api, block, busy, confirmAction, copyable, empty, esc, modal, onSubmit, pill, pretty,
  report, setValue, skeleton, stagger, stamp, state, t, toast, wireCopy } from "./ui.js";
import { qrSvg } from "./qr.js";

const screenTitle = (text, extra = "") => `<div class="split"><h1>${t(text)}</h1>${extra}</div>`;

/** Runs now and every 5 s until the screen changes. */
function poll(action) {
  const { signal } = state.page;
  let pending = false;
  async function run(background = true) {
    if (pending || signal.aborted || (background && document.hidden)) return;
    pending = true;
    try { await action(background); }
    catch (error) { report(error); }
    finally { pending = false; }
  }
  const timer = setInterval(run, 5000);
  signal.addEventListener("abort", () => clearInterval(timer), { once:true });
  run(false);
  return () => run(false);
}

let toolCache;
export function loadTools() {
  toolCache ??= (async () => {
    const tools = [];
    let cursor = "";
    do {
      // Shared across screens, so leaving one must not abort it.
      const data = await api(`${admin}/catalog?limit=500&cursor=${encodeURIComponent(cursor)}`,
        { signal:new AbortController().signal });
      tools.push(...data.tools);
      cursor = data.nextCursor;
    } while (cursor);
    return tools;
  })().catch(error => { toolCache = undefined; throw error; });
  return toolCache;
}

/* ---------- events ---------- */

const eventKey = e => [e.ts, e.kind, e.event, e.action, e.cell, e.tool, e.tokenId, e.durationMs].join("|");

function eventRow(e) {
  const what = [e.event ?? e.action ?? e.kind, e.cell, e.tool].filter(Boolean).join(" · ");
  const meta = [e.tokenId, e.ip, e.durationMs == null ? "" : `${e.durationMs} ms`, e.error].filter(Boolean).join(" · ");
  const tone = e.kind === "denied" || e.error === "scope_denied" ? "denied" : e.ok === false ? "failed" : "";
  return `<div class="event ${tone}" data-key="${esc(eventKey(e))}"><time>${esc(stamp(e.ts))}</time>
    ${tone ? pill(tone === "denied" ? "Denied" : "Fail", "bad") : ""}<span>${esc(what)}</span><small>${esc(meta)}</small></div>`;
}

/** Adds only unseen events at the top, so existing rows keep their position and selection. */
function syncEvents(container, events, limit = 200) {
  const known = new Set($$(".event", container).map(row => row.dataset.key));
  const fresh = events.filter(event => !known.has(eventKey(event)));
  if (!known.size) {
    container.innerHTML = events.map(eventRow).join("") || empty();
    return;
  }
  container.insertAdjacentHTML("afterbegin", fresh.map(eventRow).join(""));
  $$(".event", container).slice(0, fresh.length).forEach(row => row.classList.add("fresh"));
  $$(".event", container).slice(limit).forEach(row => row.remove());
}

/* ---------- overview ---------- */

const STATE_COLOR = { running:"ok live", starting:"warn live", crashed:"bad" };
const CELL_STATS = [["calls", "Calls"], ["failures", "Failures"], ["restarts", "Restarts"], ["avg", "Avg ms"], ["max", "Max ms"]];

function sparkline(svg, values) {
  const top = Math.max(1, ...values);
  const points = values.map((value, i) => `${(i + 30 - values.length) * 10},${38 - value / top * 34}`).join(" ");
  $("polyline", svg).setAttribute("points", points);
}

export function overview(view, _params, { statusInfo }) {
  view.innerHTML = `${screenTitle("Overview", `<span class="label">${t("Auto sync / 5s")}</span>`)}
    <div class="metrics">${[["version", "Version"], ["ready", "Readiness"], ["running", "Cells running"],
      ["uptime", "Uptime"], ["transport", "Transport / Auth"]].map(([id, label]) =>
      `<article class="card"><span class="label">${t(label)}</span><strong class="value" data-metric="${id}"></strong></article>`).join("")}
      <article class="card"><span class="label">${t("Calls / 5s")}</span>
        <svg class="spark" viewBox="0 0 290 40" preserveAspectRatio="none" role="img" aria-label="Tool calls per sync"><polyline points=""/></svg></article></div>
    <section class="stack"><h2>${t("Cells")}</h2><div class="grid cells">${skeleton(3)}</div></section>
    <section class="card stack"><h2>${t("Recent events")}</h2><div class="events" id="recent">${skeleton(4)}</div></section>`;
  const grid = $(".grid", view), cards = new Map(), calls = Array(30).fill(0);
  sparkline($(".spark", view), calls);
  let total;

  function card(cell) {
    const element = document.createElement("article");
    element.className = "card stack cell";
    element.innerHTML = `<div class="split"><h3 class="mono">${esc(cell.id)}</h3><span class="pill" data-field="state"></span></div>
      <div class="stats">${CELL_STATS.map(([id, label]) => `<div><small>${t(label)}</small><strong data-field="${id}"></strong></div>`).join("")}</div>
      <div class="split"><small data-field="tools"></small><button type="button" class="ghost sm" data-cell="${esc(cell.id)}"></button></div>`;
    return element;
  }

  function update(cell) {
    if (!cards.size) grid.replaceChildren();
    let element = cards.get(cell.id);
    if (!element) {
      cards.set(cell.id, element = card(cell));
      grid.append(element);
    }
    const field = name => $(`[data-field="${name}"]`, element);
    field("state").className = `pill ${STATE_COLOR[cell.state] ?? ""}`;
    field("state").textContent = cell.state.replace("_", " ");
    const c = cell.counters;
    for (const [name, value] of Object.entries({ calls:c.toolCalls, failures:c.failures, restarts:c.restarts, avg:c.avgMs, max:c.maxMs })) {
      setValue(field(name), value);
    }
    field("failures").classList.toggle("bad", c.failures > 0);
    field("tools").textContent = `${cell.tools} tools · ${cell.manifestSource}`;
    const button = $("button", element);
    if (button.disabled) return;
    button.dataset.verb = cell.state === "running" ? "restart" : "start";
    button.textContent = t(cell.state === "running" ? "Restart" : "Start");
    button.hidden = cell.state === "starting";
  }

  const refresh = poll(async background => {
    const [s, { cells }, { events }] = await Promise.all([statusInfo({ background }),
      api(`${admin}/cells`, { background }), api(`${admin}/logs?limit=15`, { background })]);
    const seconds = Math.floor(s.uptimeSec);
    const metrics = {
      version:s.version, ready:s.readiness, running:`${cells.filter(c => c.state === "running").length} / ${cells.length}`,
      uptime:`${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`,
      transport:`${s.transport} / ${s.authEnabled ? "On" : "Off"}`,
    };
    for (const [name, value] of Object.entries(metrics)) setValue($(`[data-metric="${name}"]`, view), value);
    cells.forEach(update);
    stagger(grid);
    const sum = cells.reduce((acc, cell) => acc + cell.counters.toolCalls, 0);
    if (total !== undefined) calls.push(Math.max(0, sum - total));
    total = sum;
    calls.splice(0, calls.length - 30);
    sparkline($(".spark", view), calls);
    const recent = $("#recent", view);
    $(".skeleton", recent)?.remove();
    if ($(".empty", recent) && events.length) recent.replaceChildren();
    syncEvents(recent, events, 15);
    $("#app .notice").textContent = "";
  });

  grid.onclick = event => {
    const button = event.target.closest("[data-cell]");
    if (!button) return;
    const { cell:id, verb } = button.dataset;
    busy(button, async () => {
      if (verb === "restart" && !await confirmAction("Restart cell?", `<p>Restart ${esc(id)}? Active calls may be interrupted.</p>`)) return;
      await api(`${admin}/cells/${encodeURIComponent(id)}/${verb}`, { body:{} });
      toast(`${id}: ${verb} requested`);
      await refresh();
    });
  };
}

/* ---------- catalog ---------- */

export function catalog(view) {
  view.innerHTML = `${screenTitle("Tool catalog", '<span class="label" id="count"></span>')}
    <label>${t("Search tools")}<input type="search" id="query" placeholder="${t("Name or description")}"></label>
    <div class="chips" role="group" aria-label="Cell"></div>
    <section class="card"><div id="tools">${skeleton(6)}</div><button type="button" class="ghost" id="more" hidden>${t("Load more")}</button></section>`;
  const query = $("#query", view), chips = $(".chips", view), list = $("#tools", view), more = $("#more", view);
  let cell = "", cursor, timer, revision = 0;
  async function load(next = false) {
    const current = ++revision;
    const params = new URLSearchParams({ q:query.value.trim(), cell, limit:"60" });
    if (next) params.set("cursor", cursor);
    try {
      const data = await api(`${admin}/catalog?${params}`);
      if (revision !== current) return;
      if (!chips.childElementCount) {
        chips.innerHTML = [{ id:"", tools:data.total }, ...data.cells].map(({ id, tools }) =>
          `<button type="button" class="chip" data-id="${esc(id)}" aria-pressed="${!id}">${esc(id.replace("hela-", "").replaceAll("_", "") || "all")} <small>${tools}</small></button>`).join("");
      }
      if (!next) list.replaceChildren();
      for (const tool of data.tools) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "tool";
        const access = tool.readOnly === undefined ? "" : pill(tool.readOnly ? "Read" : "Write", tool.readOnly ? "ok" : "warn");
        button.innerHTML = `<span class="split"><span class="mono">${esc(tool.name)}</span><span class="row">${access}<small>${esc(tool.cell)}</small></span></span>
          <span class="description">${esc(tool.description)}</span>`;
        button.onclick = () => {
          const element = modal(tool.name, `<p>${esc(tool.description)}</p><div class="label">${esc(tool.cell)} / Input schema</div>
            ${block(tool.inputSchema || {})}<button type="button" data-use>${t("Use in playground")}</button>`);
          $("[data-use]", element).onclick = () => { location.hash = `#/playground?tool=${encodeURIComponent(tool.name)}`; };
        };
        list.append(button);
      }
      if (!list.childElementCount) list.innerHTML = empty();
      $("#count", view).textContent = `${data.matched} / ${data.total} tools`;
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
    timer = setTimeout(load, delay);
  }
  query.oninput = () => search(250);
  chips.onclick = event => {
    const chip = event.target.closest("[data-id]");
    if (!chip) return;
    cell = chip.dataset.id;
    $$(".chip", chips).forEach(item => item.setAttribute("aria-pressed", item === chip));
    search(0);
  };
  more.onclick = () => busy(more, () => load(true));
  state.page.signal.addEventListener("abort", () => clearTimeout(timer));
  load();
}

/* ---------- playground ---------- */

const history = [];

function field(name, schema, required) {
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  const attributes = `data-arg="${esc(name)}" ${required ? "required" : ""}`;
  let control;
  if (schema.enum || type === "boolean") {
    const options = schema.enum ?? [true, false];
    control = `<select ${attributes} data-kind="json"><option value="">—</option>${options.map(value =>
      `<option value="${esc(JSON.stringify(value))}">${esc(value)}</option>`).join("")}</select>`;
  } else if (type === "number" || type === "integer") {
    control = `<input type="number" step="${type === "integer" ? 1 : "any"}" ${attributes} data-kind="number">`;
  } else if (type === "string") {
    control = `<textarea rows="1" ${attributes} data-kind="string"></textarea>`;
  } else {
    control = `<textarea rows="3" class="mono" ${attributes} data-kind="json" placeholder="JSON"></textarea>`;
  }
  return `<label><span>${esc(name)}${required ? " *" : ""} <small>${esc(type ?? "")}</small></span>${control}
    ${schema.description ? `<small class="hint">${esc(schema.description)}</small>` : ""}</label>`;
}

export function playground(view, params) {
  view.innerHTML = `${screenTitle("Playground", '<label class="check"><input type="checkbox" id="pipe">Pipe</label>')}
    <div class="columns"><form class="card">
      <label>Tool<input class="mono" required list="names" id="tool" autocomplete="off"></label><datalist id="names"></datalist>
      <div class="segmented" role="group" aria-label="Argument editor">
        <button type="button" data-mode="form" aria-pressed="true">Form</button>
        <button type="button" data-mode="json" aria-pressed="false">JSON</button></div>
      <div id="fields" class="stack"></div>
      <label id="raw" hidden>${t("JSON arguments")}<textarea id="args" spellcheck="false" rows="12">{}</textarea></label>
      <button type="submit">${t("Invoke")}</button></form>
    <div class="stack"><section class="card stack"><div class="split"><h2>${t("Result")}</h2><small id="took"></small></div>
      <div id="result" aria-live="polite"><span class="label">${t("Signal dormant")}</span></div></section>
      <section class="card stack"><h2>${t("History")}</h2><div id="past"></div></section></div></div>`;
  const form = $("form", view), tool = $("#tool", view), args = $("#args", view), raw = $("#raw", view);
  const fields = $("#fields", view), pipe = $("#pipe", view), result = $("#result", view);
  let tools = [], mode = "form", schema;
  const pipeExample = pretty({ steps:[{ cell:"hela-membrane", tool:"list_directory", args:{ path:"." } }], onError:"stop" });

  function readForm() {
    const value = {};
    for (const input of $$("[data-arg]", fields)) {
      const { arg, kind } = input.dataset;
      if (input.value === "") continue;
      if (kind === "string") value[arg] = input.value;
      else if (kind === "number") value[arg] = Number(input.value);
      else {
        try { value[arg] = JSON.parse(input.value); }
        catch { throw new Error(`${arg}: invalid JSON`); }
      }
    }
    return value;
  }

  function fillForm(value) {
    for (const input of $$("[data-arg]", fields)) {
      const entry = value[input.dataset.arg];
      input.value = entry === undefined ? "" : input.dataset.kind === "json" ? JSON.stringify(entry) : String(entry);
    }
  }

  function setMode(next) {
    if (next === "form" && (pipe.checked || !schema)) next = "json";
    if (next === mode) return;
    if (next === "json") {
      if (schema) args.value = pretty(readForm());
    } else fillForm(JSON.parse(args.value));
    mode = next;
  }

  function show() {
    raw.hidden = mode !== "json";
    fields.hidden = mode !== "form";
    $$("[data-mode]", view).forEach(button => button.setAttribute("aria-pressed", button.dataset.mode === mode));
    // Hidden required fields must not block submission.
    $$("[data-arg]", fields).forEach(input => { input.disabled = mode !== "form"; });
  }

  function selectTool() {
    const entry = tools.find(item => item.name === tool.value.trim());
    const properties = entry?.inputSchema?.properties;
    schema = properties && Object.keys(properties).length ? entry.inputSchema : undefined;
    fields.innerHTML = schema ? Object.entries(properties).map(([name, spec]) =>
      field(name, spec, schema.required?.includes(name))).join("") : "";
    args.value = "{}";
    mode = schema && !pipe.checked ? "form" : "json";
    show();
  }

  tool.onchange = selectTool;
  $$("[data-mode]", view).forEach(button => {
    button.onclick = () => {
      try { setMode(button.dataset.mode); show(); }
      catch (error) { report(error); }
    };
  });
  pipe.onchange = () => {
    tool.readOnly = pipe.checked;
    tool.value = pipe.checked ? "hela.pipe" : "";
    selectTool();
    if (pipe.checked) args.value = pipeExample;
  };

  function drawHistory() {
    $("#past", view).innerHTML = history.map((item, i) => `<button type="button" class="tool" data-past="${i}">
      <span class="split"><span class="mono">${esc(item.tool)}</span>${pill(item.ok ? "OK" : "Error", item.ok ? "ok" : "bad")}</span>
      <span class="description mono">${esc(JSON.stringify(item.args).slice(0, 120))}</span></button>`).join("") || empty();
  }
  $("#past", view).onclick = event => {
    const item = history[event.target.closest("[data-past]")?.dataset.past];
    if (!item) return;
    pipe.checked = item.tool === "hela.pipe";
    tool.readOnly = pipe.checked;
    tool.value = item.tool;
    selectTool();
    args.value = pretty(item.args);
    if (mode === "form") fillForm(item.args);
  };

  onSubmit(form, async () => {
    const body = { tool:tool.value.trim(), args:mode === "form" ? readForm() : JSON.parse(args.value) };
    if (!body.tool || !body.args || typeof body.args !== "object" || Array.isArray(body.args)) {
      throw new Error("Provide a tool name and a JSON object.");
    }
    result.innerHTML = skeleton(4);
    let started = performance.now();
    let ok = false;
    try {
      let response;
      try { response = await api(`${admin}/invoke`, { body }); }
      catch (error) {
        if (error.status !== 409 || !error.confirm) throw error;
        if (!await confirmAction("Confirm invocation", `<p>${t("This tool can change things.")}</p>${block(body)}`)) {
          result.textContent = t("Invocation cancelled");
          return;
        }
        started = performance.now();
        response = await api(`${admin}/invoke`, { body:{ ...body, confirm:true } });
      }
      ok = !(response.isError || response.result?.isError);
      const output = response.result?.content?.filter(item => item.type === "text").map(item => {
        try { return pretty(JSON.parse(item.text)); } catch { return item.text; }
      }).join("\n");
      result.innerHTML = `<div class="stack"><div class="row">${pill(ok ? "Success" : "Error", ok ? "ok" : "bad")}</div>
        ${copyable("Output", output || response.result)}<details><summary>${t("Raw JSON response")}</summary>${block(response)}</details></div>`;
      wireCopy(result);
    } catch (error) {
      result.innerHTML = pill("Error", "bad");
      throw error;
    }
    $("#took", view).textContent = `${Math.round(performance.now() - started)} ms`;
    history.unshift({ ...body, ok });
    history.splice(10);
    drawHistory();
  });

  drawHistory();
  selectTool();
  loadTools().then(list => {
    tools = list;
    $("#names", view).append(...list.map(item => new Option(item.cell, item.name)));
    const wanted = params.get("tool");
    if (wanted) { tool.value = wanted; selectTool(); }
  }).catch(error => report(error));
}

/* ---------- clients ---------- */

const RUNTIME_TOOLS = ["hela.catalog.list", "hela.catalog.search", "hela.pipe", "hela.agent.plan",
  "hela.agent.run", "hela.update.check", "hela.update.apply"];

function presets(ids) {
  const pick = names => names.map(name => `hela-${name}`).filter(id => ids.includes(id));
  return {
    "read-only":{ allowedCells:pick(["membrane", "genome", "enzyme"]), allowedRuntimeTools:RUNTIME_TOOLS.slice(0, 3), readOnly:true,
      note:"Look but not change. It can still read any file the runtime user can read." },
    standard:{ allowedCells:pick(["membrane", "genome", "enzyme", "cytosol", "phenotype", "mitosis", "plastid"]),
      allowedRuntimeTools:RUNTIME_TOOLS.slice(0, 4), readOnly:false,
      note:"No shell cells, but it writes files as the runtime user, so treat it as host access." },
    full:{ allowedCells:null, allowedRuntimeTools:null, readOnly:false, note:"Everything, including shell commands and updates." },
  };
}

function snippets(url, token) {
  const bearer = `Bearer ${token}`;
  return [
    ["Access token", token],
    ["MCP client config", pretty({ mcpServers:{ hela:{ url, headers:{ Authorization:bearer } } } })],
    ["Claude Code", `claude mcp add --transport http hela ${url} --header "Authorization: ${bearer}"`],
    ["Codex (config.toml)", `[mcp_servers.hela]\nurl = "${url}"\nhttp_headers = { Authorization = "${bearer}" }`],
  ];
}

function reveal(token) {
  const url = state.session.mcpUrl || `${location.origin}/mcp`;
  const element = modal("Client credentials", `<p class="bad">${t("Copy now, it will not be shown again.")}</p>
    ${state.session.mcpUrl ? "" : '<p class="hint">The URL assumes a proxy serving /mcp on this host. Set HELA_CONSOLE_MCP_URL if yours differs.</p>'}
    ${snippets(url, token).map(([label, value]) => copyable(label, value)).join("")}
    <button type="button" data-done>${t("Done")}</button>`, { sticky:true });
  wireCopy(element);
  $("[data-done]", element).onclick = () => element.close();
}

/** Creates a token; a runtime too old to honour read-only must not leave a writable one behind. */
async function issue(body) {
  const { token, record } = await api(`${admin}/tokens`, { body });
  if (body.readOnly && !record?.readOnly) {
    await api(`${admin}/tokens/${encodeURIComponent(record.id)}`, { method:"DELETE" });
    throw new Error("This runtime cannot enforce read-only tokens. Update HeLa Runtime first.");
  }
  return token;
}

const choices = (title, name, values) => `<fieldset><legend>${title}</legend>${values.map(value =>
  `<label class="check"><input type="checkbox" name="${name}" value="${esc(value)}">${esc(value)}</label>`).join("")}</fieldset>`;

async function createToken(refresh) {
  const { cells } = await api(`${admin}/catalog?limit=1`);
  const ids = cells.map(cell => cell.id).filter(id => id !== "__runtime__");
  const known = presets(ids);
  const element = modal(t("Create token"), `<form>
    <label>${t("Label")}<input required name="label" maxlength="80" pattern=".*\\S.*" autocomplete="off" autofocus></label>
    <label>${t("Scope preset")}<select name="preset">${[...Object.keys(known), "custom"].map(name => `<option>${name}</option>`).join("")}</select></label>
    <p id="scope" class="hint"></p>
    <div id="custom" class="stack" hidden><div class="columns">${choices(t("Allowed cells"), "cells", ids)}${choices(t("Runtime tools"), "tools", RUNTIME_TOOLS)}</div>
      <label class="check"><input type="checkbox" name="readOnly">${t("Read-only tools only")}</label></div>
    <label>${t("Expiry (optional)")}<input type="datetime-local" name="expiry"></label>
    <button type="submit">${t("Create token")}</button></form>`);
  const form = $("form", element), preset = $("select", form);
  preset.onchange = () => {
    const chosen = known[preset.value];
    $("#custom", form).hidden = Boolean(chosen);
    $("#scope", form).textContent = chosen
      ? `${t(chosen.note)} ${chosen.allowedCells ? chosen.allowedCells.join(" · ") : ""}`
      : t("Pick cells and runtime tools. Limited tokens get only the read-only tools of hela-mitosis.");
  };
  preset.onchange();
  onSubmit(form, async data => {
    const chosen = known[data.get("preset")]
      ?? { allowedCells:data.getAll("cells"), allowedRuntimeTools:data.getAll("tools"), readOnly:data.has("readOnly") };
    const expiry = data.get("expiry");
    if (expiry && Date.parse(expiry) <= Date.now()) throw new Error("Expiry must be in the future.");
    const token = await issue({ label:data.get("label").trim(), allowedCells:chosen.allowedCells,
      allowedRuntimeTools:chosen.allowedRuntimeTools, readOnly:chosen.readOnly,
      expiresAt:expiry ? new Date(expiry).toISOString() : null });
    reveal(token);
    await refresh();
  });
}

export function clients(view, params, { statusInfo }) {
  view.innerHTML = `${screenTitle("Client tokens", `<button type="button" id="create">${t("Create token")}</button>`)}
    <p class="notice warning" id="open" hidden>${t("Authentication is off on this runtime: anyone who reaches /mcp can use it, and tokens or revocation have no effect.")}</p>
    <section class="card scroll" id="tokens">${skeleton(4)}</section>`;
  const panel = $("#tokens", view);
  statusInfo().then(status => { $("#open", view).hidden = status.authEnabled; }).catch(error => report(error));
  async function refresh() {
    const { tokens } = await api(`${admin}/tokens`);
    panel.innerHTML = tokens.length ? `<table><thead><tr>${["Label", "Key ID", "Scope", "Created", "Last used", "Status", "Action"].map(s => `<th>${t(s)}</th>`).join("")}</tr></thead>
      <tbody>${tokens.map((token, i) => `<tr><td>${esc(token.label)}</td><td class="mono">${esc(token.keyId.slice(0, 10))}</td>
        <td>${token.readOnly ? pill(t("Read-only"), "ok") : ""} ${token.allowedCells?.length ?? "All"} cells / ${token.allowedRuntimeTools?.length ?? "All"} runtime tools</td>
        <td>${esc(stamp(token.createdAt))}</td><td>${esc(stamp(token.lastUsedAt))}</td>
        <td>${token.active ? pill(t("Active"), "ok") : pill(t(token.revokedAt ? "Revoked" : "Expired"), "bad")}</td>
        <td>${token.active ? `<span class="row"><button type="button" class="ghost sm" data-rotate="${i}">${t("Rotate")}</button>
          <button type="button" class="ghost sm" data-revoke="${i}">${t("Revoke")}</button></span>` : "—"}</td></tr>`).join("")}</tbody></table>` : empty();
    const revoke = token => api(`${admin}/tokens/${encodeURIComponent(token.id)}`, { method:"DELETE" });
    $$("[data-revoke]", panel).forEach(button => {
      const token = tokens[button.dataset.revoke];
      button.onclick = () => busy(button, async () => {
        if (!await confirmAction("Revoke token?", `<p>Remove access for ${esc(token.label)} (${esc(token.keyId)})?</p>`)) return;
        const response = await revoke(token);
        toast(response.revoked ? "Token revoked" : "Token already inactive");
        await refresh();
      });
    });
    $$("[data-rotate]", panel).forEach(button => {
      const token = tokens[button.dataset.rotate];
      button.onclick = () => busy(button, async () => {
        if (!await confirmAction("Rotate token?", `<p>Issue a new secret for ${esc(token.label)} and revoke the old one now?</p>`)) return;
        const secret = await issue({ label:token.label, allowedCells:token.allowedCells, allowedRuntimeTools:token.allowedRuntimeTools,
          readOnly:Boolean(token.readOnly), expiresAt:token.expiresAt });
        // The new secret is shown even if revoking the old one fails, so it is never live and unknown.
        const revoked = await revoke(token).then(() => null, error => error);
        reveal(secret);
        await refresh();
        if (revoked) throw new Error(`The old token is still active: ${revoked.message}`);
      });
    });
  }
  const create = $("#create", view);
  create.onclick = () => busy(create, () => createToken(refresh));
  refresh().catch(error => { panel.textContent = "Tokens unavailable"; report(error); });
  if (params.get("new")) create.click();
}

/* ---------- logs ---------- */

export function logs(view) {
  view.innerHTML = `${screenTitle("Logs", '<span id="stream" class="pill">Connecting</span>')}
    <div class="columns"><section class="card stack"><h2>${t("Runtime events")}</h2>
      <div class="row"><label>${t("Filter")}<input type="search" id="match" placeholder="cell, tool, error"></label>
        <label class="check"><input type="checkbox" id="failures">${t("Failures only")}</label>
        <button type="button" class="ghost sm" id="pause" aria-pressed="false">${t("Pause")}</button></div>
      <div class="events scroll" id="events">${skeleton(6)}</div></section>
    <section class="card stack"><h2>${t("Audit trail")}</h2>
      <form><div class="row"><label>${t("Token ID")}<input name="tokenId"></label><label>${t("Cell")}<input name="cell"></label></div>
        <button type="submit" class="ghost">${t("Filter")}</button></form>
      <div class="events scroll" id="audit">${skeleton(6)}</div></section></div>`;
  const events = $("#events", view), audit = $("#audit", view), stream = $("#stream", view);
  const match = $("#match", view), failures = $("#failures", view), pause = $("#pause", view);
  const { signal } = state.page;
  let held = [], paused = false, source, retry, delay = 1000;

  function filter() {
    const text = match.value.toLowerCase();
    $$(".event", events).forEach(row => {
      row.hidden = (failures.checked && !row.matches(".failed, .denied")) || !row.textContent.toLowerCase().includes(text);
    });
  }
  function add(list) {
    if ($(".empty, .skeleton", events) && list.length) events.replaceChildren();
    syncEvents(events, list);
    filter();
  }
  match.oninput = failures.onchange = filter;
  pause.onclick = () => {
    paused = !paused;
    pause.textContent = t(paused ? "Resume" : "Pause");
    pause.setAttribute("aria-pressed", paused);
    if (!paused) { add(held.reverse()); held = []; }
  };

  const history = async () => add((await api(`${admin}/logs?limit=200`)).events);
  // Every (re)connect reloads history, which covers whatever happened while disconnected.
  function connect() {
    if (signal.aborted) return;
    source = new EventSource(`${admin}/events`);
    source.onopen = () => {
      delay = 1000;
      stream.textContent = "Live";
      stream.className = "pill ok live";
      history().catch(error => report(error));
    };
    source.onerror = () => {
      source.close();
      stream.textContent = `Reconnecting`;
      stream.className = "pill warn live";
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30000);
      history().catch(error => report(error));
    };
    source.addEventListener("runtime", event => {
      let row;
      try { row = JSON.parse(event.data); } catch { return; }
      if (paused) held.push(row);
      else add([row]);
    });
  }
  signal.addEventListener("abort", () => { source?.close(); clearTimeout(retry); });
  history().catch(error => report(error)).finally(connect);

  const form = $("form", view);
  onSubmit(form, async data => {
    const rows = (await api(`${admin}/audit?${new URLSearchParams([...data, ["limit", "200"]])}`)).events;
    audit.innerHTML = rows.map(eventRow).join("") || empty();
  });
  form.requestSubmit();
}

/* ---------- updates ---------- */

export function updates(view, params) {
  view.innerHTML = `${screenTitle("Updates")}<section class="card stack">
    <div class="row"><button type="button" id="check">${t("Check for updates")}</button>
    <button type="button" class="ghost" id="apply">${t("Apply update")}</button></div>
    <div class="stack" id="update" aria-live="polite"></div></section>`;
  const output = $("#update", view), check = $("#check", view), apply = $("#apply", view);
  async function run(install) {
    if (install && !await confirmAction("Apply update?", `<p>${t("Install the latest verified snapshot. A restart may interrupt runtime calls.")}</p>`, { word:"APPLY" })) return;
    const other = install ? check : apply;
    other.disabled = true;
    output.innerHTML = skeleton(3);
    try {
      const { result } = install ? await api(`${admin}/updates/apply`, { body:{ confirm:true } }) : await api(`${admin}/updates/check`);
      const failed = result?.ok === false;
      const restart = !failed && (result?.restartRequired || result?.requiresRestart || /restart required|requires? (?:a )?restart/i.test(result?.message || result?.text || ""));
      const facts = [["Installed", result?.installedSnapshot], ["Latest", result?.latestSnapshot], ["Profile", result?.installedProfile],
        ["Changes", result?.changes?.length]].filter(([, value]) => value !== undefined);
      output.innerHTML = `<div class="row">${pill(t(failed ? "Failed" : result?.available ? "Update available" : result?.status ?? "Done"),
          failed ? "bad" : result?.available ? "warn" : "ok")}</div>
        ${restart ? `<p class="notice">${t("Restart required · Restart the runtime and reconnect clients.")}</p>` : ""}
        <dl class="facts">${facts.map(([name, value]) => `<div><dt>${t(name)}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>
        <details ${failed ? "open" : ""}><summary>Raw JSON response</summary>${block(result)}</details>`;
    } catch (error) {
      output.replaceChildren();
      throw error;
    } finally { other.disabled = false; }
  }
  check.onclick = () => busy(check, () => run(false));
  apply.onclick = () => busy(apply, () => run(true));
  if (params.get("check")) check.click();
}

/* ---------- settings ---------- */

/** TOTP turns on only after a code from the authenticator is accepted. */
export function enrollTotp(totp, done = () => {}) {
  const element = modal("Authenticator setup", `<p>${t("Scan the code, then enter the 6 digits it shows. TOTP stays off until then.")}</p>
    ${qrSvg(totp.otpauthUrl, "TOTP enrolment QR code")}
    ${copyable("TOTP secret", totp.secret)}
    <form><label>${t("Code")}<input class="mono" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required autofocus></label>
    <button type="submit">${t("Confirm")}</button></form>`, { sticky:true });
  wireCopy(element);
  onSubmit($("form", element), async data => {
    await api("/api/settings/totp/confirm", { body:{ code:data.get("code") } });
    state.session.totpEnabled = true;
    element.close();
    toast("TOTP enabled");
    done();
  });
}

export function settings(view) {
  const enabled = state.session.totpEnabled;
  const password = (label, name, fresh) => `<label>${t(label)}<input type="password" name="${name}" required
    ${fresh ? 'minlength="12" autocomplete="new-password" placeholder="At least 12 characters"' : 'autocomplete="current-password"'}></label>`;
  view.innerHTML = `${screenTitle("Settings")}<div class="columns">
    <form class="card" id="password"><h2>${t("Change password")}</h2>
      ${password("Current password", "currentPassword")}${password("New password", "newPassword", true)}${password("Confirm new password", "confirm", true)}
      <button type="submit">${t("Change password")}</button></form>
    <div class="stack">
      <form class="card" id="totp"><div class="split"><h2>${t("Authenticator")}</h2>${pill(t(enabled ? "TOTP on" : "TOTP off"), enabled ? "ok" : "")}</div>
        ${password("Admin password", "password")}<button type="submit">${t(enabled ? "Disable TOTP" : "Enable TOTP")}</button></form>
      <section class="card stack"><h2>${t("Sessions")}</h2>
        <p>${t("Sessions expire after 8 hours idle or 24 hours total. Changing your password signs out all other sessions. Restarting the console signs everyone out.")}</p></section></div></div>`;
  const change = $("#password", view);
  onSubmit(change, async data => {
    const { currentPassword, newPassword, confirm } = Object.fromEntries(data);
    if (newPassword !== confirm) throw new Error("Passwords do not match.");
    await api("/api/settings/password", { body:{ currentPassword, newPassword } });
    change.reset();
    toast(t("Password changed"));
  });
  onSubmit($("#totp", view), async (data, form) => {
    const response = await api("/api/settings/totp", { body:{ password:data.get("password"), enable:!enabled } });
    form.reset();
    if (response.totp) return enrollTotp(response.totp, () => settings(view));
    state.session.totpEnabled = response.totpEnabled;
    toast("TOTP disabled");
    settings(view);
  });
}
