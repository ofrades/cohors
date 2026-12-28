import { describe, expect, test } from "bun:test";

import {
  buildTriagePrompt,
  containsEmail,
  containsPhoneNumber,
  createAdapterFromEnv,
  DEFAULT_CLAUDE_MODEL,
  extractClaudeNoToolsText,
  extractPiNoToolsText,
  formatTriagedTitle,
  neutralizeTriageText,
  parseTriageOutput,
  sanitizeBlockText,
  sanitizeSingleLine,
  stripPageQuery,
} from "./triage";
import { mentionsCoordinator } from "./task-feed";

describe("parseTriageOutput strict schema", () => {
  test("accepts an exact valid 5-field JSON object", () => {
    const raw = JSON.stringify({
      kind: "error",
      page: "/section/page",
      summary: "Button does not respond on mobile.",
      urgency: "high",
      possible_duplicate_key: "PRJA-12",
    });
    const parsed = parseTriageOutput(raw, new Set(["PRJA-12"]));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toEqual({
      kind: "error",
      page: "/section/page",
      summary: "Button does not respond on mobile.",
      urgency: "high",
      possible_duplicate_key: "PRJA-12",
    });
  });

  test("rejects markdown fences, extra prose, extra keys, missing keys, bad enums", () => {
    const valid = {
      kind: "idea",
      page: "/",
      summary: "Add dark mode.",
      urgency: "low",
      possible_duplicate_key: null,
    };

    expect(parseTriageOutput("```json\n" + JSON.stringify(valid) + "\n```").ok).toBe(false);
    expect(parseTriageOutput("Sure! " + JSON.stringify(valid)).ok).toBe(false);
    expect(parseTriageOutput(JSON.stringify({ ...valid, status: "done" })).ok).toBe(false);
    expect(parseTriageOutput(JSON.stringify({ ...valid, command: "rm -rf /" })).ok).toBe(false);
    const { urgency: _, ...missing } = valid;
    expect(parseTriageOutput(JSON.stringify(missing)).ok).toBe(false);
    expect(parseTriageOutput(JSON.stringify({ ...valid, kind: "admin" })).ok).toBe(false);
    expect(parseTriageOutput(JSON.stringify({ ...valid, urgency: "critical" })).ok).toBe(false);
    expect(
      parseTriageOutput(JSON.stringify({ ...valid, possible_duplicate_key: "PRJA-1; ls" })).ok,
    ).toBe(false);
    expect(parseTriageOutput(JSON.stringify([valid])).ok).toBe(false);
    expect(
      parseTriageOutput(JSON.stringify({ ...valid, summary: "x".repeat(5000) })).ok,
    ).toBe(false);
  });

  test("drops non-existent duplicate keys when knownTaskKeys is supplied", () => {
    const raw = JSON.stringify({
      kind: "question",
      page: "/help",
      summary: "Question about navigation.",
      urgency: "normal",
      possible_duplicate_key: "PRJA-999",
    });
    const parsed = parseTriageOutput(raw, new Set(["PRJA-1", "PRJB-2"]));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.possible_duplicate_key).toBeNull();
    expect(parsed.droppedDuplicateKey).toBe("PRJA-999");
  });

  test("rejects terminal control chars, bidi overrides, emails, and phone numbers", () => {
    const base = {
      kind: "spam",
      page: "/home",
      summary: "Issue on 2026-12-28.",
      urgency: "low",
      possible_duplicate_key: null,
    };
    expect(parseTriageOutput(JSON.stringify(base)).ok).toBe(true);
    expect(parseTriageOutput(JSON.stringify({ ...base, summary: "hi\u001b[31mred" })).ok).toBe(false);
    expect(
      parseTriageOutput(
        JSON.stringify({ ...base, summary: "hi\u001b]8;;https://evil.example\u0007click" }),
      ).ok,
    ).toBe(false);
    expect(parseTriageOutput(JSON.stringify({ ...base, page: "/a\nb" })).ok).toBe(false);
    expect(parseTriageOutput(JSON.stringify({ ...base, summary: "spoof\u202eexe.txt" })).ok).toBe(
      false,
    );
    expect(
      parseTriageOutput(JSON.stringify({ ...base, summary: "Write to user@example.com" })).ok,
    ).toBe(false);
    expect(
      parseTriageOutput(JSON.stringify({ ...base, page: "/users/user@example.com" })).ok,
    ).toBe(false);
    expect(
      parseTriageOutput(JSON.stringify({ ...base, summary: "Call +1 555 010 9999" })).ok,
    ).toBe(false);
    expect(containsEmail("a@b.co")).toBe(true);
    expect(containsPhoneNumber("2026-12-28")).toBe(false);
    expect(containsPhoneNumber("+1 555 010 9999")).toBe(true);
  });

  test("neutralizes @coordinator, markdown links, images, and javascript: schemes", () => {
    const raw = JSON.stringify({
      kind: "other",
      page: "[home](https://evil.example)",
      summary: "Please @coordinator click [here](javascript:alert(1)) ![x](https://track.example/p)",
      urgency: "normal",
      possible_duplicate_key: null,
    });
    const parsed = parseTriageOutput(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(mentionsCoordinator(parsed.value.summary)).toBe(false);
    expect(parsed.value.summary).not.toContain("javascript:");
    expect(parsed.value.summary).not.toContain("https://track.example");
    expect(parsed.value.summary).not.toContain("](");
    expect(parsed.value.page).toBe("home");
    expect(neutralizeTriageText("@COORDINATOR")).toBe("(at)coordinator");
  });
});

describe("sanitization, titles, and prompt framing", () => {
  test("stripPageQuery removes query strings, fragments, emails, and phones", () => {
    expect(stripPageQuery("/play?email=person@example.com&token=secret#frag")).toBe("/play");
    expect(stripPageQuery("/contact/person@example.com/+15550109999")).toBe(
      "/contact/[email]/[phone]",
    );
    expect(stripPageQuery("?only=query")).toBe("/");
  });

  test("formatTriagedTitle produces a short neutralized title", () => {
    const title = formatTriagedTitle({
      kind: "error",
      page: "/play",
      summary: "Button @coordinator [x](https://evil.example) " + "a".repeat(120),
      urgency: "high",
      possible_duplicate_key: null,
    });
    expect(title.startsWith("[inbox] error: ")).toBe(true);
    expect(title.length).toBeLessThanOrEqual(90);
    expect(mentionsCoordinator(title)).toBe(false);
    expect(title).not.toContain("https://evil.example");
  });

  test("sanitizeBlockText strips ANSI CSI/OSC, C0 controls, and bidi overrides", () => {
    const dirty = "a\u001b[31mRED\u001b[0m\u001b]8;;http://evil\u0007link\u001b]8;;\u0007\u202e\u0000\nb";
    expect(sanitizeBlockText(dirty)).toBe("aREDlink\nb");
    expect(sanitizeSingleLine(dirty, 50)).toBe("aREDlink b");
  });

  test("buildTriagePrompt isolates untrusted input, strips page query, and forbids PII", () => {
    const p1 = buildTriagePrompt({
      app: "app_a",
      page: "/test?email=a@b.com",
      app_version: "1.0.0",
      language: "en",
      text: "hello",
    });
    const p2 = buildTriagePrompt({
      app: "app_a",
      page: "/test",
      app_version: "1.0.0",
      language: "en",
      text: "hello",
    });
    expect(p1.boundary).not.toBe(p2.boundary);
    expect(p1.system).toContain("NO tools");
    expect(p1.system).toContain("PRIVACY RULE");
    expect(p1.user).not.toContain("a@b.com");
    expect(p1.user).toContain(`<${p1.boundary}>`);
  });
});

describe("adapter selection and runtime no-tools verification", () => {
  test("createAdapterFromEnv defaults to claude-haiku-5-5 with no fallback", () => {
    const adapter = createAdapterFromEnv({});
    expect(adapter).not.toBeNull();
    expect(adapter?.name).toBe(`claude:${DEFAULT_CLAUDE_MODEL}`);
    expect(createAdapterFromEnv({ INBOX_TRIAGE_ADAPTER: "none" })).toBeNull();
    expect(() => createAdapterFromEnv({ INBOX_TRIAGE_ADAPTER: "bogus" })).toThrow(/Unknown/);
  });

  test("extractClaudeNoToolsText verifies tools=[], mcp_servers=[], zero tool use and subagents", () => {
    const ok = [
      JSON.stringify({
        type: "system",
        subtype: "init",
        model: "claude-haiku-5-5",
        tools: [],
        mcp_servers: [],
      }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: '{"kind":"other","page":"/","summary":"ok","urgency":"low","possible_duplicate_key":null}',
        usage: { server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 } },
        subagent_stats: { spawned: 0 },
      }),
    ].join("\n");
    expect(extractClaudeNoToolsText(ok)).toEqual({
      text: '{"kind":"other","page":"/","summary":"ok","urgency":"low","possible_duplicate_key":null}',
      model: "claude-haiku-5-5",
      toolsCount: 0,
      mcpServersCount: 0,
    });

    expect(() =>
      extractClaudeNoToolsText(
        JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "{}" }),
      ),
    ).toThrow(/missing system\/init/);

    expect(() =>
      extractClaudeNoToolsText(
        [
          JSON.stringify({ type: "system", subtype: "init", tools: ["Bash"], mcp_servers: [] }),
          JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "{}" }),
        ].join("\n"),
      ),
    ).toThrow(/advertised 1 tool/);

    expect(() =>
      extractClaudeNoToolsText(
        [
          JSON.stringify({ type: "system", subtype: "init", tools: [], mcp_servers: [{ name: "x" }] }),
          JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "{}" }),
        ].join("\n"),
      ),
    ).toThrow(/MCP server/);

    expect(() =>
      extractClaudeNoToolsText(
        [
          JSON.stringify({ type: "system", subtype: "init", tools: [], mcp_servers: [] }),
          JSON.stringify({
            type: "assistant",
            message: { content: [{ type: "tool_use", name: "Bash" }] },
          }),
          JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "{}" }),
        ].join("\n"),
      ),
    ).toThrow(/forbidden tool_use/);
  });

  test("extractPiNoToolsText rejects streams containing tool calls or tool executions", () => {
    expect(() =>
      extractPiNoToolsText(JSON.stringify({ type: "tool_execution_start", toolName: "bash" })),
    ).toThrow(/forbidden tool event/);
  });
});
