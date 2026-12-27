import type { Folder } from "../server.ts";

interface ThreadLocation {
  id: string;
  projectId: string;
  parentThreadId: string | null;
}

interface NamedThread extends ThreadLocation {
  displayTitle: string;
  isHidden: boolean;
}

const genericNames = new Set(["work", "personal", "general", "other", "misc", "inbox", "archive"]);

function words(text: string): string {
  return text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";
}

export function makeFolderSuggester(
  folders: readonly Folder[],
  threads: readonly NamedThread[],
  projects: readonly { id: string; name: string; isPersonal: boolean }[],
  threadFolders: ReadonlyMap<string, string>,
) {
  const byId = new Map(threads.filter((thread) => !thread.isHidden).map((thread) => [thread.id, thread]));
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  const candidates = folders.map((folder) => {
    const projectCounts = new Map<string, number>();
    for (const id of folder.threadIds) {
      const thread = byId.get(id);
      if (thread) projectCounts.set(thread.projectId, (projectCounts.get(thread.projectId) ?? 0) + 1);
    }
    return { folder, name: words(folder.name), projectCounts, projects: new Set(folder.projectIds) };
  });
  const firstRoot = folders.find((folder) => folder.parentId === null)?.id;
  const personalRoot = candidates.find(({ folder, name }) => folder.parentId === null && name === "personal")?.folder.id;

  return (thread: ThreadLocation): string | undefined => {
    const current = threadFolders.get(thread.id);
    const parent = thread.parentThreadId === null ? undefined : threadFolders.get(thread.parentThreadId);
    const project = projectsById.get(thread.projectId);
    const title = ` ${words(byId.get(thread.id)?.displayTitle ?? "")} `;

    const named = candidates.filter(({ name }) =>
      name.length >= 3 && !genericNames.has(name) && title.includes(` ${name} `),
    );
    named.sort((a, b) =>
      b.name.length - a.name.length
      || Number(b.folder.id === current) - Number(a.folder.id === current)
      || Number(b.projects.has(thread.projectId)) - Number(a.projects.has(thread.projectId))
      || (b.projectCounts.get(thread.projectId) ?? 0) - (a.projectCounts.get(thread.projectId) ?? 0),
    );
    if (named[0]) return named[0].folder.id;
    if (current || parent) return current ?? parent;
    if (project?.isPersonal) return personalRoot ?? firstRoot;

    const shortcut = candidates.find((candidate) => candidate.projects.has(thread.projectId));
    if (shortcut) return shortcut.folder.id;
    if (project) {
      const projectName = words(project.name);
      const matchingName = candidates.find(({ name }) => name === projectName);
      if (matchingName) return matchingName.folder.id;
    }
    let mostFiled = 0;
    let best: string | undefined;
    for (const { folder, projectCounts } of candidates) {
      const count = projectCounts.get(thread.projectId) ?? 0;
      if (count <= mostFiled) continue;
      mostFiled = count;
      best = folder.id;
    }
    return best ?? firstRoot;
  };
}
