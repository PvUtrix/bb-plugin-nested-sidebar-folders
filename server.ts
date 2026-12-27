// bb-plugin-simple-sidebar-folders — backend.
//
// Owns one thing: the list of folders and which projects each one holds. The
// sidebar layout itself is all frontend (app.tsx). Folders live in plugin kv
// storage on the BB server, so every client sees the same folders; which
// folders are folded is per client and never reaches the server.
import { randomUUID } from "node:crypto";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { askText, buildWorkMap, DAY_MS, type WorkGroup, type WorkRow, type WorkThread } from "./lib/work-map.ts";

const folderSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Member project ids. A project is in at most one folder. */
  projectIds: z.array(z.string()),
  parentId: z.string().nullable().default(null),
  threadIds: z.array(z.string()).default([]),
  /** Words that bring an unfiled thread into this folder's view. */
  words: z.array(z.string()).default([]),
});
export type Folder = z.infer<typeof folderSchema>;

const nameSchema = z.string().trim().min(1).max(80);
const wordsSchema = z.array(z.string().trim().min(2).max(60)).max(60);
const viewSchema = z.enum(["folders", "recent", "projects", "sections"]);
export type SidebarView = z.infer<typeof viewSchema>;

const threadPositionSchema = z.object({
  anchorId: z.string(),
  side: z.enum(["before", "after"]),
});

const indexedThreadSchema = z.object({
  id: z.string(),
  title: z.string(),
  ask: z.string(),
  projectId: z.string(),
  originPluginId: z.string().nullable(),
  parentThreadId: z.string().nullable(),
  sourceThreadId: z.string().nullable(),
  createdAt: z.number(),
  activeAt: z.number(),
  isArchived: z.boolean(),
  isHot: z.boolean(),
});

const gistSchema = z.object({ ask: z.string(), reply: z.string() });

export const rpcContract = defineRpcContract({
  /** Archived threads, which the sidebar does not hold, so lines of work stay whole. */
  archived_index: {
    input: z.null(),
    output: z.object({ threads: z.array(indexedThreadSchema) }),
  },
  /** What each thread set out to do and its latest reply, shortened. */
  thread_gists: {
    input: z.object({ ids: z.array(z.string()).max(40) }),
    output: z.object({ gists: z.record(z.string(), gistSchema) }),
  },
  folder_words: {
    input: z.object({ id: z.string(), words: wordsSchema }),
    output: z.object({ ok: z.boolean() }),
  },
  view_set: {
    input: z.object({ view: viewSchema }),
    output: z.object({ ok: z.boolean() }),
  },
  folders_list: {
    input: z.null(),
    output: z.object({ folders: z.array(folderSchema) }),
  },
  folder_create: {
    input: z.object({
      name: nameSchema,
      parentId: z.string().nullable().optional(),
      threadId: z.string().optional(),
    }),
    output: folderSchema,
  },
  folder_rename: {
    input: z.object({ id: z.string(), name: nameSchema }),
    output: z.object({ ok: z.boolean() }),
  },
  folder_delete: {
    input: z.object({ id: z.string() }),
    output: z.object({ ok: z.boolean() }),
  },
  folder_move: {
    input: z.object({ id: z.string(), direction: z.enum(["up", "down"]) }),
    output: z.object({ ok: z.boolean() }),
  },
  folder_reparent: {
    input: z.object({ id: z.string(), parentId: z.string().nullable() }),
    output: z.object({ ok: z.boolean() }),
  },
  thread_assign: {
    input: z.object({
      threadId: z.string(),
      folderId: z.string().nullable(),
      position: threadPositionSchema.optional(),
    }),
    output: z.object({ ok: z.boolean() }),
  },
  project_assign: {
    input: z.object({ projectId: z.string(), folderId: z.string().nullable() }),
    output: z.object({ ok: z.boolean() }),
  },
});

/** Realtime channel app.tsx refetches on. Empty payload: always re-read. */
export const FOLDERS_CHANGED = "folders-changed";
export const ARCHIVE_CHANGED = "archive-changed";
const KV_KEY = "folders";

export default async function plugin(bb: BbPluginApi) {
  bb.settings.define({
    suggestFolders: {
      type: "boolean",
      label: "Suggest folders",
      description: "Show a suggested destination at the top of Move to folder.",
      default: true,
    },
  });

  async function read(): Promise<Folder[]> {
    const parsed = z.array(folderSchema).safeParse(await bb.storage.kv.get(KV_KEY));
    return parsed.success ? parsed.data : [];
  }
  async function write(folders: Folder[]): Promise<void> {
    await bb.storage.kv.set(KV_KEY, folders);
    bb.realtime.publish(FOLDERS_CHANGED, {});
  }

  async function create(name: string, parentId: string | null = null, threadId?: string): Promise<Folder> {
    const folders = await read();
    if (parentId !== null && !folders.some((folder) => folder.id === parentId)) {
      throw new Error("Parent folder no longer exists.");
    }
    const folder: Folder = { id: randomUUID().slice(0, 8), name, projectIds: [], parentId, threadIds: [], words: [] };
    if (threadId !== undefined) {
      for (const existing of folders) {
        existing.threadIds = existing.threadIds.filter((id) => id !== threadId);
      }
      folder.threadIds.push(threadId);
    }
    await write([...folders, folder]);
    return folder;
  }
  async function rename(id: string, name: string): Promise<boolean> {
    const folders = await read();
    const folder = folders.find((candidate) => candidate.id === id);
    if (folder === undefined) return false;
    folder.name = name;
    await write(folders);
    return true;
  }
  async function remove(id: string): Promise<boolean> {
    const folders = await read();
    const remaining = folders.filter((folder) => folder.id !== id);
    if (remaining.length === folders.length) return false;
    const parentId = folders.find((folder) => folder.id === id)?.parentId ?? null;
    for (const folder of remaining) {
      if (folder.parentId === id) folder.parentId = parentId;
    }
    await write(remaining);
    return true;
  }
  async function move(id: string, direction: "up" | "down"): Promise<boolean> {
    const folders = await read();
    const from = folders.findIndex((folder) => folder.id === id);
    const folder = folders[from];
    if (folder === undefined) return false;
    const siblings = folders.filter((candidate) => candidate.parentId === folder.parentId);
    const neighbor = siblings[siblings.indexOf(folder) + (direction === "up" ? -1 : 1)];
    if (neighbor === undefined) return false;
    const to = folders.indexOf(neighbor);
    folders[from] = neighbor;
    folders[to] = folder;
    await write(folders);
    return true;
  }
  /** Move a project into a folder, or out of every folder with null. */
  async function assign(projectId: string, folderId: string | null): Promise<boolean> {
    const folders = await read();
    if (folderId !== null && !folders.some((folder) => folder.id === folderId)) {
      return false;
    }
    for (const folder of folders) {
      folder.projectIds = folder.projectIds.filter((id) => id !== projectId);
      if (folder.id === folderId) folder.projectIds.push(projectId);
    }
    await write(folders);
    return true;
  }

  async function reparent(id: string, parentId: string | null): Promise<boolean> {
    const folders = await read();
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const folder = byId.get(id);
    if (!folder || (parentId !== null && !byId.has(parentId))) return false;
    const visited = new Set([id]);
    for (let parent = parentId; parent !== null; parent = byId.get(parent)?.parentId ?? null) {
      if (visited.has(parent)) return false;
      visited.add(parent);
    }
    folder.parentId = parentId;
    await write(folders);
    return true;
  }

  async function assignThread(
    threadId: string,
    folderId: string | null,
    position?: z.infer<typeof threadPositionSchema>,
  ): Promise<boolean> {
    const folders = await read();
    const destination = folders.find((folder) => folder.id === folderId);
    if (folderId !== null && !destination) return false;
    if (position && (!destination?.threadIds.includes(position.anchorId) || position.anchorId === threadId)) {
      return false;
    }
    for (const folder of folders) {
      folder.threadIds = folder.threadIds.filter((id) => id !== threadId);
    }
    if (destination) {
      const index = position
        ? destination.threadIds.indexOf(position.anchorId) + (position.side === "after" ? 1 : 0)
        : destination.threadIds.length;
      destination.threadIds.splice(index, 0, threadId);
    }
    await write(folders);
    return true;
  }

  async function setWords(id: string, words: readonly string[]): Promise<boolean> {
    const folders = await read();
    const folder = folders.find((candidate) => candidate.id === id);
    if (folder === undefined) return false;
    folder.words = [...new Set(words.map((word) => word.toLowerCase()))];
    await write(folders);
    return true;
  }

  type ListedThread = Awaited<ReturnType<typeof bb.sdk.threads.list>>[number];
  async function listThreads(archived: boolean): Promise<ListedThread[]> {
    const limit = 200;
    const threads: ListedThread[] = [];
    for (;;) {
      const page = await bb.sdk.threads.list({ archived, limit, offset: threads.length });
      threads.push(...page);
      if (page.length < limit) return threads;
    }
  }
  const indexed = (thread: ListedThread): WorkThread => ({
    id: thread.id,
    title: thread.title ?? "",
    ask: thread.titleFallback ?? "",
    projectId: thread.projectId,
    originPluginId: thread.originPluginId,
    parentThreadId: thread.parentThreadId,
    sourceThreadId: thread.sourceThreadId,
    createdAt: thread.createdAt,
    activeAt: Math.max(thread.latestAttentionAt, thread.statusChangedAt),
    isArchived: thread.archivedAt !== null,
    isHot: thread.archivedAt === null
      && (thread.status !== "idle" && thread.status !== "error" || thread.hasPendingInteraction || thread.pinnedAt !== null),
  });

  // Several windows ask at once; one read serves them for a short while.
  let archivedIndex: { at: number; threads: Promise<WorkThread[]> } | null = null;
  function readArchived(): Promise<WorkThread[]> {
    if (archivedIndex && Date.now() - archivedIndex.at < 30_000) return archivedIndex.threads;
    const threads = listThreads(true).then((list) => list.map(indexed));
    const entry = { at: Date.now(), threads };
    archivedIndex = entry;
    threads.catch(() => {
      if (archivedIndex === entry) archivedIndex = null;
    });
    return threads;
  }

  for (const event of ["thread.archived", "thread.unarchived"] as const) {
    bb.events.on(event, () => {
      archivedIndex = null;
      bb.realtime.publish(ARCHIVE_CHANGED, {});
    });
  }

  type Gist = z.infer<typeof gistSchema>;
  const plain = (text: string, limit: number) => {
    const line = askText(text).replace(/^\/(?:goal|plan)\s+/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*(?:\)|$)/g, "$1").replace(/[*_`#>|]+/g, "").replace(/\s+/g, " ").trim();
    // bb's previews stop at a fixed length, often inside a word.
    const cut = text.length >= 150 && !/[.!?…)]$/.test(line);
    return line.length > limit || cut ? `${line.slice(0, limit - 1).replace(/\s+\S*$/, "")}…` : line;
  };
  const gists = new Map<string, { at: number; gist: Gist }>();
  async function readGists(ids: readonly string[]): Promise<Record<string, Gist>> {
    const stale = [...new Set(ids)].filter((id) => Date.now() - (gists.get(id)?.at ?? 0) > 60_000);
    const readNext = async (): Promise<void> => {
      for (let id = stale.pop(); id !== undefined; id = stale.pop()) {
        try {
          const items = (await bb.sdk.threads.conversationOutline({ threadId: id })).items
            .filter(({ preview }) => preview.trim() !== "")
            .sort((a, b) => a.messageSeq - b.messageSeq);
          gists.set(id, {
            at: Date.now(),
            gist: {
              ask: plain(items.find(({ role }) => role === "user")?.preview ?? "", 280),
              reply: plain(items.findLast(({ role }) => role === "assistant")?.preview ?? "", 280),
            },
          });
        } catch (error) {
          bb.log.warn(`could not read the outline of ${id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, readNext));
    return Object.fromEntries(ids.flatMap((id) => {
      const known = gists.get(id);
      return known === undefined ? [] : [[id, known.gist]];
    }));
  }

  async function overview(days: number | null) {
    const [folders, open, archived] = await Promise.all([read(), listThreads(false), readArchived()]);
    return buildWorkMap({ folders, threads: [...open.map(indexed), ...archived], now: Date.now(), days });
  }

  let pending: Promise<unknown> = Promise.resolve();
  function mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.catch(() => undefined);
    return result;
  }

  async function setView(view: SidebarView) {
    const key = "sidebar.threadListProvider";
    const { preferences } = await bb.sdk.system.uiPreferences.list();
    const current = preferences[key];
    if (!current) throw new Error("This BB version does not support switching sidebar views.");
    if (view === "projects" || view === "sections") {
      const value = view === "projects" ? "project" : "chronological";
      await bb.sdk.plugins.callRpc({
        pluginId: "thread-list",
        method: "setPreference",
        input: { key: "organizationMode", value },
        outputSchema: z.object({ key: z.literal("organizationMode"), value: z.literal(value) }),
      });
    }
    const providers: Record<SidebarView, string> = {
      folders: "nested-sidebar-folders/folders",
      recent: "nested-sidebar-folders/recent",
      projects: "thread-list/thread-list",
      sections: "thread-list/thread-list",
    };
    const value = providers[view];
    if (current.value !== value) {
      await bb.sdk.system.uiPreferences.set({ key, value, expectedRevision: current.revision });
    }
    return { ok: true };
  }

  bb.rpc.register(rpcContract, {
    view_set: ({ view }) => mutate(() => setView(view)),
    archived_index: async () => ({ threads: await readArchived() }),
    thread_gists: async ({ ids }) => ({ gists: await readGists(ids) }),
    folder_words: async ({ id, words }) => ({ ok: await mutate(() => setWords(id, words)) }),
    folders_list: async () => ({ folders: await read() }),
    folder_create: ({ name, parentId, threadId }) => mutate(() => create(name, parentId, threadId)),
    folder_reparent: async ({ id, parentId }) => ({ ok: await mutate(() => reparent(id, parentId)) }),
    thread_assign: async ({ threadId, folderId, position }) => ({
      ok: await mutate(() => assignThread(threadId, folderId, position)),
    }),
    folder_rename: async ({ id, name }) => ({ ok: await mutate(() => rename(id, name)) }),
    folder_delete: async ({ id }) => ({ ok: await mutate(() => remove(id)) }),
    folder_move: async ({ id, direction }) => ({ ok: await mutate(() => move(id, direction)) }),
    project_assign: async ({ projectId, folderId }) => ({
      ok: await mutate(() => assign(projectId, folderId)),
    }),
  });

  const usage = [
    "Usage:",
    "  bb nested-sidebar-folders overview [--days <n>|--all] [--json]",
    "  bb nested-sidebar-folders words <folder-id> [<word or phrase>, ...|none]",
    "  bb nested-sidebar-folders list [--json]",
    "  bb nested-sidebar-folders create <name> [--parent <folder-id>]",
    "  bb nested-sidebar-folders reparent <folder-id> <parent-id|none>",
    "  bb nested-sidebar-folders assign-thread <thread-id> <folder-id|none>",
    "  bb nested-sidebar-folders rename <folder-id> <name>",
    "  bb nested-sidebar-folders delete <folder-id>",
    "  bb nested-sidebar-folders move <folder-id> up|down",
    "  bb nested-sidebar-folders assign <project-id> <folder-id|none>",
  ].join("\n");

  bb.cli.register({
    name: "nested-sidebar-folders",
    summary: "Group sidebar projects into collapsible folders",
    commands: [
      {
        name: "overview",
        summary: "Show the folders and threads being worked on now",
        usage: "bb nested-sidebar-folders overview [--days <n>|--all] [--json]",
      },
      {
        name: "words",
        summary: "Show or set the words that bring unfiled threads into a folder",
        usage: "bb nested-sidebar-folders words <folder-id> [<word or phrase>, ...|none]",
      },
      { name: "list", summary: "List folders and their projects", usage: "bb nested-sidebar-folders list [--json]" },
      { name: "create", summary: "Create a folder", usage: "bb nested-sidebar-folders create <name>" },
      { name: "reparent", summary: "Move a folder under another folder", usage: "bb nested-sidebar-folders reparent <folder-id> <parent-id|none>" },
      { name: "assign-thread", summary: "File a thread reference", usage: "bb nested-sidebar-folders assign-thread <thread-id> <folder-id|none>" },
      { name: "rename", summary: "Rename a folder", usage: "bb nested-sidebar-folders rename <folder-id> <name>" },
      {
        name: "delete",
        summary: "Delete a folder (its projects become unfiled)",
        usage: "bb nested-sidebar-folders delete <folder-id>",
      },
      { name: "move", summary: "Move a folder up or down", usage: "bb nested-sidebar-folders move <folder-id> up|down" },
      {
        name: "assign",
        summary: "Put a project in a folder, or none to unfile it",
        usage: "bb nested-sidebar-folders assign <project-id> <folder-id|none>",
      },
    ],
    async run(argv) {
      const json = argv.includes("--json");
      const [command, ...args] = argv.filter((arg) => arg !== "--json");
      const ok = (stdout: string) => ({ exitCode: 0, stdout });
      const fail = (stderr: string) => ({ exitCode: 1, stderr });
      const unknownFolder = (id: string) =>
        fail(`No folder with id ${id}. Run "bb nested-sidebar-folders list" to see ids.`);

      switch (command) {
        case undefined:
        case "help":
        case "--help":
          return ok(usage);
        case "overview": {
          const all = args.length === 1 && args[0] === "--all";
          const days = args.length === 2 && args[0] === "--days" ? Number(args[1]) : args.length === 0 ? 3 : NaN;
          if (!all && !(days > 0 && days <= 365)) break;
          const map = await overview(all ? null : days);
          const age = (at: number) => {
            const hours = (Date.now() - at) / (DAY_MS / 24);
            return hours < 24 ? `${Math.max(0, Math.round(hours))}h` : `${Math.round(hours / 24)}d`;
          };
          if (json) {
            const row = ({ thread, link, placedBy, earlierRuns, branches }: WorkRow): object => ({
              id: thread.id, title: thread.title || askText(thread.ask), activeAt: thread.activeAt, placedBy, link,
              earlierRuns: earlierRuns.map(({ id }) => id), branches: branches.map(row),
            });
            const group = (item: WorkGroup): object => ({
              id: item.folder.id, name: item.folder.name, active: item.active, quiet: item.quiet,
              threads: item.rows.map(row), folders: item.groups.filter(({ active }) => active > 0).map(group),
            });
            return ok(JSON.stringify({
              active: map.active,
              folders: map.groups.filter(({ active }) => active > 0).map(group),
              unsorted: map.unsorted.map(row),
            }));
          }
          const lines = [`${map.active} threads in view`];
          const marks = { continued: "> ", sub: "+ ", fork: "/ " };
          const printRow = (row: WorkRow, depth: number) => {
            const runs = row.earlierRuns.length ? ` (+${row.earlierRuns.length} earlier runs)` : "";
            const auto = row.placedBy === "filed" ? "" : "  ~";
            lines.push(`${"  ".repeat(depth)}${row.link ? marks[row.link.kind] : "- "}${(row.thread.title || askText(row.thread.ask) || row.thread.id).slice(0, 80)}  ${age(row.thread.activeAt)}${runs}${auto}`);
            for (const branch of row.branches) printRow(branch, depth + 1);
          };
          const printGroup = (item: WorkGroup) => {
            if (item.active === 0) return;
            lines.push(`${"  ".repeat(item.depth)}${item.folder.name}  (${item.active} active, ${item.quiet} quiet)`);
            item.groups.forEach(printGroup);
            for (const row of item.rows) printRow(row, item.depth + 1);
          };
          map.groups.forEach(printGroup);
          if (map.unsorted.length > 0) {
            lines.push("Not sorted");
            for (const row of map.unsorted) printRow(row, 1);
          }
          lines.push("", "> continued from   + sub-thread of   / forked from   ~ placed automatically");
          return ok(lines.join("\n"));
        }
        case "words": {
          const [id, ...rest] = args;
          if (id === undefined) break;
          if (rest.length === 0) {
            const folder = (await read()).find((candidate) => candidate.id === id);
            if (!folder) return unknownFolder(id);
            return ok(json ? JSON.stringify({ words: folder.words }) : folder.words.join(", ") || "No words; the folder's name is used.");
          }
          const text = rest.join(" ");
          const words = wordsSchema.safeParse(text === "none" ? [] : text.split(",").map((word) => word.trim()).filter(Boolean));
          if (!words.success) break;
          return (await mutate(() => setWords(id, words.data))) ? ok(`Saved ${words.data.length} words for ${id}`) : unknownFolder(id);
        }
        case "list": {
          const folders = await read();
          const projects = await bb.sdk.projects.list({ includePersonal: true });
          const names = new Map(projects.map((project) => [project.id, project.name]));
          const filed = new Set(folders.flatMap((folder) => folder.projectIds));
          const unfiled = projects.filter((project) => !filed.has(project.id));
          if (json) {
            return ok(
              JSON.stringify({
                folders: folders.map((folder) => ({
                  ...folder,
                  projects: folder.projectIds.map((id) => ({ id, name: names.get(id) ?? null })),
                })),
                unfiled: unfiled.map((project) => ({ id: project.id, name: project.name })),
              }),
            );
          }
          const line = (id: string) => `    ${id}  ${names.get(id) ?? "(deleted project)"}`;
          const blocks = folders.map((folder) =>
            [`${folder.name}  (${folder.id})`, ...folder.projectIds.map(line)].join("\n"),
          );
          blocks.push(["Unfiled", ...unfiled.map((project) => line(project.id))].join("\n"));
          return ok(blocks.join("\n\n"));
        }
        case "create": {
          const parentIndex = args.indexOf("--parent");
          const parentId = parentIndex === -1 ? null : args[parentIndex + 1];
          if (parentId === undefined || (parentIndex !== -1 && parentIndex !== args.length - 2)) break;
          const name = nameSchema.safeParse((parentIndex === -1 ? args : args.slice(0, parentIndex)).join(" "));
          if (!name.success) break;
          try {
            const folder = await mutate(() => create(name.data, parentId));
            return ok(json ? JSON.stringify(folder) : `Created ${folder.name} (${folder.id})`);
          } catch (error) {
            return fail(error instanceof Error ? error.message : String(error));
          }
        }
        case "reparent":
        case "assign-thread": {
          const [id, target] = args;
          if (id === undefined || target === undefined || args.length !== 2) break;
          const folderId = target === "none" ? null : target;
          const changed = await mutate(() =>
            command === "reparent" ? reparent(id, folderId) : assignThread(id, folderId),
          );
          return changed ? ok(`Moved ${id}`) : fail("Invalid folder or target.");
        }
        case "rename": {
          const [id, ...rest] = args;
          const name = nameSchema.safeParse(rest.join(" "));
          if (id === undefined || !name.success) break;
          return (await mutate(() => rename(id, name.data))) ? ok(`Renamed ${id}`) : unknownFolder(id);
        }
        case "delete": {
          const [id] = args;
          if (id === undefined || args.length !== 1) break;
          return (await mutate(() => remove(id))) ? ok(`Deleted ${id}`) : unknownFolder(id);
        }
        case "move": {
          const [id, direction] = args;
          if (id === undefined || (direction !== "up" && direction !== "down")) break;
          return (await mutate(() => move(id, direction)))
            ? ok(`Moved ${id} ${direction}`)
            : fail(`Cannot move ${id} ${direction}.`);
        }
        case "assign": {
          const [projectId, folderId] = args;
          if (projectId === undefined || folderId === undefined || args.length !== 2) break;
          const target = folderId === "none" ? null : folderId;
          return (await mutate(() => assign(projectId, target)))
            ? ok(target === null ? `Unfiled ${projectId}` : `Moved ${projectId} to ${target}`)
            : unknownFolder(folderId);
        }
      }
      return fail(usage);
    },
  });
}
