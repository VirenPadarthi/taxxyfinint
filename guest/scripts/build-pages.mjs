// Builds the GitHub Pages site into _site/: bundles src/browser/main.ts and copies static files.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "_site");
const esbuild = process.env.ESBUILD_BIN ?? join(root, "node_modules/.bin/esbuild");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Relay address (TAXXY_RELAY_URL env wins over guest/relay.json). Must be https and end in /api/guest-ai.
const relay = (process.env.TAXXY_RELAY_URL ?? JSON.parse(readFileSync(join(root, "relay.json"), "utf8")).url ?? "").trim();
let relayOrigin = "";
if (relay) {
  const u = new URL(relay);
  if (u.protocol !== "https:" || !u.pathname.endsWith("/api/guest-ai") || u.search || u.hash) throw new Error(`Bad relay URL: ${relay}`);
  relayOrigin = u.origin;
}
console.log(relay ? `relay: ${relay}` : "relay: none (visitors need their own key)");

execFileSync(esbuild, [join(root, "src/browser/main.ts"), "--bundle", "--format=esm", "--platform=browser", "--target=es2022", "--minify", `--define:__TAXXY_RELAY_URL__=${JSON.stringify(relay)}`, `--outfile=${join(out, "app.js")}`, "--log-level=warning"], { stdio: "inherit" });
writeFileSync(join(out, "styles.css"), readFileSync(join(root, "web/styles.css"), "utf8") + "\n" + readFileSync(join(root, "pages/extra.css"), "utf8"));

// Content hashes in asset URLs so browsers fetch new versions right after a deploy.
const hash = (f) => createHash("sha256").update(readFileSync(join(out, f))).digest("hex").slice(0, 10);
const v = { app: hash("app.js"), css: hash("styles.css") };
for (const f of ["index.html", "privacy.html", "terms.html", "security.html"]) {
  let html = readFileSync(join(root, "pages", f), "utf8")
    .replace('src="app.js"', `src="app.js?v=${v.app}"`)
    .replace('href="styles.css"', `href="styles.css?v=${v.css}"`);
  if (relayOrigin) html = html.replace("connect-src https://api.groq.com", `connect-src ${relayOrigin} https://api.groq.com`);
  writeFileSync(join(out, f), html);
}
for (const f of ["favicon.svg", "favicon.ico", "robots.txt"]) if (existsSync(join(root, "web", f))) cpSync(join(root, "web", f), join(out, f));
writeFileSync(join(out, ".nojekyll"), "");
console.log("built _site/");
