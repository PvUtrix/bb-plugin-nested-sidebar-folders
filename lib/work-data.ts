import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useSidebarThreads,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { Folder, rpcContract } from "../server";
import { askText, buildWorkMap, type WorkThread } from "./work-map";

export type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;

export function useFolders(rpc: Rpc) {
  const [folders, setFolders] = useState<Folder[]>([]);
  const refetch = useCallback(() => {
    rpc.call("folders_list").then(
      (result) => setFolders(result.folders),
      (error) => console.warn("[nested-sidebar-folders] list failed", error),
    );
  }, [rpc]);
  useEffect(refetch, [refetch]);
  useRealtime("folders-changed", refetch);
  // Realtime signals are not replayed, so re-read after a reconnect.
  const connection = useRealtimeConnectionState();
  const wasConnected = useRef(false);
  useEffect(() => {
    if (connection !== "connected") return;
    if (wasConnected.current) refetch();
    wasConnected.current = true;
  }, [connection, refetch]);
  return folders;
}

/** A thread as the work map needs it; `live` is absent once it is archived. */
export interface ShownThread extends WorkThread {
  live?: PluginSidebarThread;
}

const RUNNING = new Set(["starting", "active", "stopping"]);
export const isRunning = (thread: PluginSidebarThread) => RUNNING.has(thread.status);

function shown(thread: PluginSidebarThread): ShownThread {
  return {
    id: thread.id,
    title: thread.title ?? "",
    ask: thread.titleFallback ?? "",
    projectId: thread.projectId,
    originPluginId: thread.originPluginId,
    parentThreadId: thread.parentThreadId,
    sourceThreadId: thread.sourceThreadId,
    createdAt: thread.createdAt,
    activeAt: Math.max(thread.latestAttentionAt, thread.experimental_statusChangedAt),
    isArchived: false,
    isHot: isRunning(thread) || thread.hasPendingInteraction || thread.isPinned,
    live: thread,
  };
}

export function shownTitle(thread: ShownThread): string {
  // A thread without a title falls back to its message, reference and all.
  return thread.title || askText(thread.ask) || thread.live?.displayTitle || "Untitled thread";
}

export type Days = 1 | 3 | 7 | null;
export const DAY_CHOICES: readonly { days: Days; label: string; title: string }[] = [
  { days: 1, label: "1d", title: "Active in the last 24 hours" },
  { days: 3, label: "3d", title: "Active in the last 3 days" },
  { days: 7, label: "7d", title: "Active in the last 7 days" },
  { days: null, label: "All", title: "Every open thread and folder" },
];

const DAYS_KEY = "bb-plugin-nested-sidebar-folders:days";
const DAYS_EVENT = "bb-plugin-nested-sidebar-folders:days-changed";
function storedDays(): Days {
  try {
    const raw = window.localStorage.getItem(DAYS_KEY);
    if (raw === "all") return null;
    return DAY_CHOICES.find(({ days }) => String(days) === raw)?.days ?? 3;
  } catch {
    return 3;
  }
}

/** The period in view, shared by the sidebar and the page in this window. */
export function useDays(): [Days, (days: Days) => void] {
  const [days, setDays] = useState<Days>(storedDays);
  useEffect(() => {
    const update = (event: Event) => setDays((event as CustomEvent<Days>).detail);
    window.addEventListener(DAYS_EVENT, update);
    return () => window.removeEventListener(DAYS_EVENT, update);
  }, []);
  const change = useCallback((next: Days) => {
    try {
      window.localStorage.setItem(DAYS_KEY, next === null ? "all" : String(next));
    } catch {
      // A private window can refuse storage; the choice still holds for this session.
    }
    window.dispatchEvent(new CustomEvent<Days>(DAYS_EVENT, { detail: next }));
  }, []);
  return [days, change];
}

function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export function useWork(days: Days) {
  const rpc = useRpc<typeof rpcContract>();
  const folders = useFolders(rpc);
  const { threads, projects, status } = experimental_useSidebarThreads();
  const now = useMinute();
  const [archived, setArchived] = useState<readonly WorkThread[]>([]);

  const live = useMemo(() => threads.filter((thread) => !thread.isArchived && !thread.isHidden), [threads]);
  const readArchived = useCallback(() => {
    rpc.call("archived_index").then(
      (result) => setArchived(result.threads),
      (error) => console.warn("[nested-sidebar-folders] archived threads failed", error),
    );
  }, [rpc]);
  useEffect(readArchived, [readArchived]);
  useRealtime("archive-changed", readArchived);

  const map = useMemo(() => {
    const open = live.map(shown);
    const openIds = new Set(open.map(({ id }) => id));
    const all: ShownThread[] = [...open, ...archived.filter(({ id }) => !openIds.has(id))];
    return buildWorkMap({ folders, threads: all, now, days });
  }, [live, archived, folders, now, days]);

  return { rpc, folders, threads: live, projects, status, map, now };
}

export function age(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}
