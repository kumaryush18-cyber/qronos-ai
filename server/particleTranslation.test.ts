import { describe, expect, it } from "vitest";
import {
  ParticleStreamTranslator,
  buildParticleResponsesBody,
  convertParticleMessagesToInput,
  convertParticleToolChoice,
  convertParticleTools,
  translateParticleResponseToOpenAi,
} from "./particleTranslation";

describe("Particle request translation", () => {
  it("converts system, user, assistant, tool call and tool result messages", () => {
    const converted = convertParticleMessagesToInput([
      { role: "system", content: "Identity policy" },
      { role: "user", content: "What time is it?" },
      { role: "assistant", content: "Let me check.", tool_calls: [
        { id: "call_1", type: "function", function: { name: "get_time", arguments: "{}" } },
      ] },
      { role: "tool", tool_call_id: "call_1", content: "12:00 UTC" },
      { role: "user", content: [{ type: "text", text: "Thanks" }] },
    ]);
    expect(converted.instructions).toBe("Identity policy");
    expect(converted.input).toHaveLength(5);
    expect(converted.input[0]).toEqual({
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "What time is it?" }],
    });
    expect(converted.input[1]).toEqual({
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "Let me check." }],
    });
    expect(converted.input[2]).toEqual({
      type: "function_call",
      call_id: "call_1",
      name: "get_time",
      arguments: "{}",
    });
    expect(converted.input[3]).toEqual({
      type: "function_call_output",
      call_id: "call_1",
      output: "12:00 UTC",
    });
  });

  it("converts image content to Responses input_image parts", () => {
    const converted = convertParticleMessagesToInput([
      { role: "user", content: [
        { type: "text", text: "Describe this" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      ] },
    ]);
    expect(converted.input[0]).toEqual({
      type: "message",
      role: "user",
      content: [
        { type: "input_text", text: "Describe this" },
        { type: "input_image", image_url: "data:image/png;base64,AAAA" },
      ],
    });
  });

  it("converts tools and tool choices to Responses format", () => {
    const tools = convertParticleTools([
      { type: "function", function: { name: "get_time", description: "Get time", parameters: { type: "object" } } },
    ]);
    expect(tools).toEqual([
      { type: "function", name: "get_time", description: "Get time", parameters: { type: "object" } },
    ]);
    expect(convertParticleToolChoice("auto")).toBe("auto");
    expect(convertParticleToolChoice({ type: "function", function: { name: "get_time" } })).toEqual({
      type: "function",
      name: "get_time",
    });
  });

  it("builds the Responses body with per-request turn id and stream flag", () => {
    const body = buildParticleResponsesBody(
      {
        messages: [{ role: "user", content: "Hello" }],
        tools: [{ type: "function", function: { name: "get_time", parameters: { type: "object" } } }],
        max_tokens: 999999,
        temperature: 0.2,
        stream: true,
      },
      "agentastic:particle",
      "turn-uuid",
    );
    expect(body.model).toBe("agentastic:particle");
    expect(body.stream).toBe(true);
    expect(body.max_output_tokens).toBe(16384);
    expect(body.temperature).toBe(0.2);
    expect(body.client_metadata).toEqual({ turn_id: "turn-uuid" });
    expect(Array.isArray(body.tools)).toBe(true);
  });
});

describe("Particle response translation", () => {
  it("translates a text response and usage to OpenAI chat completion format", () => {
    const translated = translateParticleResponseToOpenAi({
      id: "resp_123",
      status: "completed",
      model: "particle-ai/particle-1",
      output: [
        { type: "reasoning", id: "rs_1", summary: [] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "OK" }] },
      ],
      usage: {
        input_tokens: 87,
        output_tokens: 3,
        total_tokens: 90,
        input_tokens_details: { cached_tokens: 2 },
        output_tokens_details: { reasoning_tokens: 1 },
      },
    }, "particle-free");
    expect(translated.model).toBe("particle-free");
    expect(translated.object).toBe("chat.completion");
    const choices = translated.choices as Array<{ message: { content: string; tool_calls?: unknown[] }; finish_reason: string }>;
    expect(choices[0].message.content).toBe("OK");
    expect(choices[0].finish_reason).toBe("stop");
    const usage = translated.usage as Record<string, unknown>;
    expect(usage.prompt_tokens).toBe(87);
    expect(usage.completion_tokens).toBe(3);
    expect(usage.total_tokens).toBe(90);
  });

  it("translates function calls and maps finish_reason to tool_calls", () => {
    const translated = translateParticleResponseToOpenAi({
      id: "resp_tool",
      status: "completed",
      output: [
        { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_time", arguments: "{}" },
      ],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    });
    const choices = translated.choices as Array<{ message: { content: null; tool_calls: Array<Record<string, unknown>> }; finish_reason: string }>;
    expect(choices[0].finish_reason).toBe("tool_calls");
    expect(choices[0].message.content).toBeNull();
    expect(choices[0].message.tool_calls).toEqual([
      { id: "call_1", type: "function", function: { name: "get_time", arguments: "{}" } },
    ]);
  });

  it("throws on Agentastic error envelopes and empty output", () => {
    expect(() => translateParticleResponseToOpenAi({ error: { message: "bad token" } })).toThrow("bad token");
    expect(() => translateParticleResponseToOpenAi({ status: "completed", output: [] })).toThrow("no assistant output");
  });
});

describe("Particle stream translator", () => {
  const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

  it("translates text deltas, usage and completion", () => {
    const translator = new ParticleStreamTranslator("particle-free");
    const first = translator.pushChunk(
      sse({ type: "response.created", response: { id: "resp_1" } }) +
      sse({ type: "response.output_text.delta", delta: "O" }) +
      sse({ type: "response.output_text.delta", delta: "K" }) +
      sse({ type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 } } }),
    );
    const finishLines = translator.finish();
    const all = [...first, ...finishLines].join("");
    expect(all).toContain('"content":"O"');
    expect(all).toContain('"content":"K"');
    expect(all).toContain('"finish_reason":"stop"');
    expect(all).toContain("data: [DONE]");
  });

  it("translates streamed tool call arguments", () => {
    const translator = new ParticleStreamTranslator("particle-free");
    const lines = translator.pushChunk(
      sse({ type: "response.output_item.added", output_index: 0, item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_time" } }) +
      sse({ type: "response.function_call_arguments.delta", output_index: 0, delta: "{" }) +
      sse({ type: "response.function_call_arguments.delta", output_index: 0, delta: "}" }) +
      sse({ type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } } }),
    );
    const finishLines = translator.finish();
    const all = [...lines, ...finishLines].join("");
    expect(all).toContain('"name":"get_time"');
    expect(all).toContain('"arguments":"{"');
    expect(all).toContain('"arguments":"}"');
    expect(all).toContain('"finish_reason":"tool_calls"');
  });

  it("handles split network chunks and response.failed", () => {
    const translator = new ParticleStreamTranslator("particle-free");
    const payload = sse({ type: "response.output_text.delta", delta: "OK" }) +
      sse({ type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "OK" }] }], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
    const cut = Math.floor(payload.length / 2);
    const lines = [...translator.pushChunk(payload.slice(0, cut)), ...translator.pushChunk(payload.slice(cut)), ...translator.finish()].join("");
    expect(lines).toContain('"content":"OK"');

    const failing = new ParticleStreamTranslator("particle-free");
    expect(() => failing.pushChunk(sse({ type: "response.failed", response: { error: { message: "upstream exploded" } } }))).toThrow("upstream exploded");
  });

  it("throws if a stream ends with no output", () => {
    const translator = new ParticleStreamTranslator("particle-free");
    translator.pushChunk(`data: [DONE]\n\n`);
    expect(() => translator.finish()).toThrow("without assistant output");
  });
});
