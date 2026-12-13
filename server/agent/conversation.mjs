import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { fault } from "../storage.mjs";
import { lastSubmittedConversation, sessionStore, userInput } from "./history.mjs";

export async function conversationFor(h, session, rewind) {
  if (!session) return h.root(ctx);
  const ownership = { ownership: { kind: "ownerless" } };
  // The browser's message list can lag Pi or omit paused and failed turns.
  // Ordinary follow-ups continue the last admitted conversation in this chat's store.
  const latest = rewind === undefined ? lastSubmittedConversation(sessionStore(session)) : undefined;
  const id = latest ?? session.conversationId;
  const root = id ? await h.conversation(id, ctx) : await h.root(ctx);
  if (!root) fault("找不到会话记录，请重新打开工作区", 409);
  if (rewind === undefined && (id || !session.messages.length)) return root;
  const prefix = session.messages.slice(0, rewind ?? session.messages.length);
  const previous = prefix.at(-1);
  if (!previous) return h.createConversation(ownership, ctx);
  let checkpoint = previous.userOnly ? previous.userEntry : previous.answerEntry;
  if (!checkpoint) {
    // Older saved turns have no entry IDs. Match their successful question/answer pairs in order.
    const { entries } = await root.context(ctx);
    let matched = 0,
      lastQuestion;
    for (const entry of entries) {
      const model = entry.model?.[0];
      if (model?.role === "user")
        lastQuestion =
          typeof model.content === "string"
            ? model.content
            : model.content.find((x) => x.type === "text")?.text;
      if (
        model?.role !== "assistant" ||
        userInput(lastQuestion ?? "")?.q !== prefix[matched].q
      )
        continue;
      const answer = model.content
        .filter((x) => x.type === "text")
        .map((x) => x.text)
        .join("");
      if (answer !== prefix[matched].answer) continue;
      if (++matched === prefix.length) {
        checkpoint = entry.id;
        break;
      }
      lastQuestion = undefined;
    }
    if (!checkpoint) {
      // Imported/offline conversations may have no corresponding durable transcript.
      const recovered = await h.createConversation(ownership, ctx);
      await recovered.reset(
        "Earlier conversation: " +
          JSON.stringify(prefix.map(({ q, answer }) => ({ q, answer }))),
        ctx,
      );
      return recovered;
    }
  }
  return rewind === undefined ? root : root.fork(checkpoint, ownership, ctx);
}
