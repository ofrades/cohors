import { expect, test } from "bun:test";
import { ungroupedWorkflowThreads } from "./cohors-group";

test("only ungrouped workflow threads are picked", () => {
  expect(
    ungroupedWorkflowThreads([
      { threadId: "workflow:a", group: null },
      { threadId: "workflow:b", group: { id: "x" } },
      { threadId: "mcp:launch:dux" },
      { threadId: "workflow:c" },
    ]),
  ).toEqual(["workflow:a", "workflow:c"]);
});
