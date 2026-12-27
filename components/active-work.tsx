import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_showErrorToast,
  experimental_ThreadActionsMenu as ThreadActionsMenu,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useProviders,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import type { PluginNavPanelProps, PluginProvidersState } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import {
  age, DAY_CHOICES, isRunning, shownTitle, useDays, useWork, type Days, type Rpc, type ShownThread,
} from "@/lib/work-data";
import type { LineStep, LinkKind, WorkGroup, WorkLine, WorkRow } from "@/lib/work-map";

export const ACTIVE_WORK_PATH = "active-work";
const ROWS_SHOWN = 6;
const LINES_OPEN = 4;

type Provider = PluginProvidersState["providers"][number];
type Row = WorkRow<ShownThread>;
type Group = WorkGroup<ShownThread>;
type Step = LineStep<ShownThread>;

export const LINK_LABEL: Record<LinkKind, string> = { continued: "continued", sub: "sub-thread", fork: "fork" };
const LINK_ICON: Record<LinkKind, string> = { continued: "ArrowTurnForward", sub: "CornerDownRight", fork: "Fork" };

const PLACED_LABEL = {
  filed: "Filed here by you",
  branches: "Here because its sub-threads are here",
  line: "Here because the thread it came from is here",
  words: "Here because its title or first message matches this folder",
  project: "Here because its project is in this folder",
};

function report(error: unknown) {
  experimental_showErrorToast({ error, fallbackMessage: "Could not update the folder." });
}

export function Segmented<T extends string | number | null>({ label, value, choices, onChange }: {
  label: string;
  value: T;
  choices: readonly { value: T; label: string; title?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 rounded-md border border-border p-0.5">
      {choices.map((choice) => (
        <button key={String(choice.value)} type="button" title={choice.title} aria-pressed={choice.value === value}
          onClick={() => onChange(choice.value)}
          className={cn("cursor-pointer rounded-sm px-2 py-0.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring",
            choice.value === value ? "bg-state-hover font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
          {choice.label}
        </button>
      ))}
    </div>
  );
}

export function DaysPicker({ days, onChange }: { days: Days; onChange: (days: Days) => void }) {
  return (
    <Segmented label="Period" value={days} onChange={onChange}
      choices={DAY_CHOICES.map((choice) => ({ value: choice.days, label: choice.label, title: choice.title }))} />
  );
}

function ThreadLink({ thread, className }: { thread: ShownThread; className?: string }) {
  const navigate = useBbNavigate();
  return (
    <a href={thread.live?.href ?? `/projects/${thread.projectId}/threads/${thread.id}`} title={shownTitle(thread)}
      className={cn("min-w-0 truncate rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring", className)}
      onClick={(event: MouseEvent) => {
        if (event.button !== 0 || event.altKey || event.shiftKey) return;
        event.preventDefault();
        navigate.toThread(thread.id, { split: event.metaKey || event.ctrlKey });
      }}>
      {shownTitle(thread)}
    </a>
  );
}

function ThreadLine({ thread, providers, now, link, note, children }: {
  thread: ShownThread;
  providers: ReadonlyMap<string, Provider>;
  now: number;
  link?: LinkKind | null;
  note?: string;
  children?: ReactNode;
}) {
  return (
    <div className="group flex min-h-7 min-w-0 items-center gap-1.5 rounded-md px-1 text-sm hover:bg-state-hover">
      {link && (
        <span title={LINK_LABEL[link]} className="shrink-0 text-subtle-foreground">
          <Icon name={LINK_ICON[link]} className="size-3" aria-label={LINK_LABEL[link]} />
        </span>
      )}
      {thread.live && (
        <ProviderIcon providerKind="agent" provider={providers.get(thread.live.providerId) ?? { id: thread.live.providerId }}
          className="size-3.5 shrink-0" />
      )}
      <ThreadLink thread={thread} className={cn("flex-1", thread.isArchived && "text-muted-foreground", thread.live?.isUnread && "font-medium")} />
      {note && <span className="shrink-0 text-xs text-subtle-foreground">{note}</span>}
      {children}
      {thread.live && <ThreadStatusGlyph indicator={thread.live.indicator} size="compact" />}
      <span className="w-8 shrink-0 text-right text-xs tabular-nums text-subtle-foreground">{age(thread.activeAt, now)}</span>
      {thread.live && (
        <ThreadActionsMenu thread={thread.live} trigger={(props) => (
          <button {...props} type="button" aria-label={`Actions for ${shownTitle(thread)}`}
            className="shrink-0 rounded p-0.5 text-subtle-foreground opacity-0 group-hover:opacity-100 focus:opacity-100 pointer-coarse:opacity-100">
            <Icon name="MoreHorizontal" className="size-3.5" aria-hidden="true" />
          </button>
        )} />
      )}
    </div>
  );
}

function RowTree({ row, folderId, providers, now, rpc }: {
  row: Row; folderId: string | null; providers: ReadonlyMap<string, Provider>; now: number; rpc: Rpc;
}) {
  const auto = row.placedBy !== null && row.placedBy !== "filed";
  return (
    <li className="min-w-0">
      <ThreadLine thread={row.thread} providers={providers} now={now} link={row.link?.kind}
        note={row.earlierRuns.length > 0 ? `+${row.earlierRuns.length} earlier` : undefined}>
        {auto && folderId !== null && (
          <button type="button" title={`${PLACED_LABEL[row.placedBy ?? "words"]}. Click to keep it here.`}
            aria-label={`Keep ${shownTitle(row.thread)} in this folder`}
            onClick={() => {
              rpc.call("thread_assign", { threadId: row.thread.id, folderId }).then(({ ok }) => {
                if (!ok) throw new Error("That folder no longer exists.");
              }).catch(report);
            }}
            className="sr-only shrink-0 cursor-pointer rounded px-1 text-xs text-subtle-foreground hover:text-foreground focus:not-sr-only group-hover:not-sr-only pointer-coarse:not-sr-only">
            Keep here
          </button>
        )}
      </ThreadLine>
      {row.branches.length > 0 && (
        <ul className="ml-2.5 border-l border-border pl-1.5">
          {row.branches.map((branch) => (
            <RowTree key={branch.thread.id} row={branch} folderId={folderId} providers={providers} now={now} rpc={rpc} />
          ))}
        </ul>
      )}
    </li>
  );
}

function FolderCard({ name, path, rows, quiet, folderId, ...shared }: {
  name: string; path: string; rows: readonly Row[]; quiet: number; folderId: string | null;
  providers: ReadonlyMap<string, Provider>; now: number; rpc: Rpc;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, ROWS_SHOWN);
  return (
    <section aria-label={path ? `${path} / ${name}` : name} className="mb-3 break-inside-avoid rounded-lg border border-border bg-card p-3">
      <header className="mb-1 flex min-w-0 items-baseline gap-2 px-1">
        <h2 className="min-w-0 truncate text-sm font-semibold">{name}</h2>
        <span className="min-w-0 flex-1 truncate text-xs text-subtle-foreground">{path}</span>
        {quiet > 0 && <span className="shrink-0 text-xs text-subtle-foreground" title="Open threads with no recent activity">{quiet} quiet</span>}
      </header>
      <ul>{shown.map((row) => <RowTree key={row.thread.id} row={row} folderId={folderId} {...shared} />)}</ul>
      {rows.length > ROWS_SHOWN && (
        <button type="button" onClick={() => setAll(!all)}
          className="mt-1 cursor-pointer rounded px-1 text-xs text-muted-foreground hover:text-foreground">
          {all ? "Show fewer" : `Show ${rows.length - ROWS_SHOWN} more`}
        </button>
      )}
    </section>
  );
}

interface Card { id: string; name: string; path: string; rows: readonly Row[]; quiet: number; at: number }

function folderCards(groups: readonly Group[]) {
  const cards: Card[] = [];
  const quiet: { id: string; name: string; count: number }[] = [];
  const visit = (group: Group, path: readonly string[]) => {
    const below = group.groups.reduce((sum, child) => sum + child.quiet, 0);
    const own = group.quiet - below;
    if (group.rows.length > 0) {
      const newest = (row: Row): number => Math.max(row.thread.activeAt, ...row.branches.map(newest));
      cards.push({
        id: group.folder.id, name: group.folder.name, path: path.join(" / "), rows: group.rows, quiet: own,
        at: Math.max(...group.rows.map(newest)),
      });
    } else if (own > 0) {
      quiet.push({ id: group.folder.id, name: group.folder.name, count: own });
    }
    for (const child of group.groups) visit(child, [...path, group.folder.name]);
  };
  for (const group of groups) visit(group, []);
  return { cards: cards.sort((a, b) => b.at - a.at), quiet };
}

type Gists = ReadonlyMap<string, { ask: string; reply: string }>;

function useGists(rpc: Rpc, threads: readonly ShownThread[]): Gists {
  const [gists, setGists] = useState<Gists>(new Map());
  const asked = useRef(new Set<string>());
  useEffect(() => {
    // New activity gives a thread a new key, so its latest reply is read again.
    const fresh = threads.filter((thread) => !asked.current.has(`${thread.id}:${thread.activeAt}`));
    for (let start = 0; start < fresh.length; start += 20) {
      const batch = fresh.slice(start, start + 20);
      for (const thread of batch) asked.current.add(`${thread.id}:${thread.activeAt}`);
      rpc.call("thread_gists", { ids: batch.map(({ id }) => id) }).then(
        (result) => setGists((known) => new Map([...known, ...Object.entries(result.gists)])),
        (error) => {
          for (const thread of batch) asked.current.delete(`${thread.id}:${thread.activeAt}`);
          console.warn("[nested-sidebar-folders] thread summaries failed", error);
        },
      );
    }
  }, [rpc, threads]);
  return gists;
}

interface FlatStep {
  step: Step;
  depth: number;
  folded: readonly Step[];
  /** Outer tracks that carry on below this step. */
  tracks: readonly number[];
}

/** A single continuation stays on the main track; everything else branches off it. */
function flatten(root: Step, unfolded: ReadonlySet<string>): FlatStep[] {
  const flat: FlatStep[] = [];
  const active = (step: Step): boolean => step.inView || step.next.some(active);
  const visit = (step: Step, depth: number) => {
    const track = step.next.filter(({ link }) => link?.kind === "continued");
    const side = step.next.filter((next) => track.length > 1 || !track.includes(next));
    const folded = unfolded.has(step.thread.id) ? [] : side.filter((next) => !active(next));
    flat.push({ step, depth, folded, tracks: [] });
    for (const next of side) if (!folded.includes(next)) visit(next, depth + 1);
    if (track.length === 1 && track[0]) visit(track[0], depth);
  };
  visit(root, 0);
  return flat.map((item, index) => {
    const after = flat.slice(index + 1);
    const tracks = Array.from({ length: item.depth }, (_, level) => level).filter((level) => {
      const nextOuter = after.find(({ depth }) => depth <= level);
      return nextOuter?.depth === level;
    });
    return { ...item, tracks };
  });
}

function dateRange(from: number, to: number): string {
  const format = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
  const [start, end] = [format.format(from), format.format(to)];
  return start === end ? start : `${start} – ${end}`;
}

function LineCard({ line, startOpen, folderName, providers, now, rpc }: {
  line: WorkLine<ShownThread>; startOpen: boolean; folderName: (threadId: string) => string | undefined;
  providers: ReadonlyMap<string, Provider>; now: number; rpc: Rpc;
}) {
  const [open, setOpen] = useState(startOpen);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const steps = useMemo(() => (open ? flatten(line.root, unfolded) : []), [open, line.root, unfolded]);
  const gists = useGists(rpc, useMemo(() => steps.map(({ step }) => step.thread), [steps]));
  const root = line.root.thread;
  return (
    <section aria-label={shownTitle(root)} className="rounded-lg border border-border bg-card p-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex w-full min-w-0 cursor-pointer items-center gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Icon name="ChevronRight" className={cn("size-3.5 shrink-0 text-subtle-foreground transition-transform", open && "rotate-90")} aria-hidden="true" />
        <span className="min-w-0 truncate text-sm font-semibold">{shownTitle(root)}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-subtle-foreground">{folderName(root.id)}</span>
        <span className="shrink-0 text-xs tabular-nums text-subtle-foreground">
          {line.threads} threads · {line.active} active · {dateRange(root.createdAt, line.lastActiveAt)}
        </span>
      </button>
      {open && (
        <ol className="mt-2">
          {steps.map(({ step, depth, folded, tracks }) => {
            const gist = gists.get(step.thread.id);
            const ask = gist?.ask;
            return (
              <li key={step.thread.id} style={{ marginInlineStart: Math.min(depth, 4) * 20 }}
                className="relative border-l border-border pb-2 pl-4">
                {depth <= 4 && tracks.map((level) => (
                  <span key={level} aria-hidden="true" style={{ left: (level - depth) * 20 - 1 }}
                    className="absolute inset-y-0 border-l border-border" />
                ))}
                <span aria-hidden="true" className={cn("absolute -left-1 top-2.5 size-2 rounded-full border border-border",
                  step.inView ? "bg-primary" : "bg-background")} />
                <ThreadLine thread={step.thread} providers={providers} now={now} link={step.link?.kind}
                  note={step.thread.isArchived ? "archived" : undefined} />
                {ask && <p className="line-clamp-2 px-1 text-xs text-foreground">{ask}</p>}
                {gist?.reply && <p className="line-clamp-2 px-1 text-xs text-muted-foreground"><span className="text-subtle-foreground">Latest: </span>{gist.reply}</p>}
                {folded.length > 0 && (
                  <button type="button" onClick={() => setUnfolded(new Set([...unfolded, step.thread.id]))}
                    className="cursor-pointer rounded px-1 text-xs text-subtle-foreground hover:text-foreground">
                    Show {folded.length} earlier {folded.length === 1 ? "branch" : "branches"}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export function ActiveWorkPage({ subPath }: PluginNavPanelProps) {
  const [days, setDays] = useDays();
  const { rpc, folders, threads, status, map, now } = useWork(days);
  const navigate = useBbNavigate();
  const { providers: list } = experimental_useProviders();
  const providers = useMemo(() => new Map(list.map((provider) => [provider.id, provider])), [list]);
  const { cards, quiet } = useMemo(() => folderCards(map.groups), [map.groups]);
  const names = useMemo(() => new Map(folders.map((folder) => [folder.id, folder.name])), [folders]);
  const folderName = (id: string) => names.get(map.placements.get(id)?.folderId ?? "");
  const showLines = subPath === "lines";

  const waiting = threads.filter((thread) => thread.hasPendingInteraction).length;
  const running = threads.filter((thread) => isRunning(thread) && !thread.hasPendingInteraction).length;
  const unread = threads.filter((thread) => thread.isUnread && !isRunning(thread) && !thread.hasPendingInteraction).length;
  const facts = [
    `${map.active} active`,
    running > 0 && `${running} running`,
    waiting > 0 && `${waiting} waiting for you`,
    unread > 0 && `${unread} unread`,
  ].filter(Boolean);
  const shared = { providers, now, rpc };

  return (
    <div className="h-full overflow-auto p-4 md:p-5">
      <div className="mx-auto w-full max-w-6xl space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="View" value={showLines ? "lines" : "folders"}
            onChange={(view) => navigate.toPluginPanel(ACTIVE_WORK_PATH, view === "lines" ? { subPath: "lines" } : {})}
            choices={[
              { value: "folders", label: "Folders", title: "What is being worked on, by folder" },
              { value: "lines", label: `Lines of thought (${map.lines.length})`, title: "How threads grew out of each other" },
            ]} />
          <DaysPicker days={days} onChange={setDays} />
          <p className="text-xs text-muted-foreground">{facts.join(" · ")}</p>
        </div>
        {status === "error" && <p role="status" className="text-sm">Could not load threads.</p>}
        {status === "ready" && map.active === 0 && (
          <p className="text-sm text-muted-foreground">Nothing was active in this period. Choose a longer one.</p>
        )}
        {showLines ? (
          <div className="space-y-3">
            {map.lines.map((line, index) => (
              <LineCard key={line.root.thread.id} line={line} startOpen={index < LINES_OPEN} folderName={folderName} {...shared} />
            ))}
            {map.lines.length === 0 && map.active > 0 && (
              <p className="text-sm text-muted-foreground">No active thread grew out of another one in this period.</p>
            )}
          </div>
        ) : (
          <>
            <div className="columns-1 gap-3 lg:columns-2">
              {cards.map((card) => (
                <FolderCard key={card.id} name={card.name} path={card.path} rows={card.rows} quiet={card.quiet} folderId={card.id} {...shared} />
              ))}
              {map.unsorted.length > 0 && (
                <FolderCard name="Not sorted" path="" rows={map.unsorted} quiet={0} folderId={null} {...shared} />
              )}
            </div>
            {quiet.length > 0 && (
              <p className="px-1 text-xs text-subtle-foreground">
                Quiet folders: {quiet.map(({ name, count }) => `${name} (${count})`).join(", ")}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
