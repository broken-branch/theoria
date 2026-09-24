import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";

export const assets = new Map([
  ["/", { type: "text/html; charset=utf-8", body: readFileSync(new URL("./index.html", import.meta.url)) }],
  ["/app.js", { type: "text/javascript; charset=utf-8", body: readFileSync(new URL("./app.js", import.meta.url)) }],
  ["/settings.js", { type: "text/javascript; charset=utf-8", body: readFileSync(new URL("./settings.js", import.meta.url)) }],
  ["/running.js", { type: "text/javascript; charset=utf-8", body: readFileSync(new URL("./running.js", import.meta.url)) }],
  ["/plan.js", { type: "text/javascript; charset=utf-8", body: readFileSync(new URL("./plan.js", import.meta.url)) }],
  ["/cards.js", { type: "text/javascript; charset=utf-8", body: readFileSync(new URL("./cards.js", import.meta.url)) }],
  ["/theme.js", { type: "text/javascript; charset=utf-8", body: readFileSync(new URL("./theme.js", import.meta.url)) }],
  ["/style.css", { type: "text/css; charset=utf-8", body: readFileSync(new URL("./style.css", import.meta.url)) }],
]);

export function serveAsset(url: string, response: ServerResponse): boolean {
  const asset = assets.get(url);
  if (!asset) return false;
  response.writeHead(200, { "content-type": asset.type, "cache-control": "no-store" });
  response.end(asset.body);
  return true;
}
