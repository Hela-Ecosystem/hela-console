import { readFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Session } from "./auth.js";
import { HttpError } from "./http.js";

const UPSTREAM_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

export interface AdminClientOptions {
  url: string;
  token?: string;
  tokenFile: string;
}

export class AdminClient {
  private readonly base: URL;

  constructor(private readonly options: AdminClientOptions) {
    this.base = new URL(options.url);
    if (this.base.protocol !== "http:" && this.base.protocol !== "https:") {
      throw new Error("HELA_ADMIN_URL must use http or https");
    }
  }

  /** Streams one request to the runtime admin API. Client headers other than content negotiation are dropped. */
  proxy(req: IncomingMessage, res: ServerResponse, path: string, body: Buffer, session: Session): void {
    const headers: Record<string, string | number> = { "X-Admin-Token": this.readToken() };
    if (req.headers.accept) headers.Accept = req.headers.accept;
    if (body.length > 0) {
      headers["Content-Type"] = req.headers["content-type"] ?? "application/json";
      headers["Content-Length"] = body.length;
    }

    const send = this.base.protocol === "https:" ? httpsRequest : httpRequest;
    const upstream = send({
      protocol: this.base.protocol,
      hostname: this.base.hostname.replace(/^\[|\]$/g, ""),
      port: this.base.port,
      method: req.method,
      path: `${this.base.pathname.replace(/\/$/, "")}${path}`,
      headers,
      agent: false,
    });

    const abort = () => {
      upstream.destroy();
      res.destroy();
    };
    session.closers.add(abort);
    res.on("close", () => {
      session.closers.delete(abort);
      upstream.destroy();
    });

    upstream.setTimeout(UPSTREAM_IDLE_TIMEOUT_MS, () => upstream.destroy(new Error("Upstream timeout")));
    upstream.on("error", () => {
      if (res.headersSent) res.destroy();
      else this.unavailable(res);
    });
    upstream.on("response", (response) => {
      if (response.statusCode === 401) {
        response.resume();
        const payload = JSON.stringify({ ok: false, error: "Runtime admin token rejected" });
        res.writeHead(502, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(payload);
        return;
      }
      const contentType = response.headers["content-type"] ?? "application/json";
      const streaming = contentType.startsWith("text/event-stream");
      if (streaming) upstream.setTimeout(0);
      res.writeHead(response.statusCode ?? 502, {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
        ...(streaming ? { "X-Accel-Buffering": "no" } : {}),
      });
      res.flushHeaders();
      response.on("error", () => res.destroy());
      response.pipe(res);
    });
    upstream.end(body);
  }

  private unavailable(res: ServerResponse): void {
    if (res.destroyed) return;
    const payload = JSON.stringify({ ok: false, error: "Runtime admin API unavailable" });
    res.writeHead(502, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(payload);
  }

  private readToken(): string {
    let token = this.options.token;
    if (!token) {
      try {
        token = readFileSync(this.options.tokenFile, "utf8");
      } catch {
        token = "";
      }
    }
    token = token.trim();
    if (!/^[\x21-\x7e]+$/.test(token)) throw new HttpError(502, "Runtime admin API unavailable");
    return token;
  }
}
