// Turns the flat thread list into "what is being worked on": where each thread
// came from, which folder it belongs to, and which threads are active now.
// Pure, so the sidebar, the Active work page, the CLI and the tests agree.

export interface WorkFolder {
  id: string;
  name: string;
  projectIds: readonly string[];
  parentId: string | null;
  threadIds: readonly string[];
  /** Words that bring an unfiled thread here. */
  words?: readonly string[];
}

export interface WorkThread {
  id: string;
  title: string;
  /** Start of the first message; carries "Continue from @thread:…". */
  ask: string;
  projectId: string;
  originPluginId: string | null;
  parentThreadId: string | null;
  sourceThreadId: string | null;
  createdAt: number;
  activeAt: number;
  isArchived: boolean;
  /** Running, waiting for the user, or pinned: shown whatever its age. */
  isHot: boolean;
}

export type LinkKind = "continued" | "sub" | "fork";
export interface ThreadLink { id: string; kind: LinkKind }

const CONTINUED = /^\s*continue from\s+@thread:(thr_[a-z0-9]+)\s*/i;

/** The thread this one grew out of. A continuation outranks the parent field. */
export function threadLink(thread: Pick<WorkThread, "id" | "ask" | "parentThreadId" | "sourceThreadId">): ThreadLink | null {
  const continued = CONTINUED.exec(thread.ask)?.[1];
  if (continued && continued !== thread.id) return { id: continued, kind: "continued" };
  if (thread.sourceThreadId) return { id: thread.sourceThreadId, kind: "fork" };
  if (thread.parentThreadId) return { id: thread.parentThreadId, kind: "sub" };
  return null;
}

/** The first message without the "Continue from" reference. */
export function askText(ask: string): string {
  return ask.replace(CONTINUED, "").replace(/\s+/g, " ").trim();
}

/** Links that point at a known thread, with any loop cut at its oldest thread. */
export function threadLinks(threads: readonly WorkThread[]): Map<string, ThreadLink> {
  const known = new Map(threads.map((thread) => [thread.id, thread]));
  const links = new Map<string, ThreadLink>();
  for (const thread of [...threads].sort((a, b) => b.createdAt - a.createdAt)) {
    const link = threadLink(thread);
    if (link && known.has(link.id)) links.set(thread.id, link);
  }
  for (const start of links.keys()) {
    const seen = new Set<string>([start]);
    let at = start;
    for (let link = links.get(at); link; link = links.get(at)) {
      if (seen.has(link.id)) {
        links.delete(at);
        break;
      }
      seen.add(link.id);
      at = link.id;
    }
  }
  return links;
}

function tokens(text: string): string[] {
  return text.normalize("NFKC").toLowerCase().replaceAll("\u0451", "\u0435").match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Whole word for short words; from 4 letters on, word start, so endings may vary. */
function mentions(text: readonly string[], phrase: readonly string[]): boolean {
  return text.some((_, start) => phrase.every((word, offset) => {
    const candidate = text[start + offset];
    return candidate !== undefined && (word.length >= 4 ? candidate.startsWith(word) : candidate === word);
  }));
}

/** Drops phrases another one already covers, so "server, servers" counts once. */
function distinct(phrases: readonly string[][]): string[][] {
  const used = phrases.filter((phrase) => phrase.length > 0);
  return used.filter((phrase, index) => !used.some((other, at) =>
    at !== index && other.length === phrase.length && mentions(phrase, other) && (!mentions(other, phrase) || at < index)));
}

const GENERIC = new Set([
  "work", "personal", "general", "other", "misc", "inbox", "archive", "review", "with", "from", "phone",
  "ready", "product", "company", "platform", "core", "stages", "delivery", "team", "project",
]);

export type PlacedBy = "filed" | "branches" | "line" | "words" | "project";
export interface Placement { folderId: string; by: PlacedBy }

function ancestry(folders: ReadonlyMap<string, WorkFolder>, id: string): string[] {
  const path: string[] = [];
  for (let at: string | null | undefined = id; at && !path.includes(at); at = folders.get(at)?.parentId) path.unshift(at);
  return path;
}

/**
 * A folder for every thread that gives a reason for one. Filing by hand always
 * wins; the rest is worked out on each view and never saved.
 */
export function placeThreads(
  folders: readonly WorkFolder[],
  threads: readonly WorkThread[],
  links: ReadonlyMap<string, ThreadLink> = threadLinks(threads),
): Map<string, Placement> {
  const foldersById = new Map(folders.map((folder) => [folder.id, folder]));
  const placed = new Map<string, Placement>();
  for (const folder of folders) for (const id of folder.threadIds) placed.set(id, { folderId: folder.id, by: "filed" });

  const branches = new Map<string, string[]>();
  for (const [id, link] of links) branches.set(link.id, [...(branches.get(link.id) ?? []), id]);

  // A thread whose branches are filed together belongs with them.
  const below = new Map<string, string | null>();
  function fromBranches(id: string): string | null {
    const filed = placed.get(id);
    if (filed) return filed.folderId;
    if (below.has(id)) return below.get(id) ?? null;
    below.set(id, null);
    let common: string[] | null = null;
    for (const branch of branches.get(id) ?? []) {
      const folderId = fromBranches(branch);
      if (folderId === null) continue;
      const path = ancestry(foldersById, folderId);
      common = common === null ? path : common.filter((step, index) => path[index] === step);
    }
    const last = common?.at(-1);
    // A top-level area shared by unrelated branches says nothing.
    const result = last !== undefined && foldersById.get(last)?.parentId ? last : null;
    below.set(id, result);
    return result;
  }

  const nameCounts = new Map<string, number>();
  const nameWords = new Map(folders.map((folder) => {
    const words = [...new Set(tokens(folder.name))].filter((word) => word.length >= 4 && !GENERIC.has(word) && !/^\d+$/.test(word));
    for (const word of words) nameCounts.set(word, (nameCounts.get(word) ?? 0) + 1);
    return [folder.id, words] as const;
  }));
  const vocabulary = folders.map((folder) => ({
    folder,
    depth: ancestry(foldersById, folder.id).length,
    chosen: distinct((folder.words ?? []).map(tokens)),
    // Without chosen words, guess from the name; words two folders share cannot tell them apart.
    named: folder.words?.length ? [] : (nameWords.get(folder.id) ?? []).filter((word) => nameCounts.get(word) === 1).map((word) => [word]),
  }));
  function fromWords(thread: WorkThread): string | null {
    const title = tokens(thread.title);
    const ask = tokens(askText(thread.ask));
    let best: { id: string; score: number; depth: number } | null = null;
    for (const { folder, depth, chosen, named } of vocabulary) {
      let score = 0;
      // The title says what a thread is about; the first message may mention anything.
      // The fraction settles ties for the more specific word: a customer's name over "map".
      for (const phrase of chosen) {
        const hit = mentions(title, phrase) ? 20 : mentions(ask, phrase) ? 2 : 0;
        if (hit) score += hit + Math.min(phrase.join("").length, 20) / 1000;
      }
      for (const phrase of named) score += mentions(title, phrase) ? 10 : mentions(ask, phrase) ? 1 : 0;
      if (score < 2) continue;
      if (!best || score > best.score || (score === best.score && depth > best.depth)) best = { id: folder.id, score, depth };
    }
    return best?.id ?? null;
  }

  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const shortcut = new Map<string, string>();
  for (const folder of folders) for (const id of folder.projectIds) if (!shortcut.has(id)) shortcut.set(id, folder.id);

  const result = new Map<string, Placement>();
  function place(id: string): Placement | null {
    const done = result.get(id) ?? placed.get(id);
    if (done) {
      result.set(id, done);
      return done;
    }
    const thread = byId.get(id);
    if (!thread) return null;
    const branchFolder = fromBranches(id);
    const link = links.get(id);
    const origin = branchFolder === null && link ? place(link.id) : null;
    const words = branchFolder === null && (!origin || origin.by === "project") ? fromWords(thread) : null;
    const project = shortcut.get(thread.projectId);
    const placement: Placement | null = branchFolder !== null ? { folderId: branchFolder, by: "branches" }
      : words !== null ? { folderId: words, by: "words" }
      : origin ? { folderId: origin.folderId, by: origin.by === "project" ? "project" : "line" }
      : project !== undefined ? { folderId: project, by: "project" }
      : null;
    if (placement) result.set(id, placement);
    return placement;
  }
  for (const thread of threads) place(thread.id);
  return result;
}

/** A thread in view, with the threads in view that grew out of it. */
export interface WorkRow<T extends WorkThread = WorkThread> {
  thread: T;
  link: ThreadLink | null;
  placedBy: PlacedBy | null;
  /** Older runs of the same automation, folded into this row. */
  earlierRuns: T[];
  branches: WorkRow<T>[];
}

export interface WorkGroup<T extends WorkThread = WorkThread> {
  folder: WorkFolder;
  depth: number;
  rows: WorkRow<T>[];
  groups: WorkGroup<T>[];
  /** Threads in view here and below. */
  active: number;
  /** Open threads here and below that are out of view. */
  quiet: number;
  lastActiveAt: number;
}

export interface WorkMap<T extends WorkThread = WorkThread> {
  groups: WorkGroup<T>[];
  unsorted: WorkRow<T>[];
  /** Lines of work with more than one thread, most recent first. */
  lines: WorkLine<T>[];
  active: number;
  placements: Map<string, Placement>;
}

export interface WorkLine<T extends WorkThread = WorkThread> {
  root: LineStep<T>;
  threads: number;
  active: number;
  lastActiveAt: number;
}
export interface LineStep<T extends WorkThread = WorkThread> {
  thread: T;
  link: ThreadLink | null;
  inView: boolean;
  next: LineStep<T>[];
}

export const DAY_MS = 86_400_000;

export function buildWorkMap<T extends WorkThread>(options: {
  folders: readonly WorkFolder[];
  threads: readonly T[];
  now: number;
  /** null shows every open thread. */
  days: number | null;
}): WorkMap<T> {
  const { folders, threads, now, days } = options;
  const links = threadLinks(threads);
  const placements = placeThreads(folders, threads, links);
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const open = threads.filter((thread) => !thread.isArchived);
  const inView = (thread: T) => !thread.isArchived
    && (days === null || thread.isHot || now - thread.activeAt < days * DAY_MS);

  const visible = new Map<string, WorkRow<T>>();
  const runs = new Map<string, WorkRow<T>>();
  for (const thread of open.filter(inView).sort((a, b) => b.activeAt - a.activeAt)) {
    const placement = placements.get(thread.id);
    if (thread.originPluginId === "automations") {
      const key = `${placement?.folderId ?? ""}\n${thread.title}`;
      const latest = runs.get(key);
      if (latest && !thread.isHot) {
        latest.earlierRuns.push(thread);
        continue;
      }
      const row: WorkRow<T> = { thread, link: links.get(thread.id) ?? null, placedBy: placement?.by ?? null, earlierRuns: [], branches: [] };
      if (!latest) runs.set(key, row);
      visible.set(thread.id, row);
      continue;
    }
    visible.set(thread.id, {
      thread, link: links.get(thread.id) ?? null, placedBy: placement?.by ?? null, earlierRuns: [], branches: [],
    });
  }

  const folderOf = (id: string) => placements.get(id)?.folderId ?? null;
  const roots = new Map<string | null, WorkRow<T>[]>();
  for (const [id, row] of visible) {
    // Nest under the nearest origin in view in the same folder, skipping threads out of view.
    let host: WorkRow<T> | undefined;
    for (let link = links.get(id); link && !host; link = links.get(link.id)) {
      const candidate = visible.get(link.id);
      if (candidate && folderOf(link.id) === folderOf(id)) host = candidate;
    }
    if (host) host.branches.push(row);
    else roots.set(folderOf(id), [...(roots.get(folderOf(id)) ?? []), row]);
  }
  const recency = new Map<WorkRow<T>, number>();
  const latest = (row: WorkRow<T>): number => {
    const known = recency.get(row);
    if (known !== undefined) return known;
    const value = Math.max(row.thread.activeAt, ...row.branches.map(latest));
    recency.set(row, value);
    return value;
  };
  for (const row of visible.values()) row.branches.sort((a, b) => a.thread.createdAt - b.thread.createdAt);
  for (const rows of roots.values()) rows.sort((a, b) => latest(b) - latest(a));

  const folderIds = new Set(folders.map((folder) => folder.id));
  const quietIn = new Map<string, number>();
  const activeIn = new Map<string, number>();
  for (const thread of open) {
    const folderId = folderOf(thread.id);
    if (folderId === null) continue;
    const counts = inView(thread) ? activeIn : quietIn;
    counts.set(folderId, (counts.get(folderId) ?? 0) + 1);
  }
  function group(folder: WorkFolder, depth: number): WorkGroup<T> {
    const groups = folders.filter((child) => child.parentId === folder.id && child.id !== folder.id)
      .map((child) => group(child, depth + 1));
    const rows = roots.get(folder.id) ?? [];
    return {
      folder, depth, rows, groups,
      active: (activeIn.get(folder.id) ?? 0) + groups.reduce((sum, child) => sum + child.active, 0),
      quiet: (quietIn.get(folder.id) ?? 0) + groups.reduce((sum, child) => sum + child.quiet, 0),
      lastActiveAt: Math.max(0, ...rows.map(latest), ...groups.map((child) => child.lastActiveAt)),
    };
  }

  const next = new Map<string, string[]>();
  for (const [id, link] of links) next.set(link.id, [...(next.get(link.id) ?? []), id]);
  const lines: WorkLine<T>[] = [];
  for (const thread of threads) {
    if (links.has(thread.id) || !next.has(thread.id)) continue;
    const line = { threads: 0, active: 0, lastActiveAt: 0 };
    const step = (id: string): LineStep<T>[] => {
      const current = byId.get(id);
      if (!current) return [];
      const shown = inView(current);
      line.threads += 1;
      if (shown) {
        line.active += 1;
        line.lastActiveAt = Math.max(line.lastActiveAt, current.activeAt);
      }
      const following = (next.get(id) ?? []).sort((a, b) => (byId.get(a)?.createdAt ?? 0) - (byId.get(b)?.createdAt ?? 0));
      return [{ thread: current, link: links.get(id) ?? null, inView: shown, next: following.flatMap(step) }];
    };
    const root = step(thread.id)[0];
    if (root && line.active > 0 && line.threads > 1) lines.push({ root, ...line });
  }
  lines.sort((a, b) => b.lastActiveAt - a.lastActiveAt);

  return {
    groups: folders.filter((folder) => folder.parentId === null || !folderIds.has(folder.parentId)).map((folder) => group(folder, 0)),
    unsorted: roots.get(null) ?? [],
    lines,
    active: open.filter(inView).length,
    placements,
  };
}
