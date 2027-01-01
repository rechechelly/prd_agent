import { resourceURL } from "./resource-link";
import { initLanguage, locale, ui, progressLabel, taskDuration } from "./i18n.js";
import { migrateDirectory } from "../shared/migrate-directory.mjs";
import { applyDelivery } from "./workspace/deliveries";
import { shareFile, publicBoard } from "./review/file-sharing";
import { initModels, setModels, selectedModel } from "./workspace/providers";
import { requestFim } from "./workspace/fim";
import { editorCompletion } from "./editor/inline-completion";
import { queueState, syncQueue, renderQueue } from "./chat/chat-queue";
import { renderAgentDrafts } from "./chat/agent-drafts";
import { renderLiveTools } from "./chat/live-tools";
import { readTurns, findTurn, tracePanel } from "./chat/chat-trace";
import { boardType, onlineFileTypes, sameFileSlot } from "../shared/workspace-files.mjs";
import { markdownInsertion } from "./editor/completion-range";
import { editorSearch } from "./editor/text-search";
import { searchShortcut } from "./editor/find-replace";
import { installSourceEditor } from "./workspace/source-editor";
import { capturePreview, sampleCapture } from "./review/capture-preview";
import { installWebCapture } from "./workspace/web-capture";
import { emptyHtml, sourceEdits } from "./workspace/html-source";
import { installSheetImport, spreadsheetPage } from "./workspace/spreadsheet/page";
import { createDocumentEditor } from "./editor/document-editor";
import { sceneVersion } from "../shared/canvas-model.mjs";
import { isPendingReview, questionLabel, relatedFiles, targetsFile, reviewStarted, supersedeReviews } from "../shared/chat-sessions.mjs";
import { editableTab, historyPopover, installContextWindow } from "./chat/session-controls";
import { configureNavigation, addressKey, visitFile, loadFile } from "./workspace/navigation";
import { chats, sessions, newSession, latestSession, chooseSession, selectedSession, sessionName, currentReview, pendingFiles } from "./chat/chat-sessions";
import { installComposer } from "./chat/composer";
import { QUESTION_PAGE_SIZE, renderChatMarkdown, renderQuestion } from "./chat/markdown";
import { installReferenceInput } from "./chat/reference-input";
import { isTextAttachment, pastedReference, textAttachment } from "./chat/text-attachment";
import { contentDigest, documentRange, rangeReference } from "./editor/selection-reference";
import { installWorkspaceSettings } from "./workspace/settings";
import { exampleWorkspace } from "./workspace/example";
import { splitBoardPatch } from "./workspace/board-review-parts";
import { renderReviewFiles, reviewCard } from "./workspace/review-card";
import { planEdits, wireEdits } from "./editor/edit-comparison";
import { fileKey, maxAttachmentBytes, resolveFile } from "../shared/assistant-context.mjs";
import {
  directoryIndex,
  prependDirectoryFiles,
  renderDirectory,
} from "./workspace/directory";
import { DOMSerializer, DOMParser as SchemaParser } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { StepMap } from "@tiptap/pm/transform";
import { renderFileToolbar, showCompletionControls } from "./workspace/file-toolbar";
import { openGenerationLog } from "./workspace/generation-log";
import { $, esc, icon, decorate, dialog, toast } from "./shared";
import DOMPurify from "dompurify";
import { installLayout } from "./workspace/layout";
import { directoryView } from "./workspace/directory-view";
import { installDirectorySearch } from "./workspace/directory-search";
import { installImageViewer } from "./workspace/image-viewer";
import {
  api,
  boot,
  changed,
  flush,
  forkChat,
  hasNewWorkspace,
  online,
  refreshSavedWorkspace,
  streamChat,
} from "./service";
import "./style.css";
import "./editor/block-tools.css";
import "./editor/inline-review.css";
import "./editor/document-outline.css";
import "./workspace/html-source.css";
import "./workspace/settings.css";
import "./chat/conversation.css";

initLanguage(async () => {
  if (editor?.storage.transcription.hasDraft()) return toast(ui("请先完成或丢弃转录草稿"));
  if (sending.size) return toast(ui("正在处理任务，请稍后切换语言"));
  if (!online) return confirm(ui("离线演示切换语言会重置当前内容，继续吗？"));
  try {
    await flush();
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  }
});
const folders = [], docs = [];
const updateFileSearch = installDirectorySearch(openDoc);
const compactLayout = matchMedia("(max-width: 820px)");
let viewImage;
const date = new Intl.DateTimeFormat(locale, {
  year: "numeric",
  month: "long",
  day: "numeric",
}).format(new Date());
let treeView;
let doc,
  loadedDoc,
  page = "work",
  editor,
  openAgent = !compactLayout.matches;
let quoted = [],
  previewOriginal = false;
const sending = new Map();
const edits = new WeakMap();
const pendingUploads = new WeakMap();
let composerSession, composer, renderContextWindow;
let closeDirectoryDrawer;
let workbookPage;
function switchComposer(target) {
  if (composerSession === target) return;
  if (composerSession) composer.remember(composerSession, composer.getDraft(), quoted);
  composerSession = target;
  const state = composer.remembered(target);
  quoted = state?.refs || [];
  composer.setDraft(state?.draft);
  renderQuotes();
}
function snapshot() {
  return { docs, folders, chats, completionEnabled };
}
async function quoteSelection(selection, rawSelection) {
  if (!online) return toast(ui("请在登录版工作台使用划词提问"));
  const file = doc, session = composerSession, source = file.html;
  try {
    const range = rawSelection || (file.type === "交互 HTML"
      ? sourceEditor.selection() : documentRange(editor, source, selection));
    if (!range) return;
    const ref = await rangeReference(file, range, source);
    if (session !== composerSession || file !== doc || source !== file.html) return;
    const index = quoted.findIndex(item => item.kind === "range");
    if (index < 0) quoted.push(ref);
    else quoted[index] = ref;
    openAgent = true;
    header();
    renderQuotes();
    composer.focus();
  } catch (error) { toast(error.message); }
}
function referenceLabel(ref) {
  if (ref.kind === "sheet_range")
    return ref.title + " · " + (ref.sheetName || ref.sheet) + " · " + ref.ranges.join("、");
  if (ref.kind === "range") {
    const excerpt = ref.text.replace(/\s+/g, " ").trim();
    return ui("选区 · ") + excerpt.slice(0, 16) + (excerpt.length > 16 ? "…" : "");
  }
  if (ref.kind === "upload" || ref.kind === "image") return ref.title;
  return ref.kind === "file"
    ? resolveFile(docs, ref)?.title || ref.title
    : ref.title + " · " + ref.text.slice(0, 32);
}
function attachFile(data) {
  const source = resolveFile(docs, data);
  if (!source) return toast(ui("引用的文件已不存在"));
  if (quoted.some((r) => r.kind === "file" && fileKey(r) === fileKey(data)))
    return toast(ui("已引用这份文件"));
  quoted.push({
    kind: "file",
    id: data.id,
    version: data.version,
    file: data.file,
    title: source.title,
  });
  renderQuotes();
  queueMicrotask(() => composer.focus());
}
function attachPaste(paste, at) {
  const ref = pastedReference(paste, at, quoted);
  quoted.push(ref);
  uploadPaste(ref);
}
function uploadPaste(ref) {
  uploadFiles([new File([ref.text], ref.title, { type: "text/plain;charset=utf-8" })], ref);
}
function discardUpload(session, ref) {
  if (ref.kind === "upload" && Number.isInteger(ref.characters))
    api("attachments/discard", { chatId: session.id, id: ref.id }).catch(e => toast(e.message));
}
async function uploadFiles(files, paste) {
  const session = composerSession;
  if (!online || !session) return toast(ui("请在登录版写作助手中上传附件"));
  if (!files.length) return;
  const refs = quoted;
  pendingUploads.set(session, (pendingUploads.get(session) || 0) + 1);
  renderQuotes();
  try {
    for (const file of files) {
      try {
        if (file.size > maxAttachmentBytes) throw Error(ui("每个附件最多 50 MB"));
        const res = await fetch(
          "./api/attachments?name=" + encodeURIComponent(file.name) +
            "&chatId=" + encodeURIComponent(session.id) + (paste ? "&pasted=1" : ""),
          { method: "POST", body: file },
        );
        const item = await res.json();
        if (!res.ok) throw Error(ui(item.error || "上传失败"));
        if (!chats.includes(session) || (paste && !refs.includes(paste))) {
          discardUpload(session, item);
          continue;
        }
        if (paste) {
          if (item.kind !== "upload" || !item.id) throw Error(ui("上传失败"));
          Object.assign(paste, item);
          delete paste.text;
        } else if (!refs.some((r) => r.kind === item.kind && r.id === item.id))
          refs.push(item);
      } catch (error) {
        toast(file.name + " · " + error.message);
      }
    }
  } finally {
    pendingUploads.set(session, pendingUploads.get(session) - 1);
    if (composerSession === session) renderQuotes();
    else if (chats.includes(session)) {
      const saved = composer.remembered(session);
      if (saved?.refs === refs) composer.remember(session, saved.draft, refs);
    }
  }
}
function imageThumbnail(ref) {
  const image = document.createElement("img");
  image.className = "chatImageThumb";
  image.src = typeof ref.image_url === "string" && ref.image_url.startsWith(resourceURL("")) ?
    ref.image_url : "./api/attachments/" + encodeURIComponent(ref.id);
  image.alt = ref.title || ui("粘贴的图片");
  image.loading = "lazy";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "imageThumbButton";
  button.ariaLabel = ui("查看大图：") + image.alt;
  button.append(image);
  button.onclick = () => viewImage(image);
  return button;
}
function renderQuotes() {
  const area = $("references");
  area.replaceChildren();
  if (pendingUploads.get(composerSession)) {
    const note = document.createElement("small");
    note.setAttribute("role", "status");
    note.textContent = ui("正在解析附件…");
    area.append(note);
  }
  $("askForm").querySelector(".send").disabled =
    !!pendingUploads.get(composerSession);
  quoted.forEach(ref => {
    const remove = () => {
      const index = quoted.indexOf(ref);
      if (index < 0) return;
      quoted.splice(index, 1);
      discardUpload(composerSession, ref);
      renderQuotes();
    };
    if (isTextAttachment(ref)) {
      if (ref.kind === "paste" && pendingUploads.get(composerSession)) return;
      area.append(textAttachment(ref, {
        remove,
        retry: ref.kind === "paste" ? () => uploadPaste(ref) : undefined,
        restore: ref.paste && (text => {
          if (!quoted.includes(ref)) return;
          composer.restorePaste(ref.paste, text);
          remove();
        }),
      }));
      return;
    }
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ref";
    b.title = (ref.kind === "range" ? referenceLabel(ref) : ref.text || referenceLabel(ref)) + ui(" · 点击移除");
    if (ref.kind === "image") {
      const group = document.createElement("span");
      group.className = "ref imageRef";
      b.textContent = "×";
      b.setAttribute("aria-label", ui("移除图片 ") + ref.title);
      group.append(imageThumbnail(ref), b);
      area.append(group);
    } else {
      b.textContent = referenceLabel(ref) + " ×";
      area.append(b);
    }
    b.onclick = remove;
  });
}
const editPlans = new WeakMap();
let visibleProposal, sourceEditor;
let docSearch, htmlSearch, canvasSearch, board;
let rawMode = false;
function canCapture(file) {
  return online && page === "result" && !rawMode && file === doc && file?.type === "交互 HTML" &&
    !file.pendingCreate && !file.pendingDelete &&
    docs.includes(file) && !file.deferred && !file.externalReviews?.some(r => !r.resolved) &&
    !chats.some(session => session.messages?.some(m =>
      typeof m.proposed === "string" && !m.resolved && targetsFile(m, session, file)));
}
const webCapture = installWebCapture(canCapture, reviewDraft);
function setHtmlMode(raw) {
  hideSuggestion();
  rawMode = raw;
  if (!raw) htmlSearch?.close();
  if (raw) previewOriginal = false;
  reviewDraft();
}
function updateHtmlView(sourceDiff, renderSource = doc.html) {
  $("renderMode").setAttribute("aria-pressed", String(!rawMode));
  $("sourceMode").setAttribute("aria-pressed", String(rawMode));
  const frame = $("resultFrame");
  const previewHTML = capturePreview(renderSource + '<script>addEventListener("keydown",e=>{if(e.isTrusted&&!e.isComposing&&(e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&/^[fg]$/i.test(e.key)){e.preventDefault();parent.postMessage({fileSearch:e.key.toLowerCase()},"*")}},true)</script>', true);
  if (
    !rawMode &&
    (frame.hidden || frame.getAttribute("srcdoc") !== previewHTML)
  ) {
    const fresh = frame.cloneNode(false);
    fresh.previewSource = renderSource;
    fresh.hidden = false;
    fresh.srcdoc = previewHTML;
    frame.replaceWith(fresh);
  } else frame.hidden = rawMode;
  $("htmlSourceEditor").hidden = !rawMode || sourceDiff;
  $("htmlDiff").hidden = !rawMode || !sourceDiff;

  if (rawMode && !sourceDiff && sourceEditor.set(doc.html)) htmlSearch?.refresh();
  showCompletionControls(rawMode && !sourceDiff && !doc.pendingCreate, online);
}
function proposalPlan(pending, live, isHtml) {
  const make = (base, proposed, local) => local === undefined
    ? planEdits(base, proposed) : planEdits(documentBody(base), documentBody(proposed), documentBody(local));
  let saved = editPlans.get(pending);
  if (!saved) {
    saved = {};
    editPlans.set(pending, saved);
  }
  const original = () => saved.plan ??= isHtml ? sourceEdits(pending.base, pending.proposed)
    : make(pending.base, pending.proposed, pending.reviewLocal);
  const expected = pending.reviewCurrent ?? pending.base;
  if (isHtml || expected === live) return { plan: original() };
  const choices = pending.reviewChoices;
  if (!saved.rebased || saved.rebased.live !== live || saved.rebased.expected !== expected || saved.rebased.choices !== choices) {
    const proposed = choices ? original().content(i => choices[i] || "keep") : pending.proposed;
    saved.rebased = { live, expected, proposed, choices, plan: make(expected, proposed, live) };
  }
  return saved.rebased;
}
function reviewDraft(focusIndex) {
  const target = doc;

  const pending = currentReview(target);
  const isHtml = page === "result" && target?.type === "交互 HTML";
  webCapture.sync(canCapture(target) ? target : null);
  const preview = $(isHtml ? "htmlDiff" : "draftPreview");
  if (!pending) reviewDirectoryChange(target);
  const stale =
    pending && isHtml &&
    (pending.reviewCurrent ?? pending.base) !== target.html;
  if (visibleProposal !== pending) previewOriginal = false;
  const inline = !!pending && !stale && !previewOriginal;
  if (inline) { hideSuggestion(); (isHtml ? htmlSearch : docSearch)?.close(); }
  if (!isHtml) {
    preview.hidden = !inline;
    $("editor").hidden = inline;
    editor?.storage.transcription.review($("speechReviewDraft"), inline);
  }

  if (!pending) {
    if (isHtml) updateHtmlView(false);
    visibleProposal = null;
    return;
  }
  const live = target.html;
  const prepared = proposalPlan(pending, live, isHtml);
  const { plan } = prepared,
    previousChoices = pending.reviewChoices,
    choices = prepared.live !== undefined ? {} : previousChoices || {};
  const mergedDocument = prepared.live !== undefined || pending.reviewLocal !== undefined;
  const scopedDocument = !isHtml && !mergedDocument && pending.refsUsed?.some(r => r.kind === "range");
  const remaining = scopedDocument ? 1 : plan.count - Object.keys(choices).length;
  const conflicts = [...(plan.conflicts || [])].filter(i => !choices[i]).length;
  if (isHtml) {
    const renderSource = stale
      ? target.html
      : previousChoices
        ? plan.content((id) => choices[id] || "keep")
        : pending.proposed;
    updateHtmlView(inline, renderSource);
  }
  if (visibleProposal !== pending && focusIndex === undefined) focusIndex = 0;
  visibleProposal = pending;
  function decide(id, keep, confirmed = false) {
    if (scopedDocument) id = null;
    if (
      target !== doc ||
      pending !== currentReview(target) ||
      pending.resolved ||
      pending.reviewChoices !== previousChoices ||
      (id !== null && choices[id])
    )
      return;
    if (
      (keep || id !== null) &&
      (live !== target.html || stale)
    ) {
      toast(ui("正文已更新，请核对最新对比"));
      reviewDraft();
      return;
    }
    if (id === null && keep && conflicts && !confirmed) {
      dialog(ui("采纳冲突处的建议"), ui("<p>有 ") + conflicts + ui(" 处内容被双方修改。继续将采用这些位置的 Agent 建议，其余位置保留已作出的选择。也可取消并逐处查看。</p>"),
        () => decide(null, true, true), ui("全部采纳"));
      return;
    }
    if (target.pendingCreate && !reviewCreation(target, keep)) return;
    const next = { ...choices };
    for (let i = 0; i < plan.count; i++)
      if (!next[i] && (id === null || i === id))
        next[i] = keep ? "keep" : "undo";
    const done = id === null || Object.keys(next).length === plan.count;
    if (keep) {
      const clean = mergedDocument || (plan.count && !scopedDocument)
        ? plan.content((i) => next[i] || "undo")
        : pending.proposed;
      if (isHtml) doc.html = clean;
      else {
        editor.commands.setContent(DOMPurify.sanitize(clean), {
          emitUpdate: false,
        });
        doc.html = scopedDocument ? pending.proposed : editor.getHTML();
      }
      if (!done) pending.reviewCurrent = target.html;
    }
    const earlier = prepared.live !== undefined
      ? [...new Set([...(pending.reviewPrior || []), ...Object.values(previousChoices || {})])]
      : pending.reviewPrior || [];
    if (done) {
      const values = [...earlier, ...Object.values(next)];
      pending.resolved =
        values.includes("keep") && values.includes("undo")
          ? "已部分采用"
          : values.includes("keep") || keep
            ? "已采纳"
            : "已放弃";
      delete pending.base;
      delete pending.proposed;
      delete pending.reviewChoices;
      delete pending.reviewCurrent;
      delete pending.reviewLocal;
      delete pending.reviewPrior;
      editPlans.delete(pending);
      previewOriginal = false;
    } else {
      if (prepared.live !== undefined) {
        pending.reviewLocal = live;
        pending.base = prepared.expected;
        pending.proposed = prepared.proposed;
        pending.reviewCurrent = target.html;
        if (earlier.length) pending.reviewPrior = earlier;
        editPlans.set(pending, { plan });
      }
      pending.reviewChoices = next;
    }
    changed();
    if (done) chat();
    else reviewDraft(id);
    header();
  }
  reviewCard({
    label: stale ? ui("文件已变化，请放弃旧建议") : target.title + " · " + remaining + ui(" 处待审阅") +
      (conflicts ? "（" + conflicts + ui(" 处冲突）") : ""),
    keep: !stale && (() => decide(null, true)), undo: () => decide(null, false),
    compareLabel: inline && (!isHtml || rawMode) ? ui("查看原文") : ui("查看修改"),
    compare: !target.pendingCreate && !stale && (() => {
      previewOriginal = inline && (!isHtml || rawMode);
      if (isHtml) rawMode = true;
      reviewDraft(0);
    }),
  });
  if (!inline || (isHtml && !rawMode)) return;
  const content = plan.preview(choices);
  preview.replaceChildren(...content.body.childNodes);
  if (!target.pendingCreate) wireEdits(preview, decide, focusIndex, plan.conflicts);
}
function directory() {
  return directoryIndex(folders, docs);
}
function reveal(key) {
  for (const entry of directory().ancestors(key)) treeView.reveal(entry.key);
}
function renderFolderContents(index) {
  if (page !== "result" || !folders.includes(doc)) return;
  const area = $("folderItems");
  const children = index.groups.get(doc.id) || [];
  area.replaceChildren(...children.map(child => {
    const button = document.createElement("button");
    button.textContent = child.title;
    button.onclick = () => openDoc(child.item);
    return button;
  }));
  if (!children.length) area.textContent = ui("文件夹为空");
}
function tree() {
  const index = directory();
  renderFolderContents(index);
  updateFileSearch(index, doc);
  renderDirectory({
    index,
    view: treeView,
    selectDoc: openDoc,
    quoteFile(ref) {
      openAgent = true;
      closeDirectoryDrawer();
      header();
      attachFile(ref);
    },
    createChild: create,
    selected(entry) {
      return (
        doc === entry.item && ["work", "boardPage", "sheetPage", "result"].includes(page)
      );
    },
    moved(key) {
      changed();
      tree();
      header();
      [...$("tree").querySelectorAll(".tree-row")]
        .find((row) => row.dataset.treeKey === key)
        ?.querySelector(".node")
        ?.focus({ preventScroll: true });
    },
    renamed(entry) {
      changed();
      if (entry.type === "doc" && entry.item === doc) {
        $("title").value = doc.title;
      }
      renderQuotes();
      if (page === "result" && doc === entry.item) $("resultName").textContent = doc.title;
      renderFolderContents(index);
      if (doc) showReviewFiles(selectedSession(doc));
      header();
    },
    remove: confirmDeletion,
  });
}
function firstDocument() {
  const index = directory();
  function first(key) {
    for (const entry of index.groups.get(key) || []) {
      if (entry.type === "doc") return entry.item;
      const child = first(entry.key);
      if (child) return child;
    }
  }
  return first("") || docs[0];
}
function openFirstFile() {
  const next = firstDocument();
  if (next) return openDoc(next);
  openDoc(folders[0] || null);
}
// Keep accepted files linked even when re-sending a question replaces its turn.
function retainFiles(session, files) {
  const linked = new Set(session.recoveredFiles);
  for (const file of files) linked.add(file.id);
  if (linked.size) session.recoveredFiles = [...linked];
}
// A new file is accepted as one unit. Other edits still allow individual decisions.
function reviewCreation(file, keep) {
  const owner = file.pendingCreate;
  if (!owner) return true;
  const session = selectedSession(file);
  if (file !== doc || session.id !== owner) return false;
  const index = directory();
  if (keep) {
    if (index.entries.get(file.parent)?.item.pendingCreate) {
      toast(ui("请先采纳上级文件"));
      return false;
    }
    if ([...docs, ...folders].some(other => other !== file && !other.pendingCreate && sameFileSlot(file, other))) {
      toast(ui("目标位置有同名文件：") + file.title);
      return false;
    }
    retainFiles(session, [file]);
    delete file.pendingCreate;
    tree();
    header();
    return true;
  }
  const discard = () => {
    if (file.pendingCreate !== owner) return;
    const ids = new Set([file.id]);
    for (const id of ids) {
      for (const {item} of directory().groups.get(id) || []) {
        if (item.pendingCreate !== owner) return toast(ui("请先处理子文件"));
        ids.add(item.id);
      }
    }
    for (const turn of session.messages) {
      if (!ids.has(turn.fileId) || !isPendingReview(turn)) continue;
      turn.resolved = "已放弃";
      for (const key of ["proposed", "base", "canvasPatch", "canvasBase"]) delete turn[key];
    }
    for (const list of [docs, folders]) {
      for (let i = list.length - 1; i >= 0; i--) if (ids.has(list[i].id)) list.splice(i, 1);
    }
    const rest = directory();
    const next = rest.entries.get(session.sourceId)?.item || rest.entries.get(file.parent)?.item ||
      pendingFiles(session, [...docs, ...folders])[0] || firstDocument() || folders[0];
    changed();
    openDoc(next, true, next && relatedFiles(session).includes(next.id) ? session : undefined);
    flush().catch(e => toast(e.message));
  };
  if (index.groups.has(file.id))
    dialog(ui("放弃新建"), ui("<p>也会放弃其下尚未采纳的子文件。</p>"), discard, ui("放弃新建"));
  else discard();
  return false;
}
function reviewDirectoryChange(file) {
  const owner = file?.pendingDelete || file?.pendingCreate;
  if (!owner || owner !== selectedSession(file)?.id) return reviewCard();
  if (file.pendingCreate) {
    reviewCard({
      label: file.title + " · " + ui("待新建"),
      keep: () => { if (reviewCreation(file, true)) { changed(); chat(); } },
      undo: () => reviewCreation(file, false),
    });
    return;
  }
  reviewCard({
    label: file.title + " · " + ui("待删除"),
    keep: () => {
      const index = directory();
      if (index.groups.has(file.id)) return toast(ui("请先处理子文件"));
      if (file === doc && file.pendingDelete === owner) confirmDeletion(index.entries.get(file.id), owner);
    },
    undo: () => {
      if (file !== doc || file.pendingDelete !== owner) return;
      delete file.pendingDelete;
      changed();
      tree();
      chat();
      header();
    },
  });
}
function confirmDeletion(entry, proposalOwner) {
  const { title } = entry;
  const index = directory(),
    removed = new Set([entry.key]);
  // Delete the visible subtree. A generated file moved elsewhere keeps its identity and share URL.
  for (const key of removed) {
    for (const child of index.groups.get(key) || []) removed.add(child.key);
  }
  const removing = Array.from(removed, (key) => index.entries.get(key));
  const detail =
    removing.length > 1
      ? ui("<p>将同时删除 ") +
        (removing.length - 1) +
        ui(" 个子项或关联交付件：") +
        removing
          .slice(1, 7)
          .map((e) => esc(e.title))
          .join("、") +
        (removing.length > 7 ? ui("等") : "") +
        "。</p>"
      : "";
  dialog(
    ui("删除 ") + title,
    ui("<p>确定永久删除「") +
      esc(title) +
      "」？</p>" +
      detail +
      ui("<p>对应的工作区分享链接会失效。</p>"),
    () => {
      if (proposalOwner && (entry.item.pendingDelete !== proposalOwner || directory().groups.has(entry.key)))
        return toast(ui("文件已变化，请重新检查"));
      for (const { item, type } of removing) {
        const list = type === "folder" ? folders : docs;
        const i = list.indexOf(item);
        if (i >= 0) list.splice(i, 1);
      }
      changed();
      if (!docs.includes(doc) && !folders.includes(doc)) openFirstFile();
      else {
        tree();
        showReviewFiles(selectedSession(doc));
      }
      flush()
        .then(() => toast(ui("已删除")))
        .catch((e) => toast(e.message));
    },
    ui("删除"),
  );
}
function header() {
  const isDoc = page === "work";
  composer.setPlaceholder(
    page === "boardPage"
      ? ui("描述要绘制的原型、业务流程或状态变化…")
      : doc?.type === "交互 HTML"
        ? ui("描述要修改的页面样式或交互…")
        : ui("提问或描述想修改的内容…"),
  );
  const editableSheet = page === "sheetPage" && online && !doc?.externalReviews?.some(r => (r.workbook || r.workbookEdit) && !r.resolved);
  const editableSource = page === "result" && doc?.type === "交互 HTML" && rawMode && !$("htmlSourceEditor").hidden;
  const creating = !!doc?.pendingCreate;
  renderFileToolbar(page, doc, { online, completion: !creating && (isDoc || editableSheet || editableSource) });
  $("share").disabled = $("newChat").disabled = $("title").readOnly = creating;
  $("assistantToggle").hidden =
    !isDoc &&
    page !== "sheetPage" &&
    page !== "boardPage" &&
    !(
      page === "result" &&
      (doc?.type === "交互 HTML" || folders.includes(doc))
    );
  const agentVisible = openAgent && !$("assistantToggle").hidden;
  $("agent").hidden = !agentVisible;
  $("assistantToggle").setAttribute("aria-expanded", String(agentVisible));
  $("wordCount").textContent =
    (editor?.getText().replace(/\s/g, "").length || 0) + ui(" 字");
}
function show(p) {
  docSearch?.close();
  htmlSearch?.close();
  canvasSearch?.close();
  hideSuggestion();
  if (page === "boardPage" && p !== page) {
    board.unmountBoard();
    mountedBoard = mountedPatch = null;
  }
  if (page === "sheetPage" && p !== page) workbookPage.close();
  page = p;
  completionStatus();
  switchComposer(selectedSession(doc));
  for (const id of ["work", "boardPage", "sheetPage", "result", "emptyPage"])
    $(id).hidden = p !== id;
  const footer = $("editorFooter");
  (p === "work" || p === "emptyPage" ? $("document") : $(p)).append(footer);
  $("documentCounts").hidden = p !== "work";
  footer.hidden = p === "emptyPage" || (p === "result" && doc?.type !== "交互 HTML");
  closeDirectoryDrawer();
  tree();
  header();
}
let mountedBoard, mountedPatch, mountedOriginal;
function updateBoard() {
  const { mountBoard, boardReviewScene, proposedScene } = board;
  const msg = currentReview(doc);
  const file = doc;
  const stale = msg && sceneVersion(file.scene) !== msg.canvasBase;
  const patch = !stale && msg ? msg.canvasPatch : null;
  if (mountedBoard !== file || mountedPatch !== patch || mountedOriginal !== previewOriginal) {
    mountedBoard = file;
    mountedPatch = patch;
    mountedOriginal = previewOriginal;
    const preview = patch && boardReviewScene(file.scene || [], patch, previewOriginal);
    mountBoard(file, $("boardMount"), changed, preview?.elements, preview?.focus, patch && !file.pendingCreate && {
      ids: new Set([...patch.remove, ...patch.elements.map(e => e.id)]),
      decide: (id, keep) => decide(keep, id),
    });
  }
  if (!msg) return reviewDirectoryChange(file);
  function decide(keep, id) {
    if (file !== doc || msg !== currentReview(file) || msg.resolved || (id && msg.canvasPatch !== patch)) return;
    if ((keep || id) && sceneVersion(file.scene) !== msg.canvasBase) return updateBoard();
    if (file.pendingCreate && !reviewCreation(file, keep)) return;
    const [chosen, remaining] = id ? splitBoardPatch(patch,file.scene,id) : [patch];
    if (keep) {
      file.scene = proposedScene(file.scene, chosen);
      delete file.view;
    }
    if (remaining && (remaining.remove.length || remaining.elements.length)) {
      msg.canvasPatch = remaining;
      msg.canvasBase = sceneVersion(file.scene);
      msg.partialCanvas = keep ? (msg.partialCanvas || 0) | 1 : (msg.partialCanvas || 0) | 2;
      changed();
      chat();
      return;
    }
    const decisions = (msg.partialCanvas || 0) | (keep ? 1 : 2);
    msg.resolved = decisions === 3 ? "已部分采用" : keep ? "已采用画布修改" : "已放弃画布修改";
    delete msg.partialCanvas;
    delete msg.canvasPatch;
    delete msg.canvasBase;
    previewOriginal = false;
    changed();
    chat();
  }
  reviewCard({
    label: stale ? ui("画布已更新，请放弃旧建议") : file.title + ui(" · 待审阅"),
    compareLabel: previewOriginal ? ui("查看修改后") : ui("查看修改前"),
    compare: !file.pendingCreate && !stale && (() => { previewOriginal = !previewOriginal; updateBoard(); }),
    keep: !stale && (() => decide(true)), undo: () => decide(false),
  });
}
let navigation = 0;
async function openDoc(d, replace = false, fromSession) {
  const attempt = ++navigation;
  if (d !== doc) webCapture.sync(null);
  if (d?.id !== loadedDoc?.id) {
    editor?.storage.transcription.pauseForNavigation();
    for (const video of $("editor").querySelectorAll("video")) video.pause();
  }
  const loading = $("fileLoading");
  const needsBoard = boardType(d?.type) && !board;
  loading.hidden = !d?.deferred && !needsBoard;
  if (d?.deferred || needsBoard) {
    // Loading the destination first saves any deletion. A reload during that
    // request must already point at the surviving file, not the removed draft.
    if (doc && !docs.includes(doc) && !folders.includes(doc)) visitFile(d, true);
    loading.textContent = ui("正在打开「") + d.title + "」…";
    try {
      const [, module] = await Promise.all([
        d.deferred && loadFile(d),
        needsBoard && import("./workspace/board"),
      ]);
      if (module && !board) {
        canvasSearch = module.boardSearch($("boardRail"));
        board = module;
      }
    }
    catch (e) {
      if (attempt === navigation) {
        if (doc?.type === "交互 HTML") reviewDraft();
        toast(e.message);
      }
      return false;
    }
    finally { if (attempt === navigation) loading.hidden = true; }
    if (attempt !== navigation) return false;
  }
  if (fromSession && (fromSession !== selectedSession(doc) || !chats.includes(fromSession))) return false;
  visitFile(d, replace);
  if (!d) {
    renderAgentDrafts(null, null, {});
    renderLiveTools(null, null);
    $("agentTaskBar").hidden = true;
    doc = null;
    loadedDoc = null;
    show("emptyPage");
    return;
  }
  const switching = loadedDoc !== d;
  if (switching) {
    editor?.storage.transcription.activate(null);
    previewOriginal = false;
    if (fromSession && relatedFiles(fromSession).includes(d.id)) chooseSession(d, fromSession);
    else latestSession(d);
  }
  loadedDoc = d;
  doc = d;
  reveal(d.parent);
  if (d.type === "交互 HTML" || folders.includes(d)) {
    show("result");
    $("resultName").textContent = d.title;
    $("resultFrame").hidden = folders.includes(d);
    $("folderItems").hidden = !folders.includes(d);
    const isHtml = d.type === "交互 HTML";
    $("resultName").hidden = isHtml;
    if (isHtml) {
      if (switching) {
        rawMode = false;
        $("resultFrame").removeAttribute("srcdoc");
        sourceEditor.set(d.html, true);
      }
      chat();
    } else {
      $("htmlSourceEditor").hidden =
        $("htmlDiff").hidden =
          true;
      chat();
    }
    return;
  }
  if (d.type === onlineFileTypes.spreadsheet) {
    show("sheetPage");
    chat();
    return;
  }
  if (boardType(d.type)) {
    show("boardPage");
    chat();
    return;
  }
  if (switching) {
    editor.commands.setContent(d.html || "<p></p>", { emitUpdate: false });
    const state = editor.state;
    editor.view.updateState(
      EditorState.create({
        schema: state.schema,
        doc: state.doc,
        plugins: state.plugins,
      }),
    );
  }
  $("title").value = d.title;
  $("docType").textContent = ui(d.type);
  $("date").textContent = date;
  show("work");
  editor.storage.transcription.activate(d);
  chat();
  if ($("draftPreview").hidden) $("paperScroll").scrollTop = 0;
}
function create(parent = "") {
  let workbook;
  const entry = directory().entries.get(parent);
  const options = Object.entries(onlineFileTypes).map(([kind, value]) => {
    const label = kind === "canvas" ? ui("原型画布") : kind === "html" ? "HTML" : ui(value);
    return '<option value="' + value + '">' + label + '</option>';
  }).join("");
  dialog(
    entry ? ui("新建子文件") : ui("新建文件"),
    `<label for="kind">${ui("类型")}</label><select id="kind" name="kind">` + options + '</select>' +
      `<label hidden>${ui("从 Excel 或 CSV 导入（可选）")}<input id="sheetImport" type="file" accept=".xlsx,.csv,.tsv"></label>` +
      `<label for="name">${ui("名称")}</label><input id="name" name="name" required autocomplete="off">` +
      ui("<p>位置：") +
      esc(
        entry
          ? directory()
              .ancestors(parent)
              .reverse()
              .map((e) => e.title)
              .join(" / ")
          : ui("工作空间根目录"),
      ) +
      "</p>",
    ({ name, kind }) => {
      if (!name.trim()) {
        toast(ui("请输入名称"));
        return false;
      }
      const item = {
        id: crypto.randomUUID(),
        title: name.trim(),
        parent,
        type: kind,
      };
      if (parent) treeView.set(parent, true);
      if (kind === onlineFileTypes.spreadsheet) item.workbook = workbook();
      else if (kind !== "文件夹")
        item.html = kind === "交互 HTML" ? emptyHtml(item.title) : boardType(kind) ? "" : "<p></p>";
      prependDirectoryFiles(folders, docs, [item]);
      openDoc(item);
      changed();
    },
    ui("创建"),
  );
  workbook = installSheetImport();
  $("name").focus();
}
let completionEnabled = true;
function completionStatus(message = "", error) {
  const button = $("completionToggle");
  const label = page === "sheetPage" ? ui("单元格自动补全") : ui("自动补全");
  button.textContent = message || label + (completionEnabled ? ui(" · 开") : ui(" · 关"));
  button.setAttribute("aria-pressed", String(completionEnabled));
  button.title = error || ui("开启后在输入停顿时自动补全。双按 Tab 获取或更换建议，单按 Tab 采纳，Esc 取消。") +
    (page === "work" ? "\n" + ui("在列表行首或选中正文图片后，按 Tab 增加缩进，Shift+Tab 减少缩进。双击图片预览。") : "");
}
const commonCompletion = { getFile: () => doc, autoEnabled: () => completionEnabled, status: completionStatus };
const completion = editorCompletion({
  ...commonCompletion,
  isActive: () => page === "work" && doc?.type === "文档" && !$("editor").hidden,
  markdown: (...args) => markdownInsertion(editor, ...args),
});
const codeCompletion = editorCompletion({
  ...commonCompletion,
  isActive: () => page === "result" && doc?.type === "交互 HTML" && rawMode && !$("htmlSourceEditor").hidden,
});
function hideSuggestion() { completion.clear(); codeCompletion.clear(); workbookPage?.clearCompletion(); }
function documentBody(html) {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  body.querySelectorAll("style,script,noscript").forEach((el) => el.remove());
  const wrapper = document.createElement("div");
  wrapper.innerHTML = DOMPurify.sanitize(body.innerHTML);
  const parsed = SchemaParser.fromSchema(editor.schema).parse(wrapper);
  wrapper.replaceChildren(
    DOMSerializer.fromSchema(editor.schema).serializeFragment(parsed.content),
  );
  return wrapper.innerHTML;
}
function selectChat(file, session) {
  chooseSession(file, session);
  switchComposer(session);
  previewOriginal = false;
  changed();
  chat();
}
function renderTabs(file, active) {
  const tabs = $("chatTabs");
  tabs.replaceChildren();
  const open = sessions(file).filter((s) => !s.closed);
  for (const session of open) {
    const tab = document.createElement("div");
    tab.className = "sessionTab";
    tab.classList.toggle("current", session === active);
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(session === active));
    button.textContent = sessionName(session);
    button.title = button.textContent;
    button.onclick = () => { if (active !== session) selectChat(file, session); };
    editableTab(button, session, name => { session.name = name; changed(); chat(); });
    tab.append(button);
    if (open.length > 1) {
      const close = document.createElement("button");
      close.type = "button";
      close.className = "closeTab";
      close.textContent = "×";
      close.ariaLabel = ui("关闭标签 ") + button.title;
      close.onclick = () => {
        session.closed = true;
        selectChat(
          file,
          active === session ? open.find((s) => s !== session) : active,
        );
      };
      tab.append(close);
    }
    tabs.append(tab);
  }
  tabs
    .querySelector(".current")
    ?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
function editQuestion(session, message) {
  edits.set(session, { message, text: message.q });
  chat();
  const input = $("conversation").querySelector(".turnEditor textarea");
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}
async function resendMessage(session, message, question, editIndex, resume) {
  const target = directory().entries.get(message.fileId || session.sourceId)?.item;
  if (!target) return toast(ui("请求的原文件已删除"));
  if (target !== doc) {
    if (await openDoc(target) === false || target !== doc) return;
    selectChat(target, session);
  }
  if (selectedSession(target) === session)
    return ask(question, editIndex, message.refsUsed || [], resume);
}
function mountQuestionEditor(box, session, message) {
  const index = session.messages.indexOf(message),
    later = session.messages.length - index - 1;
  const form = document.createElement("form");
  form.className = "turnEditor";
  const input = document.createElement("textarea");
  input.required = true;
  input.ariaLabel = ui("编辑历史提问");
  input.value = edits.get(session).text;
  input.oninput = () => {
    edits.get(session).text = input.value;
  };
  const note = document.createElement("small");
  note.textContent = later
    ? ui("重新发送将替换这条提问和后续 ") + later + ui(" 轮对话。")
    : ui("重新发送将替换这条提问及其回复。");
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = ui("取消");
  cancel.onclick = () => {
    edits.delete(session);
    chat();
  };
  const send = document.createElement("button");
  send.type = "submit";
  send.textContent = ui("重新发送");
  send.className = "primary";
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    edits.delete(session);
    resendMessage(session, message, input.value, index);
  };
  form.append(input, note, cancel, send);
  box.replaceChildren(form);
}
function openChatHistory() {
  const file = doc;
  historyPopover(sessions(file), s => selectChat(file, s), s => {
    const index = chats.indexOf(s);
    if (index < 0 || sending.has(s)) return;
    chats.splice(index, 1);
    for (const list of [docs, folders]) {
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].pendingCreate === s.id) list.splice(i, 1);
        else if (list[i].pendingDelete === s.id) delete list[i].pendingDelete;
      }
    }
    if (file.pendingCreate === s.id) {
      composer.forget(s);
      changed();
      openDoc(directory().entries.get(s.sourceId)?.item || firstDocument() || folders[0], true);
      flush().catch(e => toast(e.message));
      return;
    }
    tree();
    latestSession(file);
    switchComposer(selectedSession(file));
    composer.forget(s);
    changed();
    chat();
    flush().catch(e => toast(e.message));
  }, s => sending.has(s));
}
async function branchAt(file, session, message, role) {
  if (file.pendingCreate) return toast(ui("请先采纳新文件"));
  try {
    const branch = await forkChat({ doc: file.id, chatId: session.id,
      index: session.messages.indexOf(message), entry: message.userEntry || findTurn(transcripts.get(session)?.turns || [], message)?.entry, role }, s => chats.push(s));
    const files = [...docs, ...folders];
    const target = sessions(file).includes(branch) ? file :
      files.find(f => f.id === (branch.messages.at(-1)?.fileId || branch.sourceId)) ||
      files.find(f => sessions(f).includes(branch));
    if (target) { await openDoc(target); selectChat(target, branch); }
  } catch (e) { toast(e.message); }
}
function branchButton(file, session, message, role) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "forkMessage";
  button.title = button.ariaLabel = role === "user" ? ui("从这条提问创建分支") : ui("从这条回复创建分支");
  button.innerHTML = icon("branch");
  button.onclick = () => branchAt(file, session, message, role);
  return button;
}
const tokenCount = new Intl.NumberFormat(locale);
function renderTurnUsage(label, usage) {
  if (!usage) {
    label.hidden = true;
    return;
  }
  const mark = usage.estimated ? "≈" : "";
  const value = mark + tokenCount.format(usage.total) + ui(" tokens · 输出 ") + mark + tokenCount.format(usage.output);
  if (label.textContent !== value) {
    label.textContent = value;
    label.title = ui("本次提问的累计用量，含各次调用的输入、缓存和输出。") +
      (usage.estimated ? ui("≈ 表示估算值。") : ui("数据来自模型服务。"));
  }
  label.hidden = false;
}
function taskStatus(label, disabled, elapsed = "") {
  const bar = $("agentTaskBar"), status = bar.querySelector("[role=status]");
  if (status.textContent !== label) status.textContent = status.title = label;
  const time = bar.querySelector("time"), control = bar.querySelector("button");
  if (time.textContent !== elapsed) time.textContent = elapsed;
  if (control.disabled !== !!disabled) control.disabled = !!disabled;
}
function updateChatProgress(pending) {
  // Only the selected chat owns the dock. Other sessions may still be streaming.
  if (!pending.panel?.isConnected) return;
  renderLiveTools(composerSession, pending.ending ? null : pending);
  renderTurnUsage(pending.usageLabel, pending.tokenUsage);
  if (pending.panel.textContent !== pending.partial) pending.panel.textContent = pending.partial;
  const seconds = Math.max(0, Math.floor((Date.now() - pending.createdAt) / 1000));
  taskStatus(pending.pausing ? ui("正在暂停并保存执行记录…") : progressLabel(pending.label),
    pending.pausing || pending.ending, seconds + ui(" 秒"));
}
const transcripts = new WeakMap();
function showSessionTask(session) {
  const pending = sending.get(session), state = queueState(session);
  const running = pending || state.running;
  const turn = running || transcripts.get(session)?.turns.findLast(t =>
    (t.control === "paused" || t.control === "ready") && !session.messages.some(m => findTurn([t], m)));
  const resume = extra => resendMessage(session, turn, turn.q, turn.editIndex, { ...turn, ...extra });
  const pause = () => {
    if (!running || running.attemptId !== (sending.get(session) || state.running)?.attemptId) return;
    state.stopped = true;
    if (pending) return interrupt(session, pending);
    if (state.pausingAttempt === running.attemptId) return;
    state.pausingAttempt = running.attemptId;
    renderLiveTools(session, running, true);
    taskStatus(ui("正在暂停并保存执行记录…"), true);
    return sendPause(session, running);
  };
  const bar = $("agentTaskBar");
  bar.hidden = !turn || !!pending?.action;
  if (bar.hidden || !pending)
    renderLiveTools(session, bar.hidden ? null : running, state.pausingAttempt === running?.attemptId);
  const button = bar.querySelector("button");
  button.onclick = null;
  if (!bar.hidden) {
    const ready = turn.control === "ready";
    const text = running ? ui("暂停") : ready ? ui("取回结果") : ui("继续");
    if (button.textContent !== text) button.innerHTML = icon(running ? "pause" : "play") + esc(text);
    button.onclick = running ? pause : () => resume();
    if (pending) updateChatProgress(pending);
    else if (!running) taskStatus(ready ? ui("结果已生成") : ui("已暂停"), false);
    else {
      const pausing = state.pausingAttempt === running.attemptId;
      taskStatus(pausing ? ui("正在暂停并保存执行记录…") : ui("助手正在处理提问"), pausing);
    }
  }
  renderAgentDrafts(session, turn, {
    pause,
    resume: () => resume(),
    settle: (action, focusDraftId) => resume({ action, focusDraftId }),
  });
}
function currentContext() {
  const session = composerSession;
  const pending = sending.get(session), turns = transcripts.get(session)?.turns || [];
  const last = pending?.editIndex == null ? session?.messages.at(-1) : session.messages[pending.editIndex - 1];
  const paused = !pending && turns.findLast(t => t.control === "paused" || t.control === "ready");
  const used = pending?.contextTokens ?? (paused || last)?.contextTokens ??
    (last && findTurn(turns, last)?.contextTokens) ?? (pending || last || paused ? null : 0);
  return { session, used };
}
function loadTranscript(file, session) {
  const initial = !transcripts.has(session);
  const state = { turns: transcripts.get(session)?.turns || [] };
  transcripts.set(session, state);
  state.promise = flush().then(() => readTurns(file, session))
    .then((turns) => {
      if (transcripts.get(session) !== state) return;
      state.turns = turns;
      state.loaded = true;
      if (initial && !sending.has(session) && turns.some(t => t.control === "paused"))
        queueState(session).stopped = true;
      if (
        doc === file &&
        selectedSession(file) === session &&
        !sending.has(session)
      )
        chat();
    })
    .catch(() => {
      if (transcripts.get(session) === state) transcripts.delete(session);
    });
  return state.promise;
}
function showReviewFiles(session) {
  renderReviewFiles(pendingFiles(session, [...docs, ...folders]), doc, file => openDoc(file, false, session));
}
function chat(focusIndex) {
  const area = $("conversation");
  area.replaceChildren();
  const file = doc,
    session = selectedSession(file);
  renderContextWindow();
  const pending = sending.get(session);
  const messages = session.messages.slice(
    0,
    pending?.editIndex ?? session.messages.length,
  );
  if (online && session && file && !transcripts.has(session))
    loadTranscript(file, session);
  const turns = transcripts.get(session)?.turns || [];
  const failures = (session.failedAttempts || []).filter(
    (m) => !findTurn(turns, m)?.control,
  );
  for (const t of turns) {
    if (
      t.control &&
      !findTurn([t], pending || {}) &&
      !messages.some((m) => findTurn([t], m))
    ) {
      messages.push(t);
      continue;
    }
    if (
      t.control ||
      t.status !== "unanswered" ||
      failures.some((m) => m.requestId === t.requestId) ||
      findTurn([t], pending || {})
    )
      continue;
    failures.push({
      ...t,
      targetUnknown: !t.fileId && relatedFiles(session).length > 1,
      failure:
        t.reason === "turn_limit"
          ? ui("工具执行达到轮次上限，本次未收到最终回复。")
          : ui("本次处理未完成 · ") + (t.reason || t.status),
    });
  }
  messages.push(...failures);
  messages.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  if (pending) messages.push(pending);
  if (online) {
    const state = queueState(session);
    const hold = hasProposal(file, session) ? ui("处理待采纳修改后继续发送") :
      turns.some(t => t.control === "ready") ? ui("取回已生成的回复后继续发送") : "";
    renderQueue(session, pending, hold, item => prioritize(file, session, item), item => recall(file, session, item));
    if (!state.initialized) {
      state.initialized = true;
      state.stopped = !!session.pausedQuestion;
      syncQueue(file, session, "list").then(() => {
        refreshChat(session);
        drainQueue(file, session);
      }).catch(error => toast(error.message));
    } else queueMicrotask(() => drainQueue(file, session));
  }
  renderTabs(file, session);
  if (!messages.length) {
    area.innerHTML =
      '<div class="chatWelcome">' +
      icon("chat") +
      ui("<h2>写作助手</h2><p>从「") +
      esc(file.title) +
      ui("」开始</p></div>");
    for (const [name, ico] of page === "boardPage"
      ? [
          [ui("绘制需求评审状态流转图"), "board"],
          [ui("设计后台列表原型"), "doc"],
        ]
      : page === "sheetPage" ? [[ui("检查当前工作表中的公式"), "table"], [ui("按工作表汇总数据"), "list"]]
      : file?.type === "交互 HTML"
        ? [
            [ui("检查页面交互"), "code"],
            [ui("优化窄屏布局"), "panel"],
          ]
        : [
            [ui("补充验收条件"), "check"],
            [ui("检查字段说明"), "table"],
            [ui("查询工作区文档"), "search"],
          ]) {
      const b = document.createElement("button");
      b.className = "prompt";
      b.innerHTML = icon(ico) + esc(name) + "<span aria-hidden=true>↗</span>";
      b.onclick = () => {
        if (name.startsWith(ui("查询"))) {
          composer.setText(ui("查询 "));
          composer.focus();
        } else ask(name);
      };
      area.append(b);
    }
  }
  for (const m of messages) {
    const block = document.createElement("div");
    block.className = "msg";
    const question = document.createElement("div");
    question.className = "userTurn";
    const body = document.createElement("div");
    body.className = "agentReply questionBody";
    renderQuestion(editor, body, m.q || "");
    question.append(body);
    block.append(question);
    if (online && (session.messages.includes(m) || findTurn(turns, m)?.entry)) question.append(branchButton(file, session, m, "user"));
    if (!pending && !m.failure && !m.control && !m.userOnly) {
      const edit = document.createElement("button");
      edit.className = "editQuestion";
      edit.type = "button";
      edit.title = edit.ariaLabel = ui("编辑并重新发送");
      edit.innerHTML = icon("pencil");
      edit.onclick = () => editQuestion(session, m);
      question.append(edit);
    }
    if (m.refsUsed?.length) {
      const sources = document.createElement("small");
      sources.textContent = ui("引用：");
      m.refsUsed.forEach((r, i) => {
        if (i) sources.append("、");
        sources.append(isTextAttachment(r) ? textAttachment(r) : r.kind === "file" ? r.title : referenceLabel(r));
      });
      for (const ref of m.refsUsed.filter((r) => r.kind === "image"))
        sources.append(imageThumbnail(ref));
      question.append(sources);
    }
    const turn = findTurn(turns, m);
    if (m === pending || m.tokenUsage || (!m.userOnly && turn?.tokenUsage)) {
      const usageLabel = document.createElement("small");
      usageLabel.className = "turnTokenUsage";
      question.append(usageLabel);
      if (m === pending) pending.usageLabel = usageLabel;
      renderTurnUsage(usageLabel, m.tokenUsage ?? turn?.tokenUsage);
    }
    if (m === pending) {
      const panel = document.createElement("pre");
      panel.className = "agentProgress";
      pending.panel = panel;
      block.append(panel, tracePanel(file, session, undefined, [], pending));
    } else {
      if (m.compactions) {
        const label = document.createElement("small");
        label.textContent = ui("上下文压缩 ") + m.compactions + ui(" 次");
        block.append(label);
      }
      if (
        turn?.toolCalls.length ||
        turn?.submissions.length ||
        m.toolCalls?.length ||
        m.compactions
      )
        block.append(tracePanel(file, session, turn, m.toolCalls));
      if (m.control) {
        if (m.control === "followed" || pending?.resumeFrom === m.requestId) {
          const status = document.createElement("small");
          status.textContent = ui("已接续到后续请求");
          block.append(status);
        }
        area.append(block);
        continue;
      }
      if (m.failure) {
        const notice = document.createElement("div"),
          retry = document.createElement("button");
        notice.className = "agentFailure";
        notice.textContent = m.failure;
        retry.type = "button";
        retry.textContent = ui("重新发送");
        retry.disabled = !!pending || m.targetUnknown;
        if (m.targetUnknown) retry.title = ui("历史记录缺少目标文件，请在目标文件中重新提问");
        retry.onclick = () => resendMessage(session, m, m.q);
        block.append(notice, retry);
        area.append(block);
        continue;
      }
      if (m.userOnly) { area.append(block); continue; }
      if (m.answer) {
        const reply = document.createElement("div");
        reply.className = "agentReply";
        renderChatMarkdown(editor, reply, m.answer);
        block.append(reply);
      }
      if (m.stopReason === "length") {
        const notice = document.createElement("small");
        notice.setAttribute("role", "status");
        notice.textContent = ui("本轮已达到输出上限。在当前会话发送“继续”即可接着处理。");
        block.append(notice);
      }
      const actions = document.createElement("div");
      actions.className = "replyActions";
      const copy = document.createElement("button");
      copy.type = "button";
      copy.title = copy.ariaLabel = ui("复制回复");
      copy.innerHTML = icon("copy");
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(m.answer);
          toast(ui("已复制回复"));
        } catch {
          toast(ui("请选中回复后复制"));
        }
      };
      if (m.answer) actions.append(copy);
      if (online) actions.append(branchButton(file, session, m, "assistant"));
      if (m.createdAt) {
        const time = document.createElement("time");
        time.textContent = new Date(m.createdAt).toLocaleTimeString(locale, {
          hour: "2-digit",
          minute: "2-digit",
        });
        time.title = new Date(m.createdAt).toLocaleString(locale);
        actions.append(time);
      }
      if (Number.isFinite(m.elapsedMs) && m.elapsedMs >= 0) {
        const elapsed = document.createElement("time");
        elapsed.className = "taskDuration";
        elapsed.dateTime = "PT" + m.elapsedMs / 1000 + "S";
        elapsed.textContent = taskDuration(m.elapsedMs);
        actions.append(elapsed);
      }
      block.append(actions);
    }
    area.append(block);
    if (!pending && edits.get(session)?.message === m)
      mountQuestionEditor(question, session, m);
    for (const id of m.refs || []) {
      const d = directory().entries.get(id)?.item;
      if (d) {
        const b = document.createElement("button");
        b.textContent = d.title;
        b.onclick = () => openDoc(d, false, session);
        block.append(b);
      }
    }
    if (
      typeof m.proposed === "string" ||
      m.resolved ||
      m.canvasPatch ||
      (!pending && boardType(doc?.type) && m.toolCalls?.length)
    ) {
      const status = document.createElement("small");
      status.textContent =
        ui(m.resolved) ||
        (m.canvasPatch
          ? ui("画布修改待采用")
          : boardType(doc?.type)
            ? ui("本轮未提交画布修改")
            : ui("已提出正文修改"));
      block.append(status);
    }
  }
  showSessionTask(session);
  showReviewFiles(session);
  if (!pending && session.lastAgentFailure && !failures.length && !queueState(session).running) {
    const failure = document.createElement("div");
    failure.className = "agentFailure";
    failure.setAttribute("role", "status");
    failure.textContent = session.lastAgentFailure;
    area.append(failure);
  }
  $("askForm").querySelector(".send").disabled =
    !!pendingUploads.get(session);
  if (page === "boardPage") {
    updateBoard();
  } else if (page === "sheetPage") {
    workbookPage.render(file);
  } else reviewDraft(focusIndex);
  if (messages.length) area.scrollTop = area.scrollHeight;
}
function refreshChat(session) {
  if (doc && selectedSession(doc) === session) chat();
}
function hasProposal(file, session, messages = session.messages, refs = []) {
  const blocks = item => isPendingReview(item) && (!online || reviewStarted(item) ||
    refs.some(ref => ref.kind === "range" || (ref.kind === "sheet_range" && ref.id === file.id)));
  return messages.some(m => targetsFile(m, session, file) && blocks(m)) ||
    !!file.externalReviews?.some(item => isPendingReview(item) && (item.chatId !== session.id || blocks(item)));
}
async function sendPause(session, turn) {
  try {
    await api("agent/pause", { doc: turn.fileId, chatId: session.id, attemptId: turn.attemptId });
  } catch (error) {
    const state = queueState(session);
    if ((sending.get(session) || state.running)?.attemptId !== turn.attemptId) return;
    state.pausingAttempt = undefined;
    turn.pausing = false;
    if (session === composerSession) {
      toast(error.message);
      showSessionTask(session);
    }
  }
}
function interrupt(session, pending) {
  if (pending.pausing || pending.ending) return;
  pending.pausing = true;
  updateChatProgress(pending);
  if (pending.canPause) return sendPause(session, pending);
}
function prepareWorkspaceSync() {
  const file = doc, html = file?.html, scene = file?.scene;
  return data => {
    completionEnabled = data.completionEnabled !== false;
    completionStatus();
    if (!file || (!docs.includes(file) && !folders.includes(file))) {
      openDoc(firstDocument() || folders[0], true).catch(error => toast(error.message));
      return;
    }
    if (page === "work") {
      if (html !== file.html) {
        const previous = editor.state;
        editor.commands.setContent(file.html || "<p></p>", { emitUpdate: false });
        const next = editor.state, start = previous.doc.content.findDiffStart(next.doc.content);
        if (start != null) {
          const end = previous.doc.content.findDiffEnd(next.doc.content);
          const overlap = Math.max(0, start - Math.min(end.a, end.b));
          const map = new StepMap([start, end.a + overlap - start, end.b + overlap - start]);
          editor.view.dispatch(next.tr.setSelection(previous.selection.map(next.doc, map)));
        }
        docSearch.refresh();
      }
      if ($("title").value !== file.title) $("title").value = file.title;
    }
    if (page === "boardPage" && scene !== file.scene) mountedBoard = null;
    if (page === "result") {
      $("resultName").textContent = file.title;
      if (html !== file.html && file.type === "交互 HTML") reviewDraft();
    }
    switchComposer(selectedSession(file));
    tree();
    header();
    chat();
  };
}
async function prioritize(file, session, item) {
  const state = queueState(session);
  if (state.changing) return;
  state.changing = true;
  const current = sending.get(session);
  const remote = !current && state.running;
  refreshChat(session);
  try {
    await current?.admission;
    await syncQueue(file, session, "prioritize", { requestId: item.requestId });
    state.stopped = false;
    if (current && sending.get(session) === current) interrupt(session, current);
    if (remote && state.running?.attemptId === remote.attemptId) {
      try {
        await api("agent/pause", { doc: remote.fileId, chatId: session.id, attemptId: remote.attemptId });
      } catch (error) {
        if (error.status !== 409) throw error;
      }
    }
  } catch (error) {
    toast(error.message);
  } finally {
    if (remote) {
      try {
        await syncQueue(file, session, "list");
      } catch (error) { toast(error.message); }
    }
    state.changing = false;
    refreshChat(session);
    drainQueue(file, session);
  }
}
async function recall(file, session, item) {
  const state = queueState(session);
  if (state.changing) return;
  state.changing = true;
  refreshChat(session);
  try {
    await syncQueue(file, session, "recall", { requestId: item.requestId });
    const active = composerSession === session;
    const saved = active ? { draft: composer.getDraft(), refs: quoted } : composer.remembered(session);
    const draft = composer.appendDraft(saved?.draft, item.question);
    const refs = saved?.refs || [];
    for (const ref of item.refs || []) {
      if (!refs.some(other => JSON.stringify(ref) === JSON.stringify(other))) refs.push(ref);
    }
    composer.remember(session, draft, refs);
    if (active) {
      composer.setDraft(draft);
      renderQuotes();
      composer.focus();
    }
  } catch (error) {
    toast(error.message);
    try { await syncQueue(file, session, "list"); } catch { /* Keep the current queue until the next refresh. */ }
  } finally {
    state.changing = false;
    refreshChat(session);
    drainQueue(file, session);
  }
}
function watchQueue(file, session) {
  const state = queueState(session);
  if (state.watching || (!state.items.length && composerSession !== session)) return;
  state.watching = true;
  setTimeout(async () => {
    try {
      const attempt = state.running?.attemptId, revision = state.running?.draftRevision;
      if (sending.has(session) || state.changing || !chats.includes(session)) return;
      const before = state.items;
      await syncQueue(file, session, "list");
      if (!state.running) {
        await refreshSavedWorkspace(state.workspaceRevision);
        if (chats.includes(session)) await loadTranscript(file, session);
        state.refreshHistory = false;
      }
      state.pollDelay = 0;
      if (state.running?.attemptId !== attempt || state.running?.draftRevision !== revision || before.length !== state.items.length ||
          before.some((item,i) => item.requestId !== state.items[i]?.requestId)) refreshChat(session);
      else if (state.running && composerSession === session && !sending.has(session))
        renderLiveTools(session, state.running, state.pausingAttempt === state.running.attemptId);
    } catch {
      state.pollDelay = Math.min(30000, (state.pollDelay || 2000) * 2);
    } finally {
      state.watching = false;
      drainQueue(file, session);
    }
  }, state.pollDelay || (state.running ? 2000 : 0));
}
function drainQueue(file, session) {
  const state = queueState(session);
  if (sending.has(session) || state.loading || state.changing || state.watching ||
      !chats.includes(session) || (!docs.includes(file) && !folders.includes(file))) return;
  if (state.running || state.refreshHistory || hasNewWorkspace(state.workspaceRevision)) return watchQueue(file, session);
  const transcript = transcripts.get(session);
  if (state.stopped || !state.items.length || !transcript?.loaded) return;
  const ready = transcript.turns.find(t => t.control === "ready");
  const item = state.items[0];
  const target = directory().entries.get((ready ? ready.fileId : item.doc) || session.sourceId)?.item;
  if (!target) { state.stopped = true; return; }
  if (target.deferred) { loadFile(target).then(() => drainQueue(target, session)).catch(e => toast(e.message)); return; }
  if (hasProposal(target, session, session.messages, ready?.refsUsed || item.refs)) return;
  if (ready) return runQuestion(target, session, ready.q, ready.editIndex, ready.refsUsed || [], ready);
  runQuestion(target, session, item.question, undefined, item.refs, undefined, item);
}
function requestReference({ paste, ...ref }) {
  if (ref.kind === "file") ref.title = referenceLabel(ref);
  return ref;
}
async function ask(q, editIndex, editRefs, resume) {
  if (!doc) return;
  const file = doc, session = selectedSession(file);
  if (pendingUploads.get(session)) return toast(ui("附件解析完成后即可发送"));
  if ((editRefs ?? quoted).some(ref => ref.kind === "paste"))
    return toast(ui("附件上传失败，请重试、还原为正文或移除附件"));
  if (!q.trim()) return toast(ui("请说明希望助手如何使用这些资料"));
  if ((editRefs ?? quoted).some(ref => (ref.kind === "range" || ref.kind === "sheet_range") && ref.id !== file.id))
    return toast(ui("选区属于其他文件，请回原文件提问或移除选区"));
  if ((editRefs ?? quoted).filter(ref => ref.kind === "range").length > 1)
    return toast(ui("一次提问可以编辑一个文档选区，请移除多余的选区引用"));
  if (!online || editIndex !== undefined || resume) {
    if (sending.has(session)) return;
    if (resume) queueState(session).stopped = !!resume.action;
    return runQuestion(file, session, q, editIndex, editRefs, resume);
  }
  const state = queueState(session);
  const refs = (editRefs || quoted).map(requestReference);
  if (!sending.has(session)) state.stopped = false;
  const item = { question: q, requestId: crypto.randomUUID(), refs, modelId: selectedModel("agent") };
  if (!editRefs) {
    if (composer.getText().trim() === q.trim()) composer.setText("");
    quoted = [];
    renderQuotes();
  }
  try {
    await syncQueue(file, session, "add", item);
  } catch (error) {
    // Keep a rejected submission accessible even if another draft was typed.
    (session.failedAttempts ||= []).push({ fileId: file.id, q, refsUsed: refs, createdAt: Date.now(), requestId: item.requestId, failure: error.message });
    changed();
    toast(error.message);
  }
  refreshChat(session);
  drainQueue(file, session);
}
async function runQuestion(owner, session, q, editIndex, editRefs, resume, queued) {
  if (owner.type === "交互 HTML" && !online)
    return toast(ui("请在登录版工作台使用 HTML 助手"));
  if (boardType(owner.type) && !online)
    return toast(ui("画布助手需要登录服务版工作台"));
  const modelId = queued?.modelId || selectedModel("agent");
  const base = owner.html;
  const pausedTurn = transcripts
    .get(session)
    ?.turns.findLast((t) => t.control === "paused");
  if (pausedTurn && !resume && editIndex !== undefined)
    return toast(ui("当前请求已暂停，可以继续或发送一条新消息"));
  if (pausedTurn && targetsFile(pausedTurn, session, owner)) editIndex = pausedTurn.editIndex;
  const prefix = session.messages.slice(
    0,
    editIndex ?? session.messages.length,
  );
  if (hasProposal(owner, session, prefix, editRefs ?? quoted)) {
    toast(ui("请先处理当前文件中的待采纳修改"));
    return;
  }
  const refs = (editRefs ?? quoted).map(requestReference);
  const msg = {
    fileId: owner.id,
    q,
    refsUsed: refs,
    createdAt: resume?.createdAt || Date.now(),
    requestId: queued?.requestId || resume?.requestId || crypto.randomUUID(),
  };
  const sentFromComposer = !queued && !resume && composer.getText().trim() === q.trim();
  if (sentFromComposer) composer.setText("");
  if (sentFromComposer || (editIndex === undefined && editRefs === undefined)) {
    quoted = [];
    renderQuotes();
  }
  function finish() {
    session.messages.splice(
      editIndex ?? session.messages.length,
      editIndex === undefined ? 0 : session.messages.length - editIndex,
      msg,
    );
    session.lastAskedAt = msg.createdAt;
    session.updatedAt = Date.now();
    changed();
  }
  if (online) {
    const pending = {
      ...msg,
      editIndex,
      action: resume?.action,
      drafts: resume?.action ? undefined : pausedTurn?.drafts,
      tokenUsage: resume?.tokenUsage,
      attemptId: crypto.randomUUID(),
      resumeFrom: pausedTurn?.requestId,
      controller: new AbortController(),
      label: ui("正在保存当前文档"),
      partial: "",
    };
    let admit;
    pending.admission = new Promise(resolve => { admit = resolve; });
    sending.set(session, pending);
    delete session.lastAgentFailure;
    const timer = setInterval(() => updateChatProgress(pending), 1000);
    refreshChat(session);
    try {
      await transcripts.get(session)?.promise;
      const bookmark = transcripts.get(session)?.turns.findLast(t => t.control === "paused");
      pending.resumeFrom = bookmark?.requestId;
      if (bookmark && targetsFile(bookmark, session, owner)) editIndex = pending.editIndex = bookmark.editIndex;
      await flush();
      renderQuotes();
      const htmlPreview = owner === doc && owner.type === "交互 HTML" && !refs.some(ref => ref.kind === "range")
        ? await sampleCapture($("resultFrame"), owner.html) : undefined;
      const r = await streamChat(
        {
          doc: owner.id,

          mode: "chat",
          modelId,
          question: q,
          htmlPreview,
          refs,
          chatId: session.id,
          requestId: msg.requestId,
          ...(resume?.action && { draftAction: resume.action, draftAdmission: resume.draftAdmission }),
          queued: !!queued,
          attemptId: pending.attemptId,
          resumeFrom: pending.resumeFrom,
          editIndex,
        },
        pending.controller,
        (event) => {
          if (event.liveTools) {
            pending.liveTools = event.liveTools;
            if (Object.keys(event).length === 1) {
              if (pending.panel?.isConnected) renderLiveTools(session, pending);
              return;
            }
          }
          if (event.drafts) {
            pending.drafts = event.drafts;
            if (session === composerSession) {
              const area = $("conversation");
              const atEnd = area.scrollHeight - area.scrollTop - area.clientHeight < 36;
              showSessionTask(session);
              if (atEnd) area.scrollTop = area.scrollHeight;
            }
          }
          if (event.contextTokens != null && event.contextTokens !== pending.contextTokens) {
            pending.contextTokens = event.contextTokens;
            if (composerSession === session) renderContextWindow();
          }
          if (event.canPause && !pending.canPause) {
            pending.canPause = true;
            admit();
            if (pending.pausing) sendPause(session, pending);
          }
          if (event.tokenUsage) pending.tokenUsage = event.tokenUsage;
          if (event.label && event.label !== pending.label) {
            pending.label = event.label;
            pending.partial = "";
          }
          if (event.partial !== undefined) pending.partial = event.partial;
          updateChatProgress(pending);
        },
      );
      if (r.status === "paused") {
        session.updatedAt = Date.now();
        session.pausedQuestion = q;
        changed();
        return;
      }
      if (!docs.includes(owner) && !folders.includes(owner)) return;
      Object.assign(msg, {
        answer: r.draftAction ? ui(r.answer) : r.answer,
        ...(r.stopReason === "length" && { stopReason: "length" }),
        answerEntry: r.answerEntry,
        userEntry: r.userEntry,
        toolCalls: r.toolCalls,
        written: r.written,
        ...(r.opened?.length && { opened: r.opened }),
        compactions: r.compactions,
        tokenUsage: r.tokenUsage,
        contextTokens: r.contextTokens,
        skillsUsed: r.skillsUsed,
        ...(r.carriedUploads?.length && { carriedUploads: r.carriedUploads }),
        elapsedMs: Date.now() - msg.createdAt,
        canvasPatch: r.canvasPatch,
        canvasBase: r.canvasBase,
        proposed: r.proposed,
        base: r.proposed != null ? (r.base ?? base) : undefined,
      });
      if (
        typeof r.proposed === "string" &&
        owner === doc &&
        selectedSession(owner) === session &&
        owner.type === "交互 HTML"
      )
        rawMode = true;
      session.conversationId = r.conversationId;
      delete session.pausedQuestion;
      if (r.delivery) {
        await loadChangeTargets(r.delivery);
        msg.written = msg.refs = (await archiveDelivery(owner, { ...r.delivery, chatId: session.id })).map(c => c.id);
        if (r.draftAction === "takeover") retainFiles(session, r.delivery.files);
      }
      if (r.submitted?.length) {
        const files = r.submitted.map(id => directory().entries.get(id)?.item).filter(Boolean);
        await Promise.all(files.filter(f => f.deferred).map(loadFile));
        supersedeReviews(session, files, r.submitted, r.delivery?.runId);
      }
      finish();
      if (r.delivery) {
        if (folders.includes(doc) || r.delivery.changes?.some(change => change.id === doc?.id))
          openDoc(doc);
        else tree();
        await flush();
        if (r.draftAction === "takeover" && session === composerSession) {
          const id = resume?.focusDraftId || r.delivery.files.find(f => f.type !== "文件夹")?.id;
          const target = docs.find(f => f.id === id);
          if (target && await openDoc(target) !== false && doc === target) selectChat(target, session);
        }
      }
    } catch (e) {
      if ((queued || resume?.control === "ready") && !pending.canPause && (e.code === "agent_busy" || e.code === "queue_changed")) return;
      const error = pending.controller.signal.reason?.message || e.message;
      queueState(session).stopped = !e.selectionExpired;
      if (resume?.action) queueState(session).stopped = true;
      else if (!queued || pending.canPause || e.selectionExpired)
        (session.failedAttempts ||= []).push({ ...msg, tokenUsage: e.tokenUsage ?? pending.tokenUsage, failure: error });
      else session.lastAgentFailure = error;
      session.updatedAt = Date.now();
      changed();
      toast(error);
    } finally {
      pending.ending = true;
      updateChatProgress(pending);
      admit();
      clearInterval(timer);
      try { await syncQueue(owner, session, "list"); }
      catch (error) { queueState(session).stopped = true; toast(error.message); }
      if (!queueState(session).running) await loadTranscript(owner, session);
      sending.delete(session);
      refreshChat(session);
      drainQueue(owner, session);
    }
    return;
  }
  const source = editor.view.dom;
  const cur = source.textContent.trim();
  if (/^(查|搜|找|search\b)/i.test(q)) {
    const term = q.replace(/^(查询|搜索|查找|查|搜|找|search)\s*/i, "").trim();
    const hits = docs.filter((d) => {
      const box = document.createElement("div");
      box.innerHTML = d.html;
      return (d.title + box.textContent).includes(term);
    });
    msg.refs = hits.map((d) => d.id);
    msg.answer = hits.length
      ? ui("找到 ") + hits.length + ui(" 篇文档，点击标题查看来源。")
      : ui("没有匹配文档，请换一个关键词。");
  } else if (/字段|field/i.test(q)) {
    const hs = [...source.querySelectorAll("th")].map((t) => t.textContent);
    msg.answer = hs.length
      ? ui("原文列出了「") +
        hs.join("」「") +
        ui("」。请逐列核对类型和空值展示，并确认枚举是否完整。")
      : ui("正文尚无字段表。请补充字段名、类型、含义、可选值和缺失值处理。");
    msg.draft = true;
  } else {
    msg.answer = /验收|acceptance/i.test(q)
      ? ui("验收「") +
        doc.title +
        ui("」时，按正文中的「") +
        (cur.split("\n").filter(Boolean)[0] || ui("需求目标")) +
        ui("」核对默认状态、成功操作和无结果反馈。")
      : ui("围绕「") +
        doc.title +
        ui("」补充「") +
        (q.length > QUESTION_PAGE_SIZE ? questionLabel(q) : q) +
        ui("」时，请记录触发条件、用户操作、页面反馈和待确认事项。");
    msg.draft = true;
  }
  if (msg.draft) {
    msg.base = base;
    const paragraph = "<p>" + esc(msg.answer) + "</p>";
    msg.proposed = base + paragraph;
  }
  finish();
  chat();
}
async function loadChangeTargets(output) {
  const index = directory();
  await Promise.all((output.changes || []).map(c => loadFile(index.entries.get(c.id)?.item)));
}
async function archiveDelivery(owner, output, title = owner.title) {
  const files = await applyDelivery(docs, folders, owner, output, title, documentBody);
  for (const file of files) reveal(file.parent);
  changed();
  return files;
}
async function setup() {
  viewImage = installImageViewer();
  $("paper").addEventListener("click", event => {
    if (!event.target.matches(".tiptap img") || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    // In editable prose a mouse click selects the image for keyboard editing.
    if (event.detail === 1 && event.pointerType !== "touch" &&
        event.target.closest("#editor [contenteditable=true]") && !event.target.closest("td,th")) return;
    event.preventDefault();
    viewImage(event.target);
  });
  decorate();
  const saved = await boot(snapshot, setModels, configureNavigation, prepareWorkspaceSync);
  const initial = saved || await exampleWorkspace();
  treeView = directoryView(saved?.directoryExpansion, tree);
  folders.push(...initial.folders);
  docs.push(...initial.docs);
  chats.push(...initial.chats || []);
  completionEnabled = initial.completionEnabled !== false;
  if (!saved) { migrateDirectory(docs, folders); changed(); }
  if (!saved) await flush();
  doc = saved ? firstDocument() : docs[0];
  if (!online)
    completionEnabled = localStorage.getItem("xuye.completion") !== "off";
  const completionButton = $("completionToggle");
  completionStatus();
  completionButton.onclick = () => {
    completionEnabled = !completionEnabled;
    completionStatus();
    hideSuggestion();
    if (!online)
      localStorage.setItem("xuye.completion", completionEnabled ? "on" : "off");
    changed();
  };
  editor = createDocumentEditor({
    completion,
    getFile: () => page === "work" ? doc : null,
    quoteSelection,
    onChange(currentEditor) {
      if (doc?.type !== "文档") return;
      doc.html = currentEditor.getHTML();
      docSearch?.refresh();
      changed();
      reviewDraft();
      header();
    },
  });
  composer = installComposer(ask, { attachPaste: online && attachPaste, getRefs: () => quoted });
  window.addEventListener("pagehide", () => {
    if (composerSession) composer.remember(composerSession, composer.getDraft(), quoted);
  });
  renderContextWindow = installContextWindow(currentContext);
  sourceEditor = installSourceEditor({
    completion: codeCompletion,
    quote: () => quoteSelection(),
    onEdit(value) {
      if (doc?.type !== "交互 HTML") return;
      doc.html = value;
      htmlSearch?.refresh();
      changed();
      if (currentReview(doc)) reviewDraft();
    },
  });
  docSearch = editorSearch($("workRail"), editor.view);
  htmlSearch = editorSearch($("resultRail"), sourceEditor.view);
  function openSearch(mode) {
    if (webCapture.active) return false;
    if (page === "boardPage") canvasSearch.open(mode);
    else if (page === "sheetPage") workbookPage.openSearch(mode);
    else if (page === "result" && doc?.type === "交互 HTML") {
      if (!rawMode) setHtmlMode(true);
      if ($("htmlSourceEditor").hidden) return false;
      htmlSearch.open(mode);
    } else if (page === "work" && !$("editor").hidden) docSearch.open(mode);
    else return false;
    return true;
  }
  window.addEventListener("keydown", e => {
    const mode = searchShortcut(e);
    if (!mode || e.defaultPrevented ||
        e.target.closest?.("#agent, #sidebar, dialog, .sheet-editor, [aria-modal=true]") ||
        !openSearch(mode)) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  window.addEventListener("message", e => {
    if (page === "result" && !rawMode && e.source === $("resultFrame").contentWindow && ["f","g"].includes(e.data?.fileSearch))
      openSearch(e.data.fileSearch === "f" ? "find" : "replace");
  });
  $("renderMode").onclick = () => setHtmlMode(false);
  $("sourceMode").onclick = () => setHtmlMode(true);
  closeDirectoryDrawer = installLayout();
  workbookPage = spreadsheetPage({
    changed, refresh: chat, currentReview, reviewCreation, reviewDirectoryChange,
    completion: online && {
      autoEnabled: () => completionEnabled && !!selectedModel("completion"),
      status: completionStatus,
      request: requestFim,
    },
    async quote({ sheetId, sheetName, ranges }) {
      if (!online) return toast(ui("请在登录版工作台引用工作表选区"));
      const file = doc, session = composerSession, book = file.workbook;
      let version;
      try { version = await contentDigest(JSON.stringify(book)); }
      catch { return toast(ui("暂时无法读取选区，请重新引用")); }
      if (doc !== file || composerSession !== session) return;
      if (book !== file.workbook) return toast(ui("工作表内容已更新，请重新引用"));
      const existing = quoted.find(ref => ref.kind === "sheet_range" && ref.id === file.id && ref.sheet === sheetId);
      const ref = { kind: "sheet_range", id: file.id, title: file.title, sheet: sheetId, sheetName, ranges, version };
      if (existing) {
        if (existing.version === version) ref.ranges = [...new Set([...existing.ranges, ...ranges])];
        Object.assign(existing, ref);
      } else quoted.push(ref);
      openAgent = true;
      header();
      renderQuotes();
      composer.focus();
    },
  });
  const addressFile = () => {
    const key = addressKey();
    return key ? [...docs, ...folders].find(f => (f.key || f.id) === key) : firstDocument() || folders[0];
  };
  await openDoc(addressFile(), true);
  window.addEventListener("popstate", () => openDoc(addressFile(), true));
  $("title").oninput = (e) => {
    doc.title = e.target.value.trim() || ui("未命名文档");
    changed();
    tree();
    showReviewFiles(selectedSession(doc));
    header();
  };
  $("title").onblur = () => ($("title").value = doc.title);
  $("newDoc").onclick = $("emptyNewDoc").onclick = () => create();
  $("serverLink").hidden = online;
  initModels(hideSuggestion);
  installReferenceInput({
    editor, getFile: () => doc, sourceSelection: () => sourceEditor.selection(), quoteSelection, attachFile, uploadFiles,
    attachText(text) {
      quoted.push({ kind: "selection", title: ui("外部文本"), text: text.slice(0, 12000) });
      renderQuotes();
      composer.focus();
    },
  });

  installWorkspaceSettings();
  $("assistantToggle").onclick = () => {
    openAgent = !openAgent;
    if (openAgent && doc) { switchComposer(selectedSession(doc)); chat(); }
    header();
  };
  $("closeAgent").onclick = () => {
    openAgent = false;
    header();
  };

  $("newChat").onclick = () => {
    const file = doc;
    const session = newSession(file);
    selectChat(file, session);
    composer.focus();
  };
  $("chatHistory").onclick = openChatHistory;
  $("closeHistory").onclick = () => $("historyDialog").hidePopover();

  $("generationRuns").onclick = () => {
    const file = doc;
    openGenerationLog(file, async (output) => {
      if (!docs.includes(file) && !folders.includes(file))
        throw Error(ui("源文档已移除"));
      await loadChangeTargets(output);
      const restored = await archiveDelivery(file, output);
      const session = chats.find(s => s.id === output.chatId);
      if (session && !session.deferred) {
        const linked = new Set(relatedFiles(session));
        for (const { id } of restored) if (!linked.has(id)) (session.recoveredFiles ||= []).push(id);
      }
      await flush();
      tree();
      if (doc) chat();
      toast(ui("已恢复到指定位置"));
    });
  };
  $("share").onclick = () => shareFile(doc);
}
(document.querySelector("meta[name=public-token]") ? publicBoard() : setup()).catch((e) => {
  console.error(e);
  toast(ui("初始化失败：") + e.message);
});
