import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { Folder } from "../server";

type PinnedThread = Pick<
  PluginSidebarThread,
  "id" | "isPinned" | "pinnedAt" | "pinSortKey"
>;

function comparePins(a: PinnedThread, b: PinnedThread): number {
  if (a.pinSortKey !== b.pinSortKey) {
    if (a.pinSortKey === null) return 1;
    if (b.pinSortKey === null) return -1;
    return a.pinSortKey < b.pinSortKey ? -1 : 1;
  }
  return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
}

export function sortedPins<T extends PinnedThread>(threads: readonly T[]): T[] {
  return threads.filter((thread) => thread.isPinned).sort(comparePins);
}

/** Roll up pins through the thread's explicit filing path. */
export function folderPins(folders: readonly Folder[], threads: readonly PinnedThread[]) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const threadFolder = new Map<string, string>();
  const pins = new Map<string, string[]>();

  for (const folder of folders) {
    for (const id of folder.threadIds) threadFolder.set(id, folder.id);
  }
  for (const thread of sortedPins(threads)) {
    let folderId: string | null | undefined = threadFolder.get(thread.id);
    while (folderId != null) {
      const rows = pins.get(folderId) ?? [];
      rows.push(thread.id);
      pins.set(folderId, rows);
      folderId = byId.get(folderId)?.parentId;
    }
  }
  return pins;
}
