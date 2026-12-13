import { copyFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const frontend = join(here, "..");
const packageRoot = join(frontend, "node_modules", "stockfish");
const sourceDirs = [join(packageRoot, "src"), join(packageRoot, "bin")];
const outDir = join(frontend, "public", "engine");

function findOne(pattern) {
  if (!statSync(packageRoot, { throwIfNoEntry: false })) {
    throw new Error("stockfish package is not installed; run npm install");
  }
  for (const sourceDir of sourceDirs) {
    if (!statSync(sourceDir, { throwIfNoEntry: false })) continue;
    const matches = readdirSync(sourceDir).filter((name) => pattern.test(name));
    if (matches.length > 0) return join(sourceDir, matches.sort().at(-1));
  }
  throw new Error(`No stockfish asset matched ${pattern}`);
}

mkdirSync(outDir, { recursive: true });
copyFileSync(findOne(/^stockfish-.*-lite-single.*\.js$/), join(outDir, "stockfish.js"));
copyFileSync(findOne(/^stockfish-.*-lite-single.*\.wasm$/), join(outDir, "stockfish.wasm"));
console.log("Copied lite single-threaded Stockfish WASM to public/engine/");
