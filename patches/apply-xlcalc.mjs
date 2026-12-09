import { readFile, writeFile } from "node:fs/promises";
import { applyPatch, parsePatch, reversePatch } from "diff";

const pkg = new URL("../node_modules/xlcalc/", import.meta.url);
const { version } = JSON.parse(await readFile(new URL("package.json", pkg), "utf8"));
const patch = new URL(`xlcalc-${version}-filtered-rows.patch`, import.meta.url);
for (const change of parsePatch(await readFile(patch, "utf8"))) {
  const file = new URL(change.newFileName, pkg);
  const source = await readFile(file, "utf8");
  const next = applyPatch(source, change);
  if (next !== false) await writeFile(file, next);
  else if (applyPatch(source, reversePatch(change)) === false)
    throw new Error(`Could not apply the xlcalc row visibility patch to ${change.newFileName}`);
}
