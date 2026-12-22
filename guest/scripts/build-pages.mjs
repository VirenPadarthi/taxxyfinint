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

execFileSync(esbuild, [join(root, "src/browser/main.ts"), "--bundle", "--format=esm", "--platform=browser", "--target=es2022", "--minify", `--outfile=${join(out, "app.js")}`, "--log-level=warning"], { stdio: "inherit" });
writeFileSync(join(out, "styles.css"), readFileSync(join(root, "web/styles.css"), "utf8") + "\n" + readFileSync(join(root, "pages/extra.css"), "utf8"));

// Content hashes in asset URLs so browsers fetch new versions right after a deploy.
const hash = (f) => createHash("sha256").update(readFileSync(join(out, f))).digest("hex").slice(0, 10);
const v = { app: hash("app.js"), css: hash("styles.css") };
for (const f of ["index.html", "privacy.html", "terms.html", "security.html"]) {
  let html = readFileSync(join(root, "pages", f), "utf8")
    .replace('src="app.js"', `src="app.js?v=${v.app}"`)
    .replace('href="styles.css"', `href="styles.css?v=${v.css}"`);
  writeFileSync(join(out, f), html);
}
for (const f of ["favicon.svg", "favicon.ico", "robots.txt"]) if (existsSync(join(root, "web", f))) cpSync(join(root, "web", f), join(out, f));
writeFileSync(join(out, ".nojekyll"), "");
console.log("built _site/");
