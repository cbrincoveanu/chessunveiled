import { copyFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const frontend = join(here, "..");
const srcDir = join(frontend, "node_modules", "stockfish", "src");
const outDir = join(frontend, "public", "engine");

function findOne(pattern) {
  if (!statSync(srcDir, { throwIfNoEntry: false })) {
    throw new Error("stockfish package is not installed; run npm install");
  }
  const matches = readdirSync(srcDir).filter((name) => pattern.test(name));
  if (matches.length === 0) {
    throw new Error(`No stockfish asset matched ${pattern}`);
  }
  return join(srcDir, matches.sort().at(-1));
}

mkdirSync(outDir, { recursive: true });
copyFileSync(findOne(/^stockfish-.*-lite-single.*\.js$/), join(outDir, "stockfish.js"));
copyFileSync(findOne(/^stockfish-.*-lite-single.*\.wasm$/), join(outDir, "stockfish.wasm"));
console.log("Copied lite single-threaded Stockfish WASM to public/engine/");
