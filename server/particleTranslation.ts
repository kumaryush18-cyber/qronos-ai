import { randomUUID } from "node:crypto";
import { extractParticleUpstreamError } from "./particleErrors";

type JsonObject = Record<string, unknown>;

const PARTICLE_MAX_OUTPUT_TOKENS = 16_384;

function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function extractParticleTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(part => {
      if (typeof part === "string") return part;
      if (!isObject(part)) return "";
      if (typeof part.text === "string") return part.text;
      if (typeof part.content === "string") return part.content;
      return "";
    })
    .filter(Boolean)
    .join("");
}

function contentToParticleParts(content: unknown, role: "user" | "assistant"): JsonObject[] {
  const textType = role === "assistant" ? "output_text" : "input_text";
  if (typeof content === "string") {
    return content ? [{ type: textType, text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const parts: JsonObject[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      if (part) parts.push({ type: textType, text: part });
      continue;
    }
    if (!isObject(part)) continue;
    const type = String(part.type || "");
    if (type === "text" || type === "input_text" || type === "output_text") {
      const text = stringValue(part.text);
      if (text) parts.push({ type: textType, text });
      continue;
    }
    if (role === "user" && (type === "image_url" || type === "input_image")) {
      const image = isObject(part.image_url) ? part.image_url : null;
      const url = stringValue(part.url) || stringValue(part.image_url) || stringValue(image?.url);
      if (url) {
        parts.push({
          type: "input_image",
          image_url: url,
          ...(typeof part.detail === "string" || typeof image?.detail === "string"
            ? { detail: stringValue(part.detail) || stringValue(image?.detail) || "auto" }
            : {}),
        });
      }
    }
  }
  return parts;
}

export function convertParticleMessagesToInput(messages: unknown): {
  input: JsonObject[];
  instructions: string;
} {
  const instructions: string[] = [];
  const input: JsonObject[] = [];
  if (!Array.isArray(messages)) return { input, instructions: "" };

  for (const rawMessage of messages) {
    if (!isObject(rawMessage)) continue;
    const role = String(rawMessage.role || "user").toLowerCase();
    if (role === "system" || role === "developer") {
      const text = extractParticleTextFromContent(rawMessage.content).trim();
      if (text) instructions.push(text);
      continue;
    }
    if (role === "tool" || role === "function") {
      const callId = stringValue(rawMessage.tool_call_id) || stringValue(rawMessage.call_id);
      if (!callId) continue;
      const output = typeof rawMessage.content === "string"
        ? rawMessage.content
        : extractParticleTextFromContent(rawMessage.content) || JSON.stringify(rawMessage.content ?? "");
      input.push({ type: "function_call_output", call_id: callId, output });
      continue;
    }
    if (role === "assistant") {
      const parts = contentToParticleParts(rawMessage.content, "assistant");
      if (parts.length) {
        input.push({ type: "message", role: "assistant", content: parts });
      }
      const toolCalls = Array.isArray(rawMessage.tool_calls) ? rawMessage.tool_calls : [];
      for (const toolCall of toolCalls) {
        if (!isObject(toolCall)) continue;
        const fn = isObject(toolCall.function) ? toolCall.function : toolCall;
        const name = stringValue(fn.name).trim();
        if (!name) continue;
        const rawArguments = fn.arguments;
        const args = typeof rawArguments === "string"
          ? rawArguments
          : JSON.stringify(rawArguments ?? {});
        input.push({
          type: "function_call",
          call_id: stringValue(toolCall.id) || `call_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
          name,
          arguments: args || "{}",
        });
      }
      continue;
    }
    const parts = contentToParticleParts(rawMessage.content, "user");
    if (parts.length) input.push({ type: "message", role: "user", content: parts });
  }
  return { input, instructions: instructions.join("\n\n") };
}

export function convertParticleTools(tools: unknown): JsonObject[] | undefined {
  if (!Array.isArray(tools)) return undefined;
  const converted: JsonObject[] = [];
  for (const candidate of tools) {
    if (!isObject(candidate)) continue;
    if (String(candidate.type || "function") !== "function") continue;
    const fn = isObject(candidate.function) ? candidate.function : candidate;
    const name = stringValue(fn.name).trim();
    if (!name) continue;
    const parameters = isObject(fn.parameters) ? fn.parameters : { type: "object", properties: {} };
    converted.push({
      type: "function",
      name,
      ...(typeof fn.description === "string" && fn.description.trim() ? { description: fn.description.trim() } : {}),
      parameters,
      ...(typeof fn.strict === "boolean" ? { strict: fn.strict } : {}),
    });
  }
  return converted.length ? converted : undefined;
}

export function convertParticleToolChoice(choice: unknown): unknown {
  if (typeof choice === "string") {
    return ["auto", "none", "required"].includes(choice) ? choice : undefined;
  }
  if (!isObject(choice)) return undefined;
  const fn = isObject(choice.function) ? choice.function : choice;
  const name = stringValue(fn.name).trim();
  if (!name) return undefined;
  return { type: "function", name };
}

export function buildParticleResponsesBody(
  input: {
    messages?: unknown;
    tools?: unknown;
    tool_choice?: unknown;
    max_tokens?: unknown;
    max_completion_tokens?: unknown;
    temperature?: unknown;
    stream?: unknown;
  },
  upstreamModel: string,
  turnId: string,
): JsonObject {
  const { input: responseInput, instructions } = convertParticleMessagesToInput(input.messages);
  if (!responseInput.length) throw new Error("No supported messages were found for Particle 1.");
  const tools = convertParticleTools(input.tools);
  const toolChoice = convertParticleToolChoice(input.tool_choice);
  const rawMax = typeof input.max_tokens === "number" && Number.isFinite(input.max_tokens)
    ? input.max_tokens
    : typeof input.max_completion_tokens === "number" && Number.isFinite(input.max_completion_tokens)
      ? input.max_completion_tokens
      : null;
  const maxOutputTokens = rawMax !== null && rawMax > 0
    ? Math.min(PARTICLE_MAX_OUTPUT_TOKENS, Math.trunc(rawMax))
    : null;
  const temperature = typeof input.temperature === "number" && Number.isFinite(input.temperature) && input.temperature >= 0 && input.temperature <= 2
    ? input.temperature
    : null;
  return {
    model: upstreamModel,
    input: responseInput,
    ...(instructions ? { instructions } : {}),
    ...(maxOutputTokens !== null ? { max_output_tokens: maxOutputTokens } : {}),
    ...(temperature !== null ? { temperature } : {}),
    ...(tools ? { tools } : {}),
    ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
    ...(input.stream ? { stream: true } : {}),
    client_metadata: { turn_id: turnId },
  };
}

export function extractParticleUsage(usage: unknown): JsonObject | undefined {
  if (!isObject(usage)) return undefined;
  const prompt = Number(usage.input_tokens ?? usage.prompt_tokens ?? 0);
  const completion = Number(usage.output_tokens ?? usage.completion_tokens ?? 0);
  const total = Number(usage.total_tokens ?? (prompt + completion));
  const inputDetails = isObject(usage.input_tokens_details) ? usage.input_tokens_details : {};
  const outputDetails = isObject(usage.output_tokens_details) ? usage.output_tokens_details : {};
  const cached = Number(inputDetails.cached_tokens ?? usage.cached_tokens ?? 0);
  const reasoning = Number(outputDetails.reasoning_tokens ?? usage.reasoning_tokens ?? 0);
  return {
    prompt_tokens: Number.isFinite(prompt) ? Math.max(0, Math.trunc(prompt)) : 0,
    completion_tokens: Number.isFinite(completion) ? Math.max(0, Math.trunc(completion)) : 0,
    total_tokens: Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0,
    ...(cached > 0 ? { prompt_tokens_details: { cached_tokens: Math.trunc(cached) } } : {}),
    ...(reasoning > 0 ? { completion_tokens_details: { reasoning_tokens: Math.trunc(reasoning) } } : {}),
  };
}

function extractParticleOutput(payload: JsonObject): { text: string; toolCalls: JsonObject[] } {
  const textParts: string[] = [];
  const toolCalls: JsonObject[] = [];
  const output = Array.isArray(payload.output) ? payload.output : [];
  for (const item of output) {
    if (!isObject(item)) continue;
    if (item.type === "message" && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (!isObject(part)) continue;
        if (part.type === "output_text" && typeof part.text === "string") textParts.push(part.text);
        if (part.type === "refusal" && typeof part.refusal === "string") textParts.push(part.refusal);
      }
    }
    if (item.type === "function_call") {
      const name = stringValue(item.name).trim();
      if (!name) continue;
      const rawArguments = item.arguments;
      const args = typeof rawArguments === "string" ? rawArguments : JSON.stringify(rawArguments ?? {});
      toolCalls.push({
        id: stringValue(item.call_id) || stringValue(item.id) || `call_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
        type: "function",
        function: { name, arguments: args || "{}" },
      });
    }
  }
  return { text: textParts.join(""), toolCalls };
}

export function translateParticleResponseToOpenAi(payload: unknown, model = "particle-free"): JsonObject {
  if (!isObject(payload)) throw new Error("Agentastic returned an invalid response body.");
  if (payload.error) {
    throw new Error(extractParticleUpstreamError(502, JSON.stringify(payload)));
  }
  const status = stringValue(payload.status);
  if (status === "failed" || status === "error") {
    throw new Error(extractParticleUpstreamError(502, JSON.stringify(payload)));
  }
  const { text, toolCalls } = extractParticleOutput(payload);
  if (!text.trim() && toolCalls.length === 0) {
    throw new Error("Agentastic returned no assistant output.");
  }
  const incompleteReason = isObject(payload.incomplete_details)
    ? stringValue(payload.incomplete_details.reason)
    : "";
  const finishReason = toolCalls.length > 0
    ? "tool_calls"
    : status === "incomplete" || /max_output_tokens|max_tokens|length/i.test(incompleteReason)
      ? "length"
      : "stop";
  const usage = extractParticleUsage(payload.usage);
  const rawId = stringValue(payload.id);
  return {
    id: rawId ? (rawId.startsWith("chatcmpl-") ? rawId : `chatcmpl-${rawId}`) : `chatcmpl-${randomUUID().replaceAll("-", "")}`,
    object: "chat.completion",
    created: typeof payload.created_at === "number" ? Math.trunc(payload.created_at) : Math.floor(Date.now() / 1_000),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: text.trim() ? text : null,
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: finishReason,
      },
    ],
    ...(usage ? { usage } : {}),
  };
}

type ParticleToolState = {
  outputIndex: number | null;
  toolIndex: number;
  id: string;
  name: string;
  argsSent: boolean;
};

function encodeSseChunk(chunk: JsonObject): string {
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

/** Translates Agentastic Responses SSE events into OpenAI chat-completion stream chunks. */
export class ParticleStreamTranslator {
  private readonly id = `chatcmpl-${randomUUID().replaceAll("-", "")}`;
  private readonly created = Math.floor(Date.now() / 1_000);
  private buffer = "";
  private roleSent = false;
  private textSeen = false;
  private sawCompleted = false;
  private sawDone = false;
  private finishReason = "stop";
  private usage: JsonObject | undefined;
  private readonly toolsByOutputIndex = new Map<number, ParticleToolState>();
  private readonly toolsByItemId = new Map<string, ParticleToolState>();
  private readonly toolsByIndex = new Map<number, ParticleToolState>();
  private nextToolIndex = 0;

  constructor(private readonly model = "particle-free") {}

  usageSnapshot(): JsonObject | undefined {
    return this.usage;
  }

  private chunk(delta: JsonObject, finishReason: string | null = null, usage?: JsonObject): string {
    return encodeSseChunk({
      id: this.id,
      object: "chat.completion.chunk",
      created: this.created,
      model: this.model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage ? { usage } : {}),
    });
  }

  private ensureRole(lines: string[]): void {
    if (this.roleSent) return;
    this.roleSent = true;
    lines.push(this.chunk({ role: "assistant", content: "" }));
  }

  private registerTool(item: JsonObject, outputIndex: number | null, lines: string[]): ParticleToolState | null {
    const name = stringValue(item.name).trim();
    if (!name) return null;
    const id = stringValue(item.call_id) || stringValue(item.id) || `call_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const itemId = stringValue(item.id);
    if (itemId && this.toolsByItemId.has(itemId)) return this.toolsByItemId.get(itemId)!;
    if (outputIndex !== null && this.toolsByOutputIndex.has(outputIndex)) return this.toolsByOutputIndex.get(outputIndex)!;
    const state: ParticleToolState = {
      outputIndex,
      toolIndex: this.nextToolIndex++,
      id,
      name,
      argsSent: false,
    };
    if (outputIndex !== null) this.toolsByOutputIndex.set(outputIndex, state);
    if (itemId) this.toolsByItemId.set(itemId, state);
    this.toolsByIndex.set(state.toolIndex, state);
    this.ensureRole(lines);
    lines.push(this.chunk({
      tool_calls: [{ index: state.toolIndex, id: state.id, type: "function", function: { name: state.name, arguments: "" } }],
    }));
    return state;
  }

  private findTool(event: JsonObject): ParticleToolState | undefined {
    const itemId = stringValue(event.item_id);
    if (itemId && this.toolsByItemId.has(itemId)) return this.toolsByItemId.get(itemId);
    const outputIndex = typeof event.output_index === "number" ? event.output_index : null;
    if (outputIndex !== null && this.toolsByOutputIndex.has(outputIndex)) return this.toolsByOutputIndex.get(outputIndex);
    return undefined;
  }

  private emitArguments(state: ParticleToolState, args: string, lines: string[]): void {
    if (!args) return;
    state.argsSent = true;
    lines.push(this.chunk({ tool_calls: [{ index: state.toolIndex, function: { arguments: args } }] }));
  }

  private processEvent(event: JsonObject, lines: string[]): void {
    const type = stringValue(event.type);
    if (type === "error" || (event.error && !event.response)) {
      throw new Error(extractParticleUpstreamError(502, JSON.stringify(event)));
    }
    if (type === "response.created" || type === "response.in_progress") {
      this.ensureRole(lines);
      return;
    }
    if (type === "response.failed") {
      throw new Error(extractParticleUpstreamError(502, JSON.stringify(event)));
    }
    if (type === "response.output_item.added") {
      const item = isObject(event.item) ? event.item : null;
      if (item?.type === "function_call") {
        const outputIndex = typeof event.output_index === "number" ? event.output_index : null;
        this.registerTool(item, outputIndex, lines);
      }
      return;
    }
    if (type === "response.function_call_arguments.delta") {
      const state = this.findTool(event);
      if (state) this.emitArguments(state, stringValue(event.delta), lines);
      return;
    }
    if (type === "response.function_call_arguments.done") {
      const state = this.findTool(event);
      if (state && !state.argsSent) this.emitArguments(state, stringValue(event.arguments), lines);
      return;
    }
    if (type === "response.output_text.delta") {
      const delta = stringValue(event.delta);
      if (!delta) return;
      this.ensureRole(lines);
      this.textSeen = true;
      lines.push(this.chunk({ content: delta }));
      return;
    }
    if (type === "response.completed" || type === "response.incomplete") {
      this.sawCompleted = true;
      const response = isObject(event.response) ? event.response : {};
      if (response.error) {
        throw new Error(extractParticleUpstreamError(502, JSON.stringify(response)));
      }
      const usage = extractParticleUsage(response.usage);
      if (usage) this.usage = usage;
      const { text, toolCalls } = extractParticleOutput(response);
      if (!this.textSeen && text.trim()) {
        this.ensureRole(lines);
        this.textSeen = true;
        lines.push(this.chunk({ content: text }));
      }
      if (this.toolsByIndex.size === 0 && toolCalls.length > 0) {
        const output = Array.isArray(response.output) ? response.output : [];
        let outputIndex = 0;
        for (const item of output) {
          if (isObject(item) && item.type === "function_call") {
            const state = this.registerTool(item, outputIndex, lines);
            if (state) {
              const rawArgs = item.arguments;
              this.emitArguments(state, typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {}), lines);
            }
          }
          outputIndex += 1;
        }
      }
      const responseStatus = stringValue(response.status);
      const incompleteReason = isObject(response.incomplete_details)
        ? stringValue(response.incomplete_details.reason)
        : "";
      if (this.toolsByIndex.size > 0) this.finishReason = "tool_calls";
      else if (responseStatus === "incomplete" || /max_output_tokens|max_tokens|length/i.test(incompleteReason)) this.finishReason = "length";
      else this.finishReason = "stop";
    }
  }

  pushChunk(value: string): string[] {
    if (!value) return [];
    this.buffer += value;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    return this.processLines(lines);
  }

  private processLines(lines: string[]): string[] {
    const emitted: string[] = [];
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === "[DONE]") {
        this.sawDone = true;
        continue;
      }
      let event: unknown;
      try { event = JSON.parse(data); } catch { continue; }
      if (!isObject(event)) continue;
      this.processEvent(event, emitted);
    }
    return emitted;
  }

  finish(): string[] {
    const emitted: string[] = [];
    if (this.buffer.trim()) {
      emitted.push(...this.processLines([this.buffer.trim()]));
      this.buffer = "";
    }
    if (!this.sawCompleted && !this.sawDone) {
      throw new Error("Agentastic stream ended before the completion event.");
    }
    if (!this.textSeen && this.toolsByIndex.size === 0) {
      throw new Error("Agentastic stream finished without assistant output.");
    }
    this.ensureRole(emitted);
    const finishReason = this.toolsByIndex.size > 0 ? "tool_calls" : this.finishReason;
    emitted.push(this.chunk({}, finishReason, this.usage));
    emitted.push("data: [DONE]\n\n");
    return emitted;
  }
}
