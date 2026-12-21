import { describe, expect, test } from "bun:test";
import { agentContext, commentIdentity } from "./identity";

const OWNER_ENV = { HOME: "/home/x", TERM: "xterm" };
const T3_AGENT_ENV = {
  AI_AGENT: "claude-code_2-1-325_agent",
  T3CODE_THREAD_ID: "a5fbfa7c-2ba9-4697-8c1d-0099b5251617",
};

describe("comment identity", () => {
  test("the owner's terminal keeps the owner defaults", () => {
    expect(agentContext(OWNER_ENV)).toBeNull();
    expect(commentIdentity({}, OWNER_ENV)).toEqual({
      kind: "user",
      author: "owner",
    });
  });

  test("an agent shell defaults to kind=agent and names its thread", () => {
    expect(commentIdentity({}, T3_AGENT_ENV)).toEqual({
      kind: "agent",
      author: "agent (claude-code_2-1-325_agent a5fbfa7c)",
    });
  });

  test("an agent keeps its own author name", () => {
    const id = commentIdentity(
      { kind: "agent", author: "ALP-75 worker (deepseek)" },
      T3_AGENT_ENV,
    );
    expect(id.author).toBe("ALP-75 worker (deepseek)");
    expect(id.kind).toBe("agent");
  });

  test("an agent shell is refused kind=user", () => {
    expect(() => commentIdentity({ kind: "user" }, T3_AGENT_ENV)).toThrow(
      /cannot post kind=user/,
    );
    expect(() => commentIdentity({ kind: "user" }, { CLAUDECODE: "1" })).toThrow();
  });

  test("any single host marker is enough", () => {
    for (const name of ["CLAUDECODE", "CODEX_THREAD_ID", "OPENCODE"]) {
      expect(commentIdentity({}, { [name]: "1" }).kind).toBe("agent");
    }
  });

  test("HOME_TASKS_OWNER=1 restores the owner defaults", () => {
    const env = { ...T3_AGENT_ENV, HOME_TASKS_OWNER: "1" };
    expect(commentIdentity({ kind: "user" }, env)).toEqual({
      kind: "user",
      author: "owner",
    });
  });

  test("an agent shell without a thread id names only the agent", () => {
    expect(commentIdentity({}, { CLAUDECODE: "1" }).author).toBe("agent (claudecode)");
  });

  test("blank markers do not count", () => {
    expect(agentContext({ AI_AGENT: "  ", CLAUDECODE: "" })).toBeNull();
  });

  test("an unknown kind is rejected everywhere", () => {
    expect(() => commentIdentity({ kind: "owner" }, OWNER_ENV)).toThrow(
      /Unknown comment kind/,
    );
  });
});
