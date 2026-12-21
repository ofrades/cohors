import { groupWorkflowThreads } from "./cohors-group";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { postComment, sendToCoordinator } from "./coordinator";
import { loadConfig, saveConfig, MODEL_ROLES, type CohorsConfig, type ModelRole } from "./config";
import { getDataDir, Store, withWriteLock } from "./data";
import { requestOnboarding } from "./onboarding";
import { parseSnapshot } from "./routing";
import {
  buildOverview,
  loadThreads,
  readThreadSources,
  TRACKER_DIR,
  type ThreadSourceResult,
} from "./overview";
import type { TaskStatus } from "./types";

const BOARD_HTML = readFileSync(join(import.meta.dir, "board.html"), "utf8");

/**
 * The board's comment form posts the owner's words (`kind=user`). A browser
 * sends `Origin` on every POST; a script calling the endpoint directly does
 * not, so requiring a same-host `Origin` keeps an agent's `curl` from being
 * delivered as the owner. This guards against accidents, not a determined
 * caller on this machine.
 */
export function fromBoardPage(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  // Behind `tailscale serve` the public host may arrive as Host or as
  // X-Forwarded-Host, depending on how the proxy rewrites the request.
  const hosts = [
    request.headers.get("host"),
    request.headers.get("x-forwarded-host"),
  ].filter((value): value is string => Boolean(value));
  try {
    return hosts.includes(new URL(origin).host);
  } catch {
    return false;
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function load(): Store {
  return Store.load(getDataDir());
}

function mutate<T>(callback: (store: Store) => T): T {
  const directory = getDataDir();
  return withWriteLock(directory, () => {
    const store = Store.load(directory);
    const result = callback(store);
    store.save();
    return result;
  });
}

// Thread state comes from `t3`, about a second per call; cache it briefly so
// the board's 30-second refresh and quick clicks do not pile up processes.
const THREAD_TTL_MS = 10_000;
let threadCache: { at: number; value: Promise<ThreadSourceResult> } | null = null;

function cachedThreads(): Promise<ThreadSourceResult> {
  if (!threadCache || Date.now() - threadCache.at > THREAD_TTL_MS) {
    threadCache = {
      at: Date.now(),
      value: loadThreads(readThreadSources(TRACKER_DIR)),
    };
  }
  return threadCache.value;
}

async function boardData(project?: string) {
  const store = load();
  const projects = store.projects().map((item) => ({
    prefix: item.prefix,
    name: item.name,
    color: item.color,
  }));
  const all =
    !project ||
    project === "all" ||
    !projects.some((item) => item.prefix === project);
  const selected = all ? "all" : project!;
  const tasks = store.listTasks(
    all ? { limit: 500 } : { project: selected, limit: 500 },
  );
  const counts = store.counts();
  const overview = buildOverview(
    store.listTasks({ all: true }),
    await cachedThreads(),
    {
      project: all ? undefined : selected,
      comments: store.pendingOwnerComments(),
      handoffs: store.pendingHandoffNotices(),
    },
  );
  return {
    projects,
    project: selected,
    tasks,
    counts: all ? counts.total : (counts.projects[selected] ?? counts.total),
    project_counts: counts.projects,
    total: counts.total,
    overview,
    generated_at: new Date().toISOString(),
  };
}

function tailscaleDnsName(): string | null {
  const result = Bun.spawnSync(["tailscale", "status", "--json"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) return null;
  try {
    const data = JSON.parse(result.stdout.toString()) as {
      Self?: { DNSName?: string };
    };
    const name = data.Self?.DNSName;
    return typeof name === "string" ? name.replace(/\.$/, "") : null;
  } catch {
    return null;
  }
}

function enableTailscaleServe(port: number): string | null {
  const result = Bun.spawnSync(
    ["tailscale", "serve", "--bg", String(port)],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (result.exitCode !== 0) {
    console.error(
      `tailscale serve failed: ${result.stderr.toString().trim() || "unknown error"}`,
    );
    console.error(`Try: sudo tailscale serve --bg ${port}`);
    return null;
  }
  const name = tailscaleDnsName();
  return name ? `https://${name}/` : null;
}

export async function startServer(options: {
  port: number;
  open: boolean;
  tailscale?: boolean;
}): Promise<void> {
  // Keep workflow threads visible in the rex's sidebar (HOM-16).
  const regroup = () =>
    groupWorkflowThreads().then((result) => {
      if (result.grouped.length > 0) console.log(`grouped into Cohors: ${result.grouped.join(", ")}`);
      if (result.error) console.error(`cohors grouping: ${result.error}`);
    });
  void regroup();
  setInterval(() => void regroup(), 30_000);

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port,
    async fetch(request) {
      const url = new URL(request.url);
      try {
        if (url.pathname === "/" || url.pathname === "/index.html") {
          return new Response(BOARD_HTML, {
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        if (url.pathname === "/api/health") {
          return json({ ok: true, service: "home-tasks" });
        }
        if (url.pathname === "/api/config" && request.method === "GET") {
          return json(loadConfig(getDataDir()));
        }
        if (url.pathname === "/api/config" && request.method === "PUT") {
          if (!fromBoardPage(request)) {
            return json({ error: "Config changes must come from the board page." }, 403);
          }
          const body = (await request.json()) as Partial<CohorsConfig>;
          return json(saveConfig(getDataDir(), body));
        }
        if (url.pathname === "/api/capabilities" && request.method === "GET") {
          // The capabilities snapshot saved by the dux session after calling
          // orchestrator_capabilities. Drives the Settings model dropdowns.
          const path = join(getDataDir(), "capabilities.json");
          try {
            return json(parseSnapshot(JSON.parse(readFileSync(path, "utf8"))));
          } catch {
            return json({ providers: [], savedAt: null });
          }
        }
        if (url.pathname === "/api/onboarding/retrigger" && request.method === "POST") {
          if (!fromBoardPage(request)) {
            return json({ error: "Onboarding requests must come from the board page." }, 403);
          }
          const body = (await request.json()) as { role?: string };
          const role = body.role;
          if (role !== undefined && !MODEL_ROLES.includes(role as ModelRole)) {
            return json({ error: `unknown role: ${role}` }, 400);
          }
          const scope = role ?? "global";
          const directory = getDataDir();
          // Durable first: the board server is not a provider thread run,
          // so direct T3 sends are unreliable (parent_not_active). The
          // dux picks queued requests up at session start / catch-up.
          const queue = requestOnboarding(directory, {
            scope,
            source: "board-settings",
          });
          // Best-effort wake: if the coordinator is reachable, nudge it.
          const sent = await sendToCoordinator(
            directory,
            `[cohors board] Rex requested model onboarding retrigger for ${scope}. ` +
              `Start the onboarding interview for ${scope} per cos/roles/dux/SKILL.md.`,
          );
          const delivered = "to" in sent;
          return json({
            ok: true,
            queued: true,
            delivered,
            pending: queue.length,
            note: delivered
              ? undefined
              : "Queued durably — the dux will pick it up at next session start or catch-up.",
          });
        }
        if (url.pathname === "/api/board") {
          return json(await boardData(url.searchParams.get("project") ?? undefined));
        }
        if (url.pathname === "/api/projects" && request.method === "POST") {
          const body = (await request.json()) as {
            name?: string;
            prefix?: string;
            color?: string;
          };
          if (!body.name || !body.prefix) {
            return json({ error: "name and prefix are required" }, 400);
          }
          return json(
            mutate((store) =>
              store.createProject({
                name: body.name!,
                prefix: body.prefix!,
                color: body.color,
              }),
            ),
            201,
          );
        }
        if (
          url.pathname.startsWith("/api/projects/") &&
          request.method === "DELETE"
        ) {
          const prefix = decodeURIComponent(
            url.pathname.slice("/api/projects/".length),
          );
          if (!prefix) return json({ error: "project prefix required" }, 400);
          return json(mutate((store) => store.deleteProject(prefix)));
        }
        if (url.pathname === "/api/tasks" && request.method === "POST") {
          const body = (await request.json()) as {
            project?: string;
            title?: string;
            description?: string;
            priority?: string;
          };
          if (!body.project || !body.title) {
            return json({ error: "project and title are required" }, 400);
          }
          const task = mutate((store) =>
            store.createTask({
              project: body.project!,
              title: body.title!,
              description: body.description ?? "",
              priority: (body.priority as any) ?? "none",
              status: "backlog",
            }),
          );
          return json(task, 201);
        }
        if (url.pathname.startsWith("/api/task/")) {
          const rest = decodeURIComponent(
            url.pathname.slice("/api/task/".length),
          );
          const [key, action] = rest.split("/");
          if (!key) return json({ error: "task key required" }, 400);
          if (request.method === "GET" && !action) {
            return json(load().showTask(key));
          }
          if (request.method === "POST" && action === "comment") {
            if (!fromBoardPage(request)) {
              return json(
                {
                  error:
                    "Owner comments are posted from the board page. Agents " +
                    "use `home-tasks comment KEY --kind agent`.",
                },
                403,
              );
            }
            const body = (await request.json()) as {
              body?: string;
              author?: string;
            };
            if (!body.body?.trim()) return json({ error: "body required" }, 400);
            const { comment } = await postComment(getDataDir(), key, {
              body: body.body!,
              author: body.author || process.env.USER || "owner",
              kind: "user",
            });
            return json(comment, 201);
          }
          if (request.method === "POST" && action === "status") {
            const body = (await request.json()) as { status?: TaskStatus };
            if (!body.status) return json({ error: "status required" }, 400);
            return json(
              mutate((store) => store.updateTask(key, { status: body.status })),
            );
          }
          return json({ error: "not found" }, 404);
        }
        return json({ error: "not found" }, 404);
      } catch (error) {
        return json(
          { error: error instanceof Error ? error.message : String(error) },
          400,
        );
      }
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  console.log(`home-tasks board: ${url}`);
  let tailnetUrl: string | null = null;
  if (options.tailscale) {
    tailnetUrl = enableTailscaleServe(server.port);
    if (tailnetUrl) console.log(`tailnet board:  ${tailnetUrl}`);
  }
  if (options.open) {
    Bun.spawn(["xdg-open", tailnetUrl ?? url], {
      stdout: "ignore",
      stderr: "ignore",
    });
  }
}
