// The agent loop: call Claude, run any tool_use blocks, send tool_result back, repeat until
// Claude gives a final answer or the iteration cap is reached.
const { MAX_AGENT_ITERATIONS, MAX_HISTORY_MESSAGES, FALLBACK_REPLY } = require("./chat.constants");

const textOf = (content = []) =>
  content.filter((block) => block.type === "text").map((block) => block.text).join("\n").trim();

// Keep only the fields the API accepts back, so stored SDK objects can be replayed safely.
const cleanAssistantContent = (content = []) =>
  content.map((block) => {
    if (block.type === "text") return { type: "text", text: block.text };
    if (block.type === "tool_use") {
      const kept = { type: "tool_use", id: block.id, name: block.name, input: block.input || {} };
      // Gemini needs its thought signature echoed back with the call; other providers ignore it.
      if (block.thoughtSignature) kept.thoughtSignature = block.thoughtSignature;
      return kept;
    }
    return null;
  }).filter(Boolean);

// History must start with a plain user message, so a cut never splits a tool_use/tool_result pair.
const trimHistory = (messages) => {
  const recent = messages.slice(-MAX_HISTORY_MESSAGES);
  const start = recent.findIndex((m) => m.role === "user" && typeof m.content === "string");
  return start === -1 ? [] : recent.slice(start);
};

const createChatEngine = ({ provider, systemPrompt, tools, store, maxIterations = MAX_AGENT_ITERATIONS }) => {
  const system = [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }];

  // Handles one customer message. Throws if the Anthropic call fails; the caller then sends
  // the friendly fallback and nothing from this turn is saved.
  const handleMessage = async ({ conversation, text, ctx }) => {
    ctx.turn = await store.incrementTurn(conversation);
    const history = trimHistory(await store.loadHistory(conversation.Id, MAX_HISTORY_MESSAGES));
    const userMessage = { role: "user", content: text };
    const messages = [...history, userMessage];
    const newMessages = [userMessage];
    let reply = "";

    for (let step = 0; step < maxIterations; step += 1) {
      const toolDefs = tools.definitionsFor(ctx);
      if (toolDefs.length) toolDefs[toolDefs.length - 1].cache_control = { type: "ephemeral" };

      const response = await provider.run({ system, tools: toolDefs, messages });

      const assistant = { role: "assistant", content: cleanAssistantContent(response.content) };
      messages.push(assistant);
      newMessages.push(assistant);

      if (response.stop_reason !== "tool_use") {
        reply = textOf(response.content);
        break;
      }

      const results = [];
      for (const block of response.content) {
        if (block.type !== "tool_use") continue;
        const output = await tools.run(block.name, block.input, ctx);
        results.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: JSON.stringify(output).slice(0, 8000),
          is_error: output.ok === false,
        });
      }
      const resultMessage = { role: "user", content: results };
      messages.push(resultMessage);
      newMessages.push(resultMessage);
    }

    if (!reply) {
      // Iteration cap reached without a final answer: close the turn cleanly.
      reply = FALLBACK_REPLY;
      const closing = { role: "assistant", content: [{ type: "text", text: reply }] };
      newMessages.push(closing);
    }

    // Cards are saved with the final assistant message only; they are never sent back to Claude.
    const persisted = newMessages.slice();
    const last = persisted[persisted.length - 1];
    if (last && last.role === "assistant" && ctx.cards.length) {
      persisted[persisted.length - 1] = { ...last, cards: ctx.cards };
    }
    await store.appendMessages(conversation.Id, persisted);
    return { reply, cards: ctx.cards, handoff: Boolean(ctx.handoff), turn: ctx.turn };
  };

  return { handleMessage };
};

module.exports = { createChatEngine, trimHistory, textOf, cleanAssistantContent };
