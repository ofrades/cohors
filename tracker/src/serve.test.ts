import { describe, expect, test } from "bun:test";
import { fromBoardPage } from "./serve";

const post = (headers: Record<string, string>) =>
  new Request("http://127.0.0.1:4100/api/task/ALP-1/comment", {
    method: "POST",
    headers,
  });

describe("board comment origin", () => {
  test("the board page's own POST is accepted", () => {
    expect(fromBoardPage(post({ host: "127.0.0.1:4100", origin: "http://127.0.0.1:4100" }))).toBe(true);
  });

  test("the board behind tailscale serve is accepted", () => {
    expect(
      fromBoardPage(
        post({
          host: "127.0.0.1:4100",
          "x-forwarded-host": "box.tail.ts.net",
          origin: "https://box.tail.ts.net",
        }),
      ),
    ).toBe(true);
  });

  test("a script without Origin is refused", () => {
    expect(fromBoardPage(post({ host: "127.0.0.1:4100" }))).toBe(false);
  });

  test("another site's Origin is refused", () => {
    expect(fromBoardPage(post({ host: "127.0.0.1:4100", origin: "http://evil.test" }))).toBe(false);
  });
});
