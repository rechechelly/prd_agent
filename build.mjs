import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const modules = path.dirname(
  path.dirname(require.resolve("react/package.json")),
);
const dist = path.join(modules, "@excalidraw/excalidraw/dist/prod");
const options = {
  entryPoints: ["src/main.js"],
  bundle: true,
  minify: true,
  write: false,
  target: "es2022",
  conditions: ["production"],
  nodePaths: [modules],
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.url": "location.href",
  },
  metafile: true,
  legalComments: "inline",
  loader: {
    ".html": "text",
    ".excalidrawlib": "json",
    ".woff2": "dataurl",
    ".woff": "dataurl",
    ".ttf": "dataurl",
  },
  logLevel: "warning",
};
const bundle = await esbuild.build({ ...options, outfile: "app.js", format: "iife" });
const js = bundle.outputFiles.find((f) => f.path.endsWith(".js")).text;
const css =
  fs
    .readFileSync(path.join(dist, "index.css"), "utf8")
    .replace(
      /url\("(\.\/fonts\/[^"]+)"\)/g,
      (_, f) =>
        "url(data:font/woff2;base64," +
        fs.readFileSync(path.join(dist, f)).toString("base64") +
        ")",
    ) +
  "\n" +
  bundle.outputFiles.find((f) => f.path.endsWith(".css")).text;

function bundleNotices(bundle) {
  const licenses = new Map();
  if (Object.hasOwn(bundle.metafile.inputs, "src/workspace/assets/awesome-icons.excalidrawlib"))
    licenses.set("Awesome Icons by ferminrp", fs.readFileSync("src/workspace/assets/awesome-icons.LICENSE", "utf8"));
  for (const name of Object.keys(bundle.metafile.inputs)) {
    let dir = path.dirname(path.resolve(name));
    while (
      dir.includes("node_modules") &&
      !fs.existsSync(path.join(dir, "package.json"))
    )
      dir = path.dirname(dir);
    if (!dir.includes("node_modules") || licenses.has(dir)) continue;
    const files = fs
      .readdirSync(dir)
      .filter(
        (f) =>
          /^(license|licence|copying|third[_-]party)([.-].*)?$/i.test(f) &&
          fs.statSync(path.join(dir, f)).isFile(),
      );
    if (files.length)
      licenses.set(
        dir,
        files.map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n"),
      );
  }
  return Array.from(
    licenses,
    ([dir, license]) => path.basename(dir) + "\n" + license,
  ).join("\n\n");
}

const notices = bundleNotices(bundle);
const html = fs
  .readFileSync("src/shell.html", "utf8")
  .replace("/* APP_CSS */", () => css)
  .replace("/* APP_JS */", () => js.replace(/<\/script/gi, "<\\/script"))
  .replace(
    /<\/body>\s*<\/html>\s*$/,
    () =>
      '<script type="text/plain" id="third-party-notices">' +
      notices.replace(/<\/script/gi, "<\\/script") +
      "</script></body></html>",
  );
fs.writeFileSync("PaperSail.html", html);

// Keep the downloadable single file, but let online navigation reuse compressed assets.
const out = ".web";
fs.mkdirSync(out, { recursive: true });
const built = new Set();
function asset(ext, value, name = createHash("sha256").update(value).digest("hex").slice(0, 16) + "." + ext) {
  built.add(name);
  fs.writeFileSync(path.join(out, name), value);
  fs.writeFileSync(path.join(out, name + ".gz"), gzipSync(value));
  return "assets/" + name;
}
function onlinePage(template, js, css, credits, modules = false) {
  const script = js + "\n/*\n" + credits.replaceAll("*/", "* /") + "\n*/";
  return fs.readFileSync(template, "utf8")
    .replace(/<style>\s*\/\* APP_CSS \*\/\s*<\/style>/, '<link rel="stylesheet" href="' + asset("css", css) + '">')
    .replace(/<script>\s*\/\* APP_JS \*\/\s*<\/script>/,
      '<script' + (modules ? ' type="module"' : "") + ' src="' + asset("js", script) + '"></script>');
}
// Keep heavy optional features (Excel, diagrams, locale packs) out of the
// first response. The standalone HTML above still embeds all of them.
const online = await esbuild.build({
  ...options, outdir: out, format: "esm", splitting: true, chunkNames: "chunk-[hash]",
});
for (const file of online.outputFiles) {
  const name = path.basename(file.path);
  if (name.startsWith("chunk-") && name.endsWith(".js")) asset("js", file.contents, name);
}
const entry = online.outputFiles.find(f => path.basename(f.path) === "main.js");
// Start the static module graph with the entry request, leaving dynamic
// imports (notably canvas and spreadsheet I/O) until they are requested.
const preload = new Set();
function collectImports(name) {
  for (const item of online.metafile.outputs[name].imports) {
    if (item.kind !== "import-statement" || item.external || preload.has(item.path)) continue;
    preload.add(item.path);
    collectImports(item.path);
  }
}
collectImports(path.relative(process.cwd(), entry.path).split(path.sep).join("/"));
const links = [...preload].map(name => '<link rel="modulepreload" href="assets/' + path.basename(name) + '">').join("");
const onlineShell = onlinePage("src/shell.html", entry.text, css, notices, true).replace("<body>", links + "<body>");
fs.writeFileSync(path.join(out, "index.html"), onlineShell);
const review = await esbuild.build({
  entryPoints: ["src/review/public-review.js"], outfile: "review.js",
  bundle: true, write: false, minify: true, metafile: true, target: "es2022", loader: { ".html": "text" },
});
const reviewShell = onlinePage("src/review/public.html",
  review.outputFiles.find(f => f.path.endsWith(".js")).text,
  review.outputFiles.find(f => f.path.endsWith(".css")).text,
  bundleNotices(review));
fs.writeFileSync(path.join(out, "review.html"), reviewShell);

// This directory contains only versioned web build artifacts.
for (const name of fs.readdirSync(out)) {
  if (/^(?:[a-f0-9]{16}\.(?:js|css)|chunk-[A-Z0-9]{8}\.js)(?:\.gz)?$/.test(name) && !built.has(name.replace(/\.gz$/, "")))
    fs.unlinkSync(path.join(out, name));
}
