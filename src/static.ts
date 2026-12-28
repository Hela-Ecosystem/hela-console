import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { HttpError } from "./http.js";

const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  woff2: "font/woff2",
  svg: "image/svg+xml",
  png: "image/png",
  ico: "image/x-icon",
};

const ROOT_FILES: Record<string, string> = {
  "/": "index.html",
  "/styles.css": "styles.css",
  "/app.js": "app.js",
  "/views.js": "views.js",
  "/ui.js": "ui.js",
  "/qr.js": "qr.js",
};

const NESTED_FILE = /^\/(?:fonts\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.woff2|assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:svg|png|ico))$/;

export async function serveStatic(res: ServerResponse, publicDir: string, path: string, head: boolean): Promise<void> {
  const relative = ROOT_FILES[path] ?? (NESTED_FILE.test(path) && !path.includes("..") ? path.slice(1) : undefined);
  if (!relative) throw new HttpError(404, "Not found");
  let content: Buffer;
  try {
    content = await readFile(join(publicDir, relative));
  } catch {
    throw new HttpError(404, "Not found");
  }
  res.writeHead(200, {
    "Content-Type": MIME[relative.slice(relative.lastIndexOf(".") + 1)],
    "Content-Length": content.length,
    "Cache-Control": "no-cache",
  });
  res.end(head ? undefined : content);
}
