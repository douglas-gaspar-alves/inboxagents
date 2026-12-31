import { chmod, cp, rm } from "node:fs/promises";

// Include the official Build Output v1 artifact. Users don't need a compiler or Vite.
await rm("dist/worker", { recursive: true, force: true });
await cp(".cloudflare/output/v1", "dist/worker", { recursive: true });
await chmod("dist/cli/index.js", 0o755);
