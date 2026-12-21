#!/usr/bin/env node
import { main } from "../src/index.js";

main().catch((err) => {
  console.error("[layeredy-mcp] fatal:", err?.stack || err);
  process.exit(1);
});
