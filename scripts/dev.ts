import { join, resolve } from "node:path";
import { buildUi } from "./build-ui";

const ROOT = resolve(import.meta.dir, "..");
const WEB_DIST = join(ROOT, "web-dist");

await buildUi();

const server = Bun.serve({
  port: 3000,
  async fetch(req) {
    const url = new URL(req.url);
    const pathname = url.pathname === "/" ? "/index.html" : url.pathname;
    if (pathname === "/index.html") {
      await buildUi();
    }
    const relPath = pathname.replace(/^\/+/, "");
    const file = Bun.file(join(WEB_DIST, relPath));
    if (await file.exists()) {
      const headers = new Headers({ "Cache-Control": "no-store" });
      if (relPath.endsWith(".wasm")) {
        headers.set("Content-Type", "application/wasm");
      } else if (relPath.endsWith(".js")) {
        headers.set("Content-Type", "application/javascript; charset=utf-8");
      }
      return new Response(file, { headers });
    }
    return new Response("Not Found", { status: 404 });
  },
});

console.log(`Chesso dev server running at http://localhost:${server.port}`);
