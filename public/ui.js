// Shared DOM helpers, API client, dialogs and translations.
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const admin = "/api/admin/v1";
export const esc = value => String(value ?? "").replace(/[&<>"']/g, char =>
  ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);
export const pretty = value => JSON.stringify(value, null, 2);
export const stamp = date => date ? new Date(date).toLocaleString() : "—";

const ID = {
  "Overview":"Ringkasan", "Logs":"Log", "Catalog":"Katalog", "Playground":"Uji coba", "Clients":"Klien",
  "Updates":"Pembaruan", "Settings":"Pengaturan", "Monitor":"Pantau", "Tools":"Alat", "Operate":"Kelola",
  "Sign out":"Keluar", "Search":"Cari", "Close":"Tutup", "Cancel":"Batal", "Confirm":"Konfirmasi",
  "Copy":"Salin", "Copied":"Tersalin", "Done":"Selesai", "Retry":"Coba lagi", "Restart":"Mulai ulang",
  "Start":"Jalankan", "Revoke":"Cabut", "Rotate":"Ganti", "Create token":"Buat token", "Client tokens":"Token klien",
  "Cells":"Sel", "Recent events":"Peristiwa terbaru", "Tool catalog":"Katalog tool", "Search tools":"Cari tool",
  "Load more":"Muat lagi", "Use in playground":"Pakai di uji coba", "Invoke":"Jalankan", "Result":"Hasil",
  "History":"Riwayat", "Runtime events":"Peristiwa runtime", "Audit trail":"Jejak audit", "Pause":"Jeda",
  "Resume":"Lanjut", "Failures only":"Hanya gagal", "Filter":"Saring", "Check for updates":"Cek pembaruan",
  "Apply update":"Pasang pembaruan", "Change password":"Ganti kata sandi", "Current password":"Kata sandi saat ini",
  "New password":"Kata sandi baru", "Confirm new password":"Ulangi kata sandi baru", "Admin password":"Kata sandi admin",
  "Password changed":"Kata sandi diganti", "Authenticator":"Autentikator", "Sessions":"Sesi", "Language":"Bahasa",
  "Label":"Label", "Scope preset":"Preset akses", "Expiry (optional)":"Kedaluwarsa (opsional)",
  "Allowed cells":"Sel yang diizinkan", "Runtime tools":"Tool runtime", "Read-only tools only":"Hanya tool baca",
  "No records":"Belum ada data", "Loading":"Memuat", "Working…":"Memproses…",
};
export const lang = () => localStorage.getItem("hela-lang") === "id" ? "id" : "en";
export const t = text => lang() === "id" ? ID[text] ?? text : text;

export const pill = (text, color = "") => `<span class="pill ${color}">${esc(text)}</span>`;
export const block = value => `<pre>${esc(typeof value === "string" ? value : pretty(value))}</pre>`;
export const empty = () => `<p class="label empty">${t("No records")}</p>`;
export const skeleton = (rows = 3) => `<div class="skeleton" role="status" aria-label="${t("Loading")}">${"<i></i>".repeat(rows)}</div>`;
export const notice = '<div class="notice" role="alert"></div>';

/** Current session and the abort scope of the current screen. */
export const state = { session:{}, page:new AbortController(), onExpired:() => {} };

export function newPage() {
  state.page.abort();
  state.page = new AbortController();
  return state.page.signal;
}

export async function api(path, { body, method = body === undefined ? "GET" : "POST", background = false } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && state.session.csrfToken) headers["X-CSRF-Token"] = state.session.csrfToken;
  if (background) headers["X-Background"] = "1";
  const { signal } = state.page;
  const response = await fetch(path, { method, headers, credentials:"same-origin",
    body:body === undefined ? undefined : JSON.stringify(body), signal:method === "GET" ? signal : undefined });
  const data = await response.json().catch(() => ({}));
  signal.throwIfAborted();
  if (!response.ok || data.ok !== true) {
    if (state.session.authenticated && (data.error === "Unauthorized" || data.error === "Invalid CSRF token")) {
      state.onExpired();
      throw new DOMException("Session expired", "AbortError");
    }
    const retry = data.retryAfterSec ? ` Retry in ${data.retryAfterSec}s.` : "";
    throw Object.assign(new Error((data.error || `Request failed (${response.status})`) + retry),
      { status:response.status, confirm:data.requiresConfirmation });
  }
  return data;
}

export function toast(message) {
  const element = document.createElement("div");
  element.className = "toast";
  element.textContent = message;
  $("#toasts").append(element);
  setTimeout(async () => {
    element.classList.add("leaving");
    await Promise.allSettled(element.getAnimations().map(animation => animation.finished));
    element.remove();
  }, 4000);
}

export function report(error, target = $("#app .notice")) {
  if (error.name === "AbortError") return;
  if (target) target.textContent = error.message;
  else toast(error.message);
}

export async function busy(button, action) {
  if (button.disabled) return;
  // The open dialog covers the page, so its own notice comes first.
  const target = button.closest("dialog")?.querySelector(".notice")
    ?? button.closest("form")?.querySelector(".notice") ?? $("#app .notice");
  if (target) target.textContent = "";
  button.disabled = true;
  button.classList.add("working");
  button.setAttribute("aria-busy", "true");
  try { await action(); }
  catch (error) { report(error, target); }
  finally {
    button.disabled = false;
    button.classList.remove("working");
    button.removeAttribute("aria-busy");
  }
}

export function onSubmit(form, action) {
  form.addEventListener("submit", event => {
    event.preventDefault();
    busy($("button[type=submit]", form), () => action(new FormData(form), form));
  });
}

const dialog = () => $("#modal");

export function closeModal() {
  if (dialog().open) dialog().close();
}

export function modal(title, content, { sticky = false } = {}) {
  const element = dialog();
  element.dataset.sticky = sticky ? "1" : "";
  element.innerHTML = `<div class="stack">
    <div class="split rule"><h2 id="dialog-title">${esc(title)}</h2>
    <button type="button" class="ghost sm" data-close>${t("Close")}</button></div>${notice}${content}</div>`;
  $("[data-close]", element).onclick = () => element.close();
  if (!element.open) element.showModal();
  element.scrollTop = 0;
  return element;
}

export function setupModal() {
  const element = dialog();
  // A one-time secret must not vanish on a stray Escape.
  element.addEventListener("cancel", event => {
    if (element.dataset.sticky) event.preventDefault();
  });
  element.addEventListener("close", () => setTimeout(() => {
    if (!element.open) element.replaceChildren();
  }, 250));
}

export function confirmAction(title, content, { word } = {}) {
  const element = modal(title, `<form>${content}
    ${word ? `<label>Type ${esc(word)} to continue<input required pattern="${esc(word)}" autocomplete="off"></label>` : ""}
    <div class="row end"><button type="button" class="ghost" data-cancel autofocus>${t("Cancel")}</button>
    <button type="submit">${t("Confirm")}</button></div></form>`);
  return new Promise(resolve => {
    $("[data-cancel]", element).onclick = () => element.close();
    $("form", element).onsubmit = event => {
      event.preventDefault();
      resolve(true);
      element.close();
    };
    element.addEventListener("close", () => resolve(false), { once:true });
  });
}

export function copyButton(button, source) {
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent = `✔ ${t("Copied")}`;
      button.classList.add("copied");
      setTimeout(() => { button.textContent = t("Copy"); button.classList.remove("copied"); }, 1600);
    } catch {
      window.getSelection().selectAllChildren(source);
    }
  };
}

export const copyable = (label, value) => `<section class="secret stack"><div class="split">
  <span class="label">${esc(label)}</span><button type="button" class="ghost sm" data-copy>${t("Copy")}</button></div>
  ${block(value)}</section>`;

export function wireCopy(root) {
  $$("[data-copy]", root).forEach(button => copyButton(button, $("pre", button.closest("section"))));
}

/** Sets text and briefly highlights the element when the value changed. */
export function setValue(element, value) {
  const text = String(value);
  if (element.textContent === text) return;
  const first = element.textContent === "";
  element.textContent = text;
  if (first) return;
  element.classList.remove("changed");
  void element.offsetWidth;
  element.classList.add("changed");
}

export function stagger(container) {
  if (CSS.supports("animation-delay: calc(sibling-index() * 1ms)")) return;
  [...container.children].forEach((child, index) => child.style.setProperty("--index", index + 1));
}
