import assert from "node:assert/strict";
import test from "node:test";
import { isProseEcho } from "../server/models/prose-overlap.mjs";
import { completionReply } from "../server/models/completion-output.mjs";

const nextHeading = "2. 添加主机的表单";
const rule = "只允许选择已上传、未过期且尚未上架的机器，不能重复上架相同的主机 ID";
const body = [
  "弹框说明",
  "主机 ID: 从下拉列表中选择主机，需要过滤掉已上架和过期的主机",
  "自动带出信息",
  "算力厂商: 回显内容,不可修改",
  "算力型号: 回显内容,不可修改",
  "GPIU 单卡显存: 回显内容,不可修改",
  "到期时间：回显内容, 支持修改",
].join("\n");
const input = {
  before: "1. 背景与目标\n" + rule,
  after: "\n" + nextHeading + "\n[Image]\n[Image]\n" + body,
  structure: {nextHeading, atSectionEnd:true},
};

test("文档补全拦截从下一章摘抄的正文，允许补充新规则", () => {
  assert.ok(isProseEcho(input.after, input));
  assert.ok(isProseEcho("\n## " + nextHeading, input));
  const excerpt = body.replace("GPIU", "GPU").replaceAll(":", "：").replaceAll(",", "，")
    .split("\n").slice(0,-1).map(line => "- " + line + "。").join("\n");
  assert.ok(isProseEcho("## " + nextHeading + "\n\n" + excerpt, input));
  assert.ok(isProseEcho(excerpt, {after:input.after}));
  assert.ok(isProseEcho("3. **" + rule + "**。", input));
  assert.ok(!isProseEcho("提交时再次校验主机状态，避免多人操作导致重复上架。", input));
  assert.ok(!isProseEcho("参考「" + nextHeading + "」中的字段说明。", input));
});

test("文档补全阻止占位符泄漏，保留 Markdown 图片和链接", () => {
  for (const text of ["[Image]", "[Image] [Image]", "参考下图\n[Video]", "[Block]", "[Table]"]) {
    assert.ok(isProseEcho(text, input));
  }
  for (const text of ["![Image](file.png)", "[Video](demo.mp4)", "[Image][preview]", "[Image]: file.png"]) {
    assert.ok(!isProseEcho(text, input));
  }
});

test("短语、并列字段及转换为表格的相同数据不判为抄录", () => {
  assert.ok(!isProseEcho("：回显内容，不可修改。", input));
  assert.ok(!isProseEcho("主机配置\nCPU 核心数：回显内容，不可修改\n内存容量：回显内容，不可修改\n数据盘：回显内容，不可修改", input));
  const before = "付费用户的并发任务数上限为 64 个，超出时暂停调度。\n新任务进入队列，等待调度完成后按照提交顺序依次执行。";
  assert.ok(!isProseEcho(before.replace("付费用户", "免费用户").replace("64", "12"), {before}));
  const table = "| 名称 | 说明 |\n| --- | --- |\n" + "| 机器 | 回显内容，不可修改 |\n".repeat(50);
  assert.ok(!isProseEcho(table, {before:table}));
  assert.ok(!isProseEcho("。", {}));
});

test("只移除正文中明确复述的部分，同一批次的其他字段保留", () => {
  const before = "用户邮箱：仅限已验证的企业邮箱。\n新邮箱：";
  const targets = [{key:"L1",text:""},{key:"L2",text:"其他邮箱：",append:true}];
  const insert = (target, new_text) => ({target,old_text:"",new_text});
  const suffix = "仅限已验证的企业邮箱。";
  assert.deepEqual(completionReply([insert("L1", before + suffix)], {before}, targets).changes,
    [insert("L1",suffix)]);
  assert.deepEqual(completionReply([insert("L1","[Image]"), insert("L2",suffix)], {before:suffix}, targets).changes,
    [insert("L2",suffix)]);
  assert.deepEqual(completionReply([insert("L1","GPU数量：只读")],{before:"GPU数量"},targets).changes,
    [insert("L1","：只读")]);
  assert.deepEqual(completionReply([insert("L1","[Image]")],{codeLanguage:"html"},targets).changes,
    [insert("L1","[Image]")]);
});

test("替换时拦截夹带的后文，不吞掉正常纠错、删除和数字更新", () => {
  const old_text = "该主机需要管理员审核";
  const targets = [{key:"L1",text:old_text}];
  const replace = new_text => ({target:"L1",old_text,new_text});
  for (const tail of [input.after, input.after.replaceAll("[Image]", "")]) {
    assert.deepEqual(completionReply([replace(old_text+tail)],input,targets).changes,[]);
  }
  for (const edit of [replace("该主机需要两名管理员审核"),replace(""),replace(old_text+" 2 次")])
    assert.deepEqual(completionReply([edit],input,targets).changes,[edit]);
});
