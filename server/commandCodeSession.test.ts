import { describe, expect, it } from "vitest";
import {
  commandCodeSessionHeaders,
  extractCommandCodeSessionId,
  isCommandCodeEndpoint,
  resolveCommandCodeSessionId,
  validCommandCodeSessionId,
} from "./commandCodeSession";

describe("Command Code session headers", () => {
  it("detects Command Code endpoints", () => {
    expect(isCommandCodeEndpoint("https://api.commandcode.ai/provider/v1/chat/completions")).toBe(true);
    expect(isCommandCodeEndpoint("https://commandcode.ai/provider/v1/messages")).toBe(true);
    expect(isCommandCodeEndpoint("https://api.openai.com/v1/chat/completions")).toBe(false);
    expect(isCommandCodeEndpoint("not a url")).toBe(false);
  });

  it("accepts supported client session headers", () => {
    expect(extractCommandCodeSessionId({ "X-Claude-Code-Session-Id": "claude-session-1" })).toBe("claude-session-1");
    expect(extractCommandCodeSessionId({ "x-session-id": "opencode-2" })).toBe("opencode-2");
    expect(extractCommandCodeSessionId({ "CommandCode-Session-Id": "direct-3" })).toBe("direct-3");
    expect(extractCommandCodeSessionId({ "x-session-id": "bad\nvalue" })).toBeNull();
  });

  it("falls back to context session id or generates a UUID", () => {
    expect(resolveCommandCodeSessionId({ fallback: "stable-context-id" })).toBe("stable-context-id");
    const generated = resolveCommandCodeSessionId();
    expect(generated).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("validates printable ASCII and max length", () => {
    expect(validCommandCodeSessionId("abc 123")).toBe("abc 123");
    expect(validCommandCodeSessionId("x".repeat(257))).toBeNull();
    expect(validCommandCodeSessionId("")).toBeNull();
  });

  it("only adds the header for Command Code URLs", () => {
    expect(commandCodeSessionHeaders("https://api.commandcode.ai/provider/v1/chat/completions", { fallback: "s1" }))
      .toEqual({ "CommandCode-Session-Id": "s1" });
    expect(commandCodeSessionHeaders("https://api.openai.com/v1/chat/completions", { fallback: "s1" }))
      .toEqual({});
  });
});
