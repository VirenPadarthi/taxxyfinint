// Builds the static GitHub Pages site into _site/.
//
//   app.js / app.css     the TAXXY workspace (React + the original design system from ../src)
//   vendor/pdfjs/        pdf.js (PDF text layer + page rendering for OCR)
//   vendor/tesseract*/   Tesseract OCR engine (WebAssembly) and its worker
//   vendor/lang/         English OCR language data
//   examples/            synthetic example files (test/fixtures)
//
// Everything is served from this site: no CDN, no backend, no API keys.
// Local runs without the OCR packages set TAXXY_ALLOW_MISSING_VENDOR=1 (OCR then reports "unavailable").
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..");
const out = join(root, "_site");
const require = createRequire(join(root, "package.json"));
const esbuild = process.env.ESBUILD_BIN ?? require.resolve("esbuild/bin/esbuild");
const allowMissing = process.env.TAXXY_ALLOW_MISSING_VENDOR === "1";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const pkgDir = (name) => {
  for (const base of [join(root, "node_modules"), join(repo, "node_modules"), ...(process.env.NODE_PATH ?? "").split(":").filter(Boolean)]) {
    if (existsSync(join(base, name, "package.json"))) return join(base, name);
  }
  return null;
};

// ---- 1. App bundle
const stubs = process.env.TAXXY_ICON_STUBS; // local preview only: path to a lucide-react stub
execFileSync(
  esbuild,
  [
    join(root, "src/app/main.tsx"),
    "--bundle",
    "--format=esm",
    "--platform=browser",
    "--target=es2022",
    "--jsx=automatic",
    "--minify",
    "--legal-comments=linked",
    "--define:process.env.NODE_ENV=\"production\"",
    `--alias:@=${join(repo, "src")}`,
    ...(stubs ? [`--alias:lucide-react=${stubs}`] : []),
    `--outfile=${join(out, "app.js")}`,
    "--log-level=warning",
  ],
  { stdio: "inherit" },
);

// ---- 2. Styles: the original design system (src/styles.css) compiled with Tailwind for the classes the app uses
const tw = pkgDir("tailwindcss");
if (!tw) throw new Error("tailwindcss not found (run bun install at the repo root)");
const { compile } = await import(pathToFileURL(join(tw, "dist/lib.mjs")).href);
const sources = [
  ...readdirSync(join(root, "src/app")).map((f) => join(root, "src/app", f)),
  join(repo, "src/components/kit.tsx"),
  join(repo, "src/components/Atmosphere.tsx"),
].filter((f) => /\.(tsx?|ts)$/.test(f));
const candidates = new Set(sources.flatMap((f) => readFileSync(f, "utf8").match(/[^\s"'`{}<>=;]+/g) ?? []));
const compiler = await compile(readFileSync(join(repo, "src/styles.css"), "utf8"), {
  base: join(repo, "src"),
  loadStylesheet: async (id, base) => {
    if (id === "tailwindcss") return { content: readFileSync(join(tw, "index.css"), "utf8"), base, path: join(tw, "index.css") };
    const dir = pkgDir(id);
    let file = null;
    if (dir) {
      const pj = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      const dot = pj.exports?.["."];
      const listed = [pj.style, typeof dot === "string" ? dot : (dot?.style ?? dot?.default ?? dot?.import)].filter((x) => typeof x === "string" && x.endsWith(".css"));
      const dist = existsSync(join(dir, "dist")) ? readdirSync(join(dir, "dist")).filter((f) => f.endsWith(".css")).map((f) => `dist/${f}`) : [];
      file = [...listed, ...dist, "index.css"].map((f) => join(dir, f)).find(existsSync) ?? null;
    }
    if (!file) {
      if (allowMissing) return console.warn(`warning: stylesheet ${id} not installed; skipped`), { content: "", base, path: id };
      throw new Error(`stylesheet ${id} not found`);
    }
    return { content: readFileSync(file, "utf8"), base: dirname(file), path: file };
  },
  loadModule: async () => {
    throw new Error("plugins not supported");
  },
});
writeFileSync(join(out, "app.css"), compiler.build([...candidates]));

// ---- 3. Vendor files (served from this site)
const vendor = join(out, "vendor");
const need = (dir, what) => {
  if (dir) return true;
  if (allowMissing) return console.warn(`warning: ${what} not installed; skipped`), false;
  throw new Error(`${what} not installed (npm install in guest/)`);
};
const pdfjs = pkgDir("pdfjs-dist");
if (need(pdfjs, "pdfjs-dist")) {
  mkdirSync(join(vendor, "pdfjs"), { recursive: true });
  for (const f of ["pdf.min.mjs", "pdf.worker.min.mjs"]) cpSync(join(pdfjs, "build", f), join(vendor, "pdfjs", f));
  cpSync(join(pdfjs, "cmaps"), join(vendor, "pdfjs/cmaps"), { recursive: true });
  cpSync(join(pdfjs, "standard_fonts"), join(vendor, "pdfjs/standard_fonts"), { recursive: true });
  cpSync(join(pdfjs, "LICENSE"), join(vendor, "pdfjs/LICENSE"));
}
const tess = pkgDir("tesseract.js");
const core = pkgDir("tesseract.js-core") ?? (tess && existsSync(join(tess, "node_modules/tesseract.js-core")) ? join(tess, "node_modules/tesseract.js-core") : null);
const eng = pkgDir("@tesseract.js-data/eng");
if (need(tess && core && eng, "tesseract.js / tesseract.js-core / @tesseract.js-data/eng")) {
  mkdirSync(join(vendor, "tesseract"), { recursive: true });
  mkdirSync(join(vendor, "tesseract-core"), { recursive: true });
  mkdirSync(join(vendor, "lang"), { recursive: true });
  for (const f of ["tesseract.min.js", "worker.min.js"]) cpSync(join(tess, "dist", f), join(vendor, "tesseract", f));
  cpSync(join(tess, "LICENSE.md"), join(vendor, "tesseract/LICENSE.md"), { force: true, errorOnExist: false });
  for (const f of readdirSync(core)) if (/^tesseract-core.*\.(wasm\.js|wasm|js)$/.test(f)) cpSync(join(core, f), join(vendor, "tesseract-core", f));
  cpSync(join(eng, "4.0.0_best_int/eng.traineddata.gz"), join(vendor, "lang/eng.traineddata.gz"));
}

// ---- 4. Example files (synthetic) and static pages
mkdirSync(join(out, "examples"), { recursive: true });
for (const f of ["text-invoice.pdf", "scanned-statement.pdf", "mixed-report.pdf", "receipt.png", "bank-export.csv", "pnl-workbook.xlsx"]) {
  cpSync(join(root, "test/fixtures", f), join(out, "examples", f));
}
writeFileSync(join(out, "styles.css"), readFileSync(join(root, "web/styles.css"), "utf8") + "\n" + readFileSync(join(root, "pages/extra.css"), "utf8"));
const hash = (f) => createHash("sha256").update(readFileSync(join(out, f))).digest("hex").slice(0, 10);
const v = { app: hash("app.js"), appcss: hash("app.css"), css: hash("styles.css") };
writeFileSync(
  join(out, "index.html"),
  readFileSync(join(root, "pages/app.html"), "utf8").replace('src="app.js"', `src="app.js?v=${v.app}"`).replace('href="app.css"', `href="app.css?v=${v.appcss}"`),
);
for (const f of ["privacy.html", "terms.html", "security.html"]) {
  writeFileSync(join(out, f), readFileSync(join(root, "pages", f), "utf8").replace('href="styles.css"', `href="styles.css?v=${v.css}"`));
}
for (const f of ["favicon.svg", "favicon.ico", "robots.txt"]) if (existsSync(join(root, "web", f))) cpSync(join(root, "web", f), join(out, f));
writeFileSync(join(out, "404.html"), readFileSync(join(out, "index.html")));
writeFileSync(join(out, ".nojekyll"), "");
console.log("built _site/");
