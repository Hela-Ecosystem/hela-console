// Shell, sign-in, hash routing and the command palette.
import { $, $$, admin, api, busy, esc, lang, newPage, notice, onSubmit, pill, report, setupModal,
  skeleton, stamp, state, t, toast, closeModal } from "./ui.js";
import { catalog, clients, enrollTotp, logs, overview, playground, settings, updates, loadTools } from "./views.js";

const app = $("#app");
const palette = $("#palette");
const screens = [
  ["Monitor", [["overview", "Overview", overview], ["logs", "Logs", logs]]],
  ["Tools", [["catalog", "Catalog", catalog], ["playground", "Playground", playground]]],
  ["Operate", [["clients", "Clients", clients], ["updates", "Updates", updates], ["settings", "Settings", settings]]],
];
const flat = screens.flatMap(([, items]) => items);

async function initialize() {
  newPage();
  closeModal();
  state.session = {};
  app.className = "";
  app.innerHTML = skeleton(4);
  try {
    state.session = await api("/api/auth/session");
    if (state.session.authenticated) return shell();
    signIn();
  } catch (error) {
    if (error.name === "AbortError") return;
    app.innerHTML = `${notice}<button>${t("Retry")}</button>`;
    report(error);
    $("button", app).onclick = initialize;
  }
}

function signIn() {
  const setup = state.session.bootstrapRequired;
  app.innerHTML = `<section class="auth">
    <div class="label accent">${t(setup ? "Archive initialization" : "Secure archive access")}</div>
    <h1>HeLa Console</h1>
    <form>${notice}
      ${setup ? `<label>${t("Bootstrap token")}<input class="mono" name="bootstrapToken" type="password" autocomplete="off" required></label>` : ""}
      ${setup ? `<label>${t("Username (optional)")}<input name="username" autocomplete="username" maxlength="64"></label>`
        : state.session.usernameRequired ? `<label>${t("Username")}<input name="username" autocomplete="username" maxlength="64" required autofocus></label>` : ""}
      <label>${t("Admin password")}<input type="password" name="password" required
        ${setup ? 'minlength="12" autocomplete="new-password" placeholder="At least 12 characters"' : 'autocomplete="current-password"'} ${state.session.usernameRequired ? "" : "autofocus"}></label>
      ${setup ? `<label class="check"><input type="checkbox" name="enableTotp">${t("Set up TOTP")}</label>`
        : state.session.totpEnabled ? '<label>TOTP<input class="mono" inputmode="numeric" name="totp" autocomplete="one-time-code" placeholder="000000" pattern="[0-9]{6}" required></label>' : ""}
      <button class="lg" type="submit">${t(setup ? "Initialize archive" : "Authorize access")}</button>
    </form></section>`;
  onSubmit($("form", app), async (fields, form) => {
    const body = Object.fromEntries(fields);
    if (setup) body.enableTotp = fields.has("enableTotp");
    const data = await api(`/api/auth/${setup ? "setup" : "login"}`, { body });
    form.reset();
    state.session = await api("/api/auth/session");
    shell();
    if (data.totp) enrollTotp(data.totp);
    toast("Access authorized");
  });
}

function signOut(event) {
  busy(event.currentTarget, async () => {
    await api("/api/auth/logout", { body:{} });
    await initialize();
  });
}

function shell() {
  app.className = "shell";
  let number = 0;
  app.innerHTML = `<aside class="sidebar">
      <div class="brand"><strong>HeLa Console</strong><span class="meta" id="version">Runtime</span></div>
      <nav aria-label="Console"><span class="nav-marker" aria-hidden="true"></span>${screens.map(([group, items]) => `
        <span class="label group">${t(group)}</span>${items.map(([id, name]) =>
          `<a href="#/${id}" data-screen="${id}"><small>${String(++number).padStart(2, "0")}</small>${t(name)}</a>`).join("")}`).join("")}
      </nav></aside>
    <div class="workspace">
      <header class="topbar"><span class="label" id="crumb"></span>
        <div class="row"><div class="row" id="status"></div>
          <div class="segmented" role="group" aria-label="${t("Language")}">${["en", "id"].map(code =>
            `<button type="button" data-lang="${code}" aria-pressed="${lang() === code}">${code.toUpperCase()}</button>`).join("")}</div>
          <button type="button" class="ghost sm" id="search">${t("Search")} <kbd>Ctrl K</kbd></button>
          <button type="button" class="ghost sm" id="logout">${t("Sign out")}</button></div></header>
      ${notice}<div id="view"></div>
      <footer><span>HeLa / Runtime archive</span><span id="sync"></span></footer></div>`;
  $("#logout").onclick = signOut;
  $("#search").onclick = openPalette;
  $$("[data-lang]").forEach(button => {
    button.onclick = () => {
      localStorage.setItem("hela-lang", button.dataset.lang);
      document.documentElement.lang = button.dataset.lang;
      shell();
    };
  });
  route();
}

function route() {
  if (!state.session.authenticated || !$("#view")) return;
  const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const index = Math.max(0, flat.findIndex(([id]) => id === path));
  const [id, name, render] = flat[index];
  newPage();
  closeModal();
  $$("nav a").forEach(link => {
    if (link.dataset.screen !== id) return link.removeAttribute("aria-current");
    link.setAttribute("aria-current", "page");
    link.scrollIntoView({ block:"nearest", inline:"nearest" });
  });
  moveMarker();
  $("#crumb").textContent = `SPEC_${String(index + 1).padStart(2, "0")} // ${t(name).toUpperCase()}`;
  document.title = `${t(name)} · HeLa Console`;
  $("#app .notice").textContent = "";
  const view = document.createElement("div");
  view.id = "view";
  $("#view").replaceWith(view);
  statusInfo().catch(error => report(error));
  render(view, new URLSearchParams(query), { statusInfo });
}

function moveMarker() {
  const link = $('nav a[aria-current]');
  const marker = $(".nav-marker");
  if (!link || !marker) return;
  marker.style.setProperty("--x", `${link.offsetLeft}px`);
  marker.style.setProperty("--y", `${link.offsetTop}px`);
  marker.style.setProperty("--w", `${link.offsetWidth}px`);
  marker.style.setProperty("--h", `${link.offsetHeight}px`);
}

async function statusInfo(options) {
  const status = await api(`${admin}/status`, options);
  $("#version").textContent = `Runtime v${status.version} · ${status.profile}`;
  const markup = pill(status.readiness, status.ready ? "ok live" : "bad")
    + pill(status.authEnabled ? "Auth on" : "Auth off", status.authEnabled ? "" : "warn");
  if ($("#status").innerHTML !== markup) $("#status").innerHTML = markup;
  $("#sync").textContent = `PID ${status.pid} / Sync ${stamp(Date.now())}`;
  return status;
}

async function openPalette() {
  if (palette.open) return palette.close();
  palette.innerHTML = `<input type="search" role="combobox" aria-expanded="true" aria-controls="commands" aria-label="${t("Search")}"
    placeholder="${t("Search")}…" autocomplete="off" autofocus><ul id="commands" role="listbox"></ul>`;
  palette.showModal();
  const input = $("input", palette), list = $("ul", palette);
  const go = hash => () => { if (location.hash === hash) route(); else location.hash = hash; };
  const commands = [
    ...flat.map(([id, name]) => ({ label:t(name), hint:t("Screen"), run:go(`#/${id}`) })),
    { label:t("Create token"), hint:t("Action"), run:go("#/clients?new=1") },
    { label:t("Check for updates"), hint:t("Action"), run:go("#/updates?check=1") },
    { label:t("Sign out"), hint:t("Action"), run:() => $("#logout").click() },
  ];
  let matches = [], selected = 0;
  function select(index) {
    selected = (index + matches.length) % matches.length || 0;
    $$("li", list).forEach((item, i) => item.setAttribute("aria-selected", i === selected));
    const current = list.children[selected];
    if (current) input.setAttribute("aria-activedescendant", current.id);
    current?.scrollIntoView({ block:"nearest" });
  }
  function draw() {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    matches = commands.filter(command => words.every(word => command.label.toLowerCase().includes(word))).slice(0, 40);
    list.innerHTML = matches.map((command, i) =>
      `<li id="command-${i}" role="option"><span>${esc(command.label)}</span><small>${esc(command.hint)}</small></li>`).join("")
      || `<li class="label">${t("No records")}</li>`;
    select(0);
  }
  function run(index) {
    const command = matches[index];
    if (!command) return;
    palette.close();
    command.run();
  }
  input.oninput = draw;
  input.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      select(selected + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(selected);
    }
  };
  list.onclick = event => {
    const item = event.target.closest("li[id]");
    if (item) run(Number(item.id.slice(8)));
  };
  draw();
  try {
    const tools = await loadTools();
    commands.push(...tools.map(tool => ({ label:tool.name, hint:tool.cell, run:go(`#/playground?tool=${encodeURIComponent(tool.name)}`) })));
    draw();
  } catch (error) { report(error); }
}

state.onExpired = initialize;
document.documentElement.lang = lang();
setupModal();
palette.addEventListener("click", event => { if (event.target === palette) palette.close(); });
document.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && state.session.authenticated) {
    event.preventDefault();
    openPalette();
  }
});
addEventListener("hashchange", route);
addEventListener("resize", moveMarker);
initialize();
