import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
const zipName = `facesearchai-chrome-extension-v${manifest.version}.zip`;
const outPath = resolve(root, zipName);

const includeEntries = [
  "manifest.json",
  "background.js",
  "content/crop-overlay.css",
  "content/crop-overlay.js",
  "sidepanel/index.html",
  "sidepanel/attribution.js",
  "sidepanel/panel.js",
  "sidepanel/panel.css",
  "icons/icon16.png",
  "icons/icon32.png",
  "icons/icon48.png",
  "icons/icon128.png",
];

for (const rel of includeEntries) {
  const full = resolve(root, rel);
  if (!existsSync(full)) {
    throw new Error(`Missing required extension file: ${rel}`);
  }
}

if (existsSync(outPath)) {
  rmSync(outPath);
}

execFileSync("zip", ["-X", "-q", outPath, ...includeEntries], { cwd: root });

const size = statSync(outPath).size;
console.log(`Packed ${zipName} (${includeEntries.length} files, ${size} bytes)`);
