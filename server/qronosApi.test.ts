import { describe, expect, it } from "vitest";
import {
  buildQronosCurl,
  buildQronosJavaScript,
  buildQronosPython,
  QRONOS_API_BASE_URL,
  QRONOS_API_KEY_PLACEHOLDER,
} from "../shared/qronosApi";

describe("Qronos AI hosted API guidance", () => {
  it("uses the assigned hosted origin and placeholder key", () => {
    expect(QRONOS_API_BASE_URL).toBeTruthy();
    expect(buildQronosCurl()).toContain(`${QRONOS_API_BASE_URL}/v1/messages`);
    expect(buildQronosCurl()).toContain(`-H "x-api-key: ${QRONOS_API_KEY_PLACEHOLDER}"`);
    expect(QRONOS_API_KEY_PLACEHOLDER).toBe("qr_your_key");
  });

  it("can render a one-time new API key in the cURL guidance without requiring stored plaintext", () => {
    expect(buildQronosCurl("qr_newly_created_example")).toContain(
      '-H "x-api-key: qr_newly_created_example"',
    );
  });

  it("renders canonical Anthropic-compatible JavaScript and Python quick-starts with a safe placeholder by default", () => {
    const javaScript = buildQronosJavaScript();
    const python = buildQronosPython();

    expect(javaScript).toContain('import Anthropic from "@anthropic-ai/sdk"');
    expect(javaScript).toContain(`baseURL: "${QRONOS_API_BASE_URL}"`);
    expect(javaScript).toContain(`apiKey: "${QRONOS_API_KEY_PLACEHOLDER}"`);
    expect(python).toContain("import anthropic");
    expect(python).toContain(`base_url="${QRONOS_API_BASE_URL}"`);
    expect(python).toContain(`api_key="${QRONOS_API_KEY_PLACEHOLDER}"`);
  });

  it("can safely inject a newly created plaintext key into both SDK quick-starts", () => {
    const newKey = "qr_newly_created_example";

    expect(buildQronosJavaScript(newKey)).toContain(`apiKey: "${newKey}"`);
    expect(buildQronosPython(newKey)).toContain(`api_key="${newKey}"`);
  });
});
