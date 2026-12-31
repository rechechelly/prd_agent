import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { directory, fault, db, setting, set } from "./storage.mjs";
import { parse } from "yaml";

const project = fileURLToPath(new URL("../", import.meta.url));
const bundledWritingSkill = path.join(project, "skills", "prd-writing");
export const managedSkillDirectory = path.join(fs.realpathSync(directory), "skills");
const validName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const escape = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
function metadata(text, folder) {
  const header = frontmatter.exec(text);
  if (!header) throw Error("缺少 YAML frontmatter");
  const meta = parse(header[1]);
  const { name, description } = meta || {};
  if (
    typeof name !== "string" ||
    !validName.test(name) ||
    name.length > 64 ||
    name !== folder
  )
    throw Error("name 必须是与目录名相同的 kebab-case 名称（最多 64 字符）");
  if (
    typeof description !== "string" ||
    !description.trim() ||
    description.length > 1024
  )
    throw Error("description 缺失或超过 1024 字符");
  return meta;
}

const skillReader = fileURLToPath(new URL("./runtime/skill-files.py", import.meta.url));
function workspaceSkills(operation, ...args) {
  try {
    return JSON.parse(execFileSync("python3", ["-I", skillReader, managedSkillDirectory, operation, ...args],
      { maxBuffer: 54_000_000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  } catch (error) {
    throw Error(error.stderr?.trim() || "工作区技能暂时无法读取");
  }
}

export function discoverSkills() {
  const skills = new Map(),
    warnings = [];
  function register(dir, entry) {
    if (
      path.dirname(dir) !== managedSkillDirectory &&
      setting("skill-hidden:" + path.basename(dir))
    )
      return;
    const filename = path.join(dir, "SKILL.md");
    if (!entry && !fs.existsSync(filename)) return;
    try {
      if (entry?.error) throw Error(entry.error);
      if (!entry && !fs.lstatSync(filename).isFile()) throw Error("入口需要为普通文件");
      const text = entry?.text ?? fs.readFileSync(filename, "utf8").replace(/^\uFEFF/, "");
      const meta = metadata(text, path.basename(dir));
      const { name, description } = meta;
      if (skills.has(name)) {
        warnings.push(name + " 重名，已使用优先目录中的版本");
        return;
      }
      skills.set(name, {
        name,
        description: description.trim(),
        dir,
        file: (entry ? ".agents/skills/" : "skills/") + name + "/SKILL.md",
        manual: meta["disable-model-invocation"] === true,
      });
    } catch (error) {
      warnings.push(path.basename(dir) + "：" + error.message);
    }
  }
  const roots = [
    managedSkillDirectory,
    path.join(project, ".agents/skills"),
    path.join(project, "skills"),
    ...(process.env.XUYE_SKILL_DIRS || "")
      .split(path.delimiter)
      .filter(Boolean),
  ];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    if (root === managedSkillDirectory && !fs.lstatSync(root).isDirectory()) {
      warnings.push("工作区技能需要存放在独立目录中");
      continue;
    }
    if (!fs.statSync(root).isDirectory()) {
      warnings.push("技能搜索路径不是目录：" + root);
      continue;
    }
    if (root === managedSkillDirectory) {
      if (fs.readdirSync(root).length)
        for (const entry of workspaceSkills("index")) register(path.join(root, entry.name), entry);
      continue;
    }
    for (const entry of fs
      .readdirSync(root, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) register(path.join(root, entry.name));
    }
  }

  return { skills, warnings };
}

export function skillRuntime(catalog, prior = []) {
  const previous = new Set(prior.filter((name) => catalog.skills.has(name)));
  const active = new Set();
  function entry(name, explicit) {
    const skill = catalog.skills.get(name);
    if (!skill || (skill.manual && !explicit))
      throw Error("技能不可自动加载或未安装：" + name);
    const text = path.dirname(skill.dir) === managedSkillDirectory
      ? workspaceSkills("entry", name)
      : fs.readFileSync(path.join(skill.dir, "SKILL.md"), "utf8").replace(/^\uFEFF/, "");
    const body = text.replace(frontmatter, "").trim();
    if (!body) throw Error("技能正文为空：" + name);
    const previousTools = {
      read_file: "read_online_doc, read_online_table, read_online_canvas or read_online_html",
      read_online_file: "use the matching read tool or grep tool with patterns for search",
      list_file: "list_online_files",
      write_file: "write_online_doc, write_online_table, write_online_canvas or write_online_html",
      edit_file: "edit_online_doc, edit_online_table, edit_online_canvas or edit_online_html",
      write_online_file: "write_online_folder for folders or the matching write tool", edit_online_file: "the matching edit tool",
      draw_canvas: "edit_online_canvas", draw_online_canvas: "edit_online_canvas",
    };
    const renames = Object.entries(previousTools)
      .filter(([old]) => new RegExp("\\b" + old + "\\b").test(body))
      .map(([old, current]) => old + " → " + current);
    const toolNote = renames.length
      ? "Use these tool mappings. " + renames.join(", ") +
        ". Read and edit by id. List by parent_id. Create with parent_id (null at root) and title. " +
        "Use the suffix doc for documents including their tables, table for workbooks, canvas for diagrams and html for HTML. Omit type for these tools. Use write_online_folder for folders. Move or rename via the matching edit tool with id and title or parent_id.\n"
      : "";
    // This short rule is required for every new PRD. Serve it with the bundled
    // entry so one model round can load both. Imported skills own their references.
    const writingRules = skill.dir === bundledWritingSkill
      ? "\n\nBundled generation-prompt.txt follows:\n" + fs.readFileSync(path.join(skill.dir, "generation-prompt.txt"), "utf8").trim()
      : "";
    const header = `<skill name="${name}" location="${skill.file}">\nResolve references relative to ${path.posix.dirname(skill.file)}/. Personal skills live in .agents/skills/.\n\n`;
    return header + toolNote + body + writingRules + "\n</skill>";
  }
  function load(names, { explicit = false } = {}) {
    const requested = Array.isArray(names) ? names : [names];
    if (!requested.length || requested.length > 8) throw Error("每次可加载 1 至 8 个技能。");
    const unique = [...new Set(requested)];
    const entries = unique.map(name => entry(name, explicit));
    const budget = 32_000 - 2 * (entries.length - 1);
    if (entries.reduce((size, text) => size + text.length, 0) > budget) {
      const limit = Math.floor(budget / entries.length);
      const end = "\nTruncated. Use read in chunks for SKILL.md at this location and its references.\n</skill>";
      entries.forEach((text, i) => {
        if (text.length > limit) entries[i] = text.slice(0, limit - end.length) + end;
      });
    }
    for (const name of unique) active.add(name);
    return entries.join("\n\n");
  }
  function mountForShell(files, mounted) {
    for (const slug of new Set([...previous, ...active])) {
      if (mounted.has(slug)) continue;
      const skill = catalog.skills.get(slug);
      for (const { path: relative, data } of packageFiles(skill))
        files["skills/" + slug + "/" + relative] = data;
      mounted.add(slug);
    }
  }
  const advertised = [...catalog.skills.values()].filter((s) => !s.manual);
  function instructionsFor(supplied = []) {
    const included = Array.isArray(supplied) ? supplied : [supplied];
    const available = advertised.filter(s => !included.includes(s.name))
      .map(
        (s) =>
          "<skill><name>" +
          s.name +
          "</name><description>" +
          escape(s.description) +
          "</description><location>" +
          s.file +
          "</location></skill>",
      )
      .join("\n");
    return (included.length ? "Already loaded " + included.join(", ") + ". Apply the supplied instructions directly. Do not reload these skills. " : "") +
      "Only load additional skills from the list below when needed, via skill_load({name}) or skill_load({names:[...]}). Use read for package resources as needed.\n<available_skills>\n" +
      available + "\n</available_skills>";
  }
  return { load, mountForShell, instructionsFor, active };
}

export function installSkill({ name, files }) {
  if (
    typeof name !== "string" ||
    !validName.test(name) ||
    name.length > 64 ||
    !Array.isArray(files) ||
    !files.length
  )
    fault("请选择包含 SKILL.md 的技能文件夹");
  if (discoverSkills().skills.has(name)) fault("同名技能已安装：" + name, 409);
  const root = managedSkillDirectory;
  fs.mkdirSync(root, { recursive: true });
  if (!fs.lstatSync(root).isDirectory()) fault("工作区技能需要存放在独立目录中");
  const stage = fs.mkdtempSync(path.join(directory, "skill-install-"));
  try {
    for (const file of files) {
      if (
        typeof file.path !== "string" ||
        file.path.includes("\\") ||
        file.path.includes("\0") ||
        file.path.split("/").some((s) => !s || s.startsWith(".")) ||
        typeof file.data !== "string"
      )
        fault("技能文件路径或内容无效");
      const dest = path.join(stage, file.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, Buffer.from(file.data, "base64"), { flag: "wx" });
    }
    try {
      metadata(
        fs
          .readFileSync(path.join(stage, "SKILL.md"), "utf8")
          .replace(/^\uFEFF/, ""),
        name,
      );
    } catch (e) {
      fault(
        "技能格式无效：" +
          (e.code === "ENOENT" ? "文件夹顶层缺少 SKILL.md" : e.message),
      );
    }
    fs.renameSync(stage, path.join(root, name));
    return { name };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

// Upgrade existing personal writing rules once, before the first workspace save.
export function migrateWritingRule() {
  if (setting("migrated-skill-rules")) return;
  const name = "prd-writing";
  const rule = db
    .prepare(
      "SELECT json_extract(body, '$.rule') AS rule FROM state WHERE id=1",
    )
    .get()?.rule;
  const skill = discoverSkills().skills.get(name);
  if (
    rule?.trim() &&
    skill?.dir === bundledWritingSkill &&
    rule.trim() !==
      fs
        .readFileSync(path.join(skill.dir, "generation-prompt.txt"), "utf8")
        .trim()
  ) {
    const stage = fs.mkdtempSync(path.join(directory, "skill-upgrade-"));
    try {
      fs.cpSync(skill.dir, stage, { recursive: true });
      fs.writeFileSync(path.join(stage, "generation-prompt.txt"), rule);
      fs.mkdirSync(managedSkillDirectory, { recursive: true });
      fs.renameSync(stage, path.join(managedSkillDirectory, name));
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  set("migrated-skill-rules", "1");
}

export function removeSkill({ name }) {
  const skill = discoverSkills().skills.get(name);
  if (!skill) fault("技能未安装", 404);
  // Hide lower-priority copies, including when a replacement is later removed.
  set("skill-hidden:" + name, "1");
  if (skill.dir === path.join(managedSkillDirectory, name)) {
    const trash = fs.mkdtempSync(path.join(directory, "skill-remove-"));
    try {
      fs.renameSync(skill.dir, path.join(trash, name));
    } finally {
      fs.rmSync(trash, { recursive: true, force: true });
    }
  }
  return { name };
}

function packageFiles(skill) {
  if (path.dirname(skill.dir) === managedSkillDirectory)
    return workspaceSkills("package", skill.name).map(f => ({ path: f.path, data: Buffer.from(f.data, "base64") }));
  const files = [];
  function visit(dir, prefix) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.name.startsWith(".") || item.name === "node_modules") continue;
      const entry = path.join(dir, item.name);
      const rel = prefix + item.name;
      if (item.isDirectory()) visit(entry, rel + "/");
      else if (item.isFile())
        files.push({ path: rel, data: fs.readFileSync(entry) });
    }
  }
  visit(skill.dir, "");
  return files;
}

export function skillPackage(name) {
  const skill = discoverSkills().skills.get(name);
  if (!skill) fault("技能未安装", 404);
  return packageFiles(skill);
}
