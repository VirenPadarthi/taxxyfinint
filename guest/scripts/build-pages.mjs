// Builds the GitHub Pages site into _site/: bundles src/browser/main.ts and copies static files.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "_site");
const esbuild = process.env.ESBUILD_BIN ?? join(root, "node_modules/.bin/esbuild");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
execFileSync(esbuild, [join(root, "src/browser/main.ts"), "--bundle", "--format=esm", "--platform=browser", "--target=es2022", "--minify", `--outfile=${join(out, "app.js")}`, "--log-level=warning"], { stdio: "inherit" });
for (const f of ["index.html", "privacy.html", "terms.html", "security.html"]) cpSync(join(root, "pages", f), join(out, f));
writeFileSync(join(out, "styles.css"), readFileSync(join(root, "web/styles.css"), "utf8") + "\n" + readFileSync(join(root, "pages/extra.css"), "utf8"));
for (const f of ["favicon.svg", "favicon.ico", "robots.txt"]) if (existsSync(join(root, "web", f))) cpSync(join(root, "web", f), join(out, f));
writeFileSync(join(out, ".nojekyll"), "");
console.log("built _site/");
