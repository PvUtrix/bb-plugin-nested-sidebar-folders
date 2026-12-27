import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  definePluginApp,
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_useProviders,
  experimental_useSidebarThreads,
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadActionsMenu as ThreadActionsMenu,
  experimental_THREAD_ACTION_GROUPS,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_showErrorToast,
  useBbContext,
  useBbNavigate,
  useRpc,
  useSdk,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import type {
  ExperimentalSidebarFooterDisclosureProps,
  PluginSidebarThread,
  PluginNavPanelProps,
  PluginThreadListProps,
  PluginProvidersState,
} from "@get-bb/plugin-sdk/app";
import type { Folder, SidebarView, rpcContract } from "./server";
import { Icon } from "@/components/ui/icon";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";
import { folderPins, sortedPins } from "@/lib/folder-pins";
import { makeFolderSuggester } from "@/lib/folder-suggestions";
import { useDays, useFolders, useWork, type ShownThread } from "@/lib/work-data";
import type { LinkKind, WorkGroup, WorkRow } from "@/lib/work-map";
import { ACTIVE_WORK_PATH, ActiveWorkPage, DaysPicker, LINK_LABEL } from "@/components/active-work";

const COLLAPSED_KEY = "bb-plugin-simple-sidebar-folders:collapsed";
const PINNED_GROUP = "view:pinned";
const UNSORTED_GROUP = "view:unfiled";
/** Branches beyond this many start folded under their thread. */
const BRANCHES_SHOWN = 3;
const PROJECT_DRAG_KIND = "application/x-bb-nested-project";
const THREAD_DRAG_KIND = "application/x-bb-nested-thread";
const NEW_FOLDER_CHOICE = "new-folder";
const FOLDER_COMPOSER_PATH = "new-thread";

interface CreateFolderRequest {
  threadId: string;
  parentId: string;
  choices: readonly { id: string; label: string }[];
}

const folderPickerEvents = new EventTarget();

type DropSide = "before" | "after";

function dropSide(event: DragEvent<HTMLElement>): DropSide {
  const { top, height } = event.currentTarget.getBoundingClientRect();
  return event.clientY < top + height / 2 ? "before" : "after";
}

function leftDropTarget(event: DragEvent<HTMLElement>): boolean {
  return !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget));
}

// ---------------------------------------------------------------------------
// Data

/**
 * Folded folder ids, per client. localStorage rather than plugin storage: a
 * work laptop folds Personal while a home machine folds Work, and the value
 * must be readable synchronously on first paint.
 */
function useCollapsed(): {
  collapsed: ReadonlySet<string>;
  toggle: (id: string) => void;
  expand: (id: string) => void;
  setFolded: (ids: readonly string[], folded: boolean) => void;
} {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => {
    try {
      const raw: unknown = JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? "[]");
      return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : []);
    } catch {
      return new Set();
    }
  });
  const update = useCallback((change: (next: Set<string>) => void) => {
    setCollapsed((current) => {
      const next = new Set(current);
      change(next);
      if (next.size === current.size && [...next].every((id) => current.has(id))) return current;
      try {
        window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {
        // A private window can refuse storage; folding still works this session.
      }
      return next;
    });
  }, []);
  const toggle = useCallback(
    (id: string) => update((next) => void (next.delete(id) || next.add(id))),
    [update],
  );
  const expand = useCallback((id: string) => update((next) => void next.delete(id)), [update]);
  const setFolded = useCallback(
    (ids: readonly string[], folded: boolean) => update((next) => {
      for (const id of ids) {
        if (folded) next.add(id);
        else next.delete(id);
      }
    }),
    [update],
  );
  return { collapsed, toggle, expand, setFolded };
}

function folderTree(folders: readonly Folder[], collapsed: ReadonlySet<string>) {
  const byParent = new Map<string | null, Folder[]>();
  for (const folder of folders) {
    const siblings = byParent.get(folder.parentId) ?? [];
    siblings.push(folder);
    byParent.set(folder.parentId, siblings);
  }
  const result: { folder: Folder; depth: number; visible: boolean }[] = [];
  function visit(parentId: string | null, depth: number, visible: boolean) {
    for (const folder of byParent.get(parentId) ?? []) {
      result.push({ folder, depth, visible });
      visit(folder.id, depth + 1, visible && !collapsed.has(folder.id));
    }
  }
  visit(null, 0, true);
  return result;
}

function useFolderActionData() {
  const rpc = useRpc<typeof rpcContract>();
  const folders = useFolders(rpc);
  return useMemo(() => {
    const paths = new Map<string, string>();
    const threadFolders = new Map<string, string>();
    const choices = folderTree(folders, new Set()).map(({ folder }) => {
      const parentPath = folder.parentId === null ? undefined : paths.get(folder.parentId);
      const label = parentPath ? `${parentPath} / ${folder.name}` : folder.name;
      paths.set(folder.id, label);
      for (const id of folder.threadIds) threadFolders.set(id, folder.id);
      return { id: folder.id, label };
    });
    return { rpc, folders, paths, threadFolders, choices };
  }, [folders, rpc]);
}

function useThreadFilingData() {
  const data = useFolderActionData();
  const { values } = useSettings();
  const { threads, projects } = experimental_useSidebarThreads({ experimental_lifecycles: ["active", "archived"] });
  const enabled = values?.suggestFolders !== false;
  const suggest = useMemo(() => {
    if (!enabled) return undefined;
    return makeFolderSuggester(data.folders, threads, projects, data.threadFolders);
  }, [enabled, data.folders, data.threadFolders, threads, projects]);
  return { ...data, suggest };
}

function FolderComposerPage({ subPath }: PluginNavPanelProps) {
  const { rpc, folders, paths } = useFolderActionData();
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const folder = folders.find(({ id }) => id === subPath);
  if (!folder) {
    return <p className="p-4 text-sm text-subtle-foreground">Select a folder from the sidebar to start a thread.</p>;
  }

  return (
    <section className="h-full overflow-auto p-4 md:p-6">
      <div className="mx-auto w-full max-w-3xl space-y-3">
        <div className="flex items-center gap-2 text-sm text-subtle-foreground">
          <Icon name="Folder" className="size-4 shrink-0" aria-hidden="true" />
          <span>{paths.get(folder.id)}</span>
        </div>
        <NewThreadComposer
          key={folder.id}
          draftKey={`nested-sidebar-folders:new-thread:${folder.id}`}
          defaultProjectId={folder.projectIds.length === 1 ? folder.projectIds[0] : undefined}
          focusRequest={1}
          layout="document"
          onSubmit={async (request) => {
            const thread = await sdk.threads.spawn(request);
            try {
              const { ok } = await rpc.call("thread_assign", { threadId: thread.id, folderId: folder.id });
              if (!ok) throw new Error("The folder no longer exists.");
            } catch (error) {
              report(new Error(`The thread started, but could not be filed in ${folder.name}.`, { cause: error }));
            }
            navigate.toThread(thread.id);
          }}
        />
      </div>
    </section>
  );
}

function FolderPickerOverlay() {
  const [request, setRequest] = useState<CreateFolderRequest | null>(null);
  useEffect(() => {
    const open = (event: Event) => setRequest((event as CustomEvent<CreateFolderRequest>).detail);
    folderPickerEvents.addEventListener(NEW_FOLDER_CHOICE, open);
    return () => folderPickerEvents.removeEventListener(NEW_FOLDER_CHOICE, open);
  }, []);

  return request && <CreateFolderDialog request={request} dismiss={() => setRequest(null)} />;
}

function CreateFolderDialog({ request, dismiss }: { request: CreateFolderRequest; dismiss: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const scope = usePortalScopeProps();
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState(request.parentId);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
    nameInput.current?.focus();
  }, []);

  return createPortal(
    <div {...scope} className="contents">
      <dialog ref={dialog} aria-label="New folder"
        className="fixed inset-0 m-auto w-11/12 max-w-sm rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-lg backdrop:bg-black/40"
        onKeyDownCapture={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          if (!saving) dismiss();
        }}
        onCancel={(event) => {
          event.preventDefault();
          if (!saving) dismiss();
        }}>
        <form className="space-y-3" onSubmit={async (event) => {
          event.preventDefault();
          if (saving || !name.trim()) return;
          setSaving(true);
          setMessage("");
          try {
            await rpc.call("folder_create", { name: name.trim(), parentId: parentId || null, threadId: request.threadId });
            dismiss();
          } catch (error) {
            setMessage(error instanceof Error ? error.message : "Could not create the folder.");
            setSaving(false);
          }
        }}>
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Icon name="FolderPlus" className="size-4" aria-hidden="true" />
            New folder
          </h2>
          <label className="block text-xs">
            Folder name
            <input ref={nameInput} value={name} onChange={(event) => setName(event.target.value)}
              required maxLength={80} disabled={saving}
              className="mt-1 block w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm" />
          </label>
          <label className="block text-xs">
            Parent folder
            <select value={parentId} onChange={(event) => setParentId(event.target.value)} disabled={saving}
              className="mt-1 block w-full truncate rounded-md border border-border bg-background px-2 py-1.5 text-sm">
              <option value="">Top level</option>
              {request.choices.map((folder) => <option key={folder.id} value={folder.id}>{folder.label}</option>)}
            </select>
          </label>
          {message && <p role="alert" className="text-xs text-destructive">{message}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" disabled={saving} onClick={dismiss}
              className="rounded-md px-3 py-1.5 text-xs hover:bg-state-hover">Cancel</button>
            <button type="submit" disabled={saving || !name.trim()}
              className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
              {saving ? "Creating…" : "Create and move"}
            </button>
          </div>
        </form>
      </dialog>
    </div>,
    document.body,
  );
}

function useRevealActiveFolder(
  folders: readonly Folder[],
  threadFolder: (threadId: string) => string | undefined,
  expand: (id: string) => void,
) {
  const { projectId, threadId } = useBbContext();
  const revealed = useRef<string | null>(null);
  const placedIn = threadId === null ? undefined : threadFolder(threadId);
  useEffect(() => {
    const key = threadId === null ? projectId : `${threadId}:${placedIn ?? ""}`;
    if (key === null || key === revealed.current || folders.length === 0) return;
    revealed.current = key;
    const owner = folders.find((folder) => folder.id === placedIn)
      ?? folders.find((folder) => projectId !== null && folder.projectIds.includes(projectId));
    for (let folder = owner; folder; folder = folders.find((candidate) => candidate.id === folder?.parentId)) {
      expand(folder.id);
    }
  }, [projectId, threadId, placedIn, folders, expand]);
}

interface MenuState {
  folderId: string;
  anchor: DOMRect;
}

function FolderHeader({
  folder,
  collapsed,
  active,
  quiet,
  needsYou,
  editing,
  onToggle,
  onOpenMenu,
  onRename,
  onCancelRename,
}: {
  folder: Folder;
  collapsed: boolean;
  active: number;
  quiet: number;
  needsYou: boolean;
  editing: boolean;
  onToggle: () => void;
  onOpenMenu: (anchor: DOMRect) => void;
  onRename: (name: string) => void;
  onCancelRename: () => void;
}) {
  const label = (
    <>
      <Icon
        name="ChevronRight"
        aria-hidden="true"
        className={cn("size-3 shrink-0 transition-transform duration-150", !collapsed && "rotate-90")}
      />
      {editing ? (
        <NameInput initial={folder.name} onSubmit={onRename} onCancel={onCancelRename} />
      ) : (
        <span className="min-w-0 truncate">{folder.name}</span>
      )}
      {collapsed ? (
        <span title={quiet > 0 ? `${active} in view, ${quiet} quiet` : undefined}
          className="shrink-0 normal-case tracking-normal text-subtle-foreground tabular-nums">
          {active}
        </span>
      ) : null}
      {collapsed && needsYou ? (
        <span
          className="size-1.5 shrink-0 rounded-full bg-primary"
          title="A thread in this folder needs you"
        />
      ) : null}
    </>
  );
  return (
    <div className="group/folder flex h-7 items-center rounded-md pl-1 text-xs font-semibold uppercase tracking-wider text-foreground select-none hover:bg-state-hover">
      {editing ? (
        <div className="flex min-w-0 flex-1 items-center gap-1">{label}</div>
      ) : (
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={onToggle}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 text-left uppercase outline-none"
        >
          {label}
        </button>
      )}
      <button
        type="button"
        aria-label={`${folder.name} folder options`}
        onClick={(event) => onOpenMenu(event.currentTarget.getBoundingClientRect())}
        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-subtle-foreground opacity-0 outline-none hover:bg-state-hover hover:text-muted-foreground focus-visible:opacity-100 group-hover/folder:opacity-100 pointer-coarse:opacity-100"
      >
        <Icon name="MoreHorizontal" className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * The one-line name field, shared by renaming a folder and naming a new one.
 * Enter keeps it, Escape drops it, and clicking away keeps whatever was typed
 * — the same bargain bb's own inline rename makes.
 */
function NameInput({
  initial,
  placeholder,
  label = "Folder name",
  maxLength = 80,
  allowEmpty = false,
  onSubmit,
  onCancel,
}: {
  initial: string;
  placeholder?: string;
  label?: string;
  maxLength?: number;
  allowEmpty?: boolean;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (submit: boolean) => {
    if (done.current) return;
    done.current = true;
    const name = value.trim();
    if (submit && (allowEmpty || name !== "") && name !== initial) onSubmit(name);
    else onCancel();
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") finish(true);
    if (event.key === "Escape") finish(false);
  };
  return (
    <input
      autoFocus
      value={value}
      maxLength={maxLength}
      placeholder={placeholder}
      aria-label={label}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => finish(true)}
      onFocus={(event) => event.currentTarget.select()}
      onPointerDown={(event) => event.stopPropagation()}
      className="h-5 min-w-0 flex-1 rounded-sm bg-background px-1 text-xs font-normal normal-case tracking-normal text-foreground outline-none ring-1 ring-ring placeholder:text-subtle-foreground"
    />
  );
}

/**
 * The always-present way to add a folder, at the end of the list.
 *
 * It creates nothing until a name is confirmed: the old flow made a folder
 * called "New folder" first and asked for its name second, which left junk
 * behind whenever the naming was abandoned.
 */
function NewFolderRow({ onCreate }: { onCreate: (name: string) => void }) {
  const [naming, setNaming] = useState(false);
  if (naming) {
    return (
      <div className="flex h-7 items-center gap-1 rounded-md pl-1 pr-2 text-[11px] font-semibold uppercase tracking-wider text-foreground">
        <Icon name="FolderPlus" className="size-3 shrink-0 text-subtle-foreground" aria-hidden="true" />
        <NameInput
          initial=""
          placeholder="Folder name"
          onSubmit={(name) => {
            setNaming(false);
            onCreate(name);
          }}
          onCancel={() => setNaming(false)}
        />
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => setNaming(true)}
      className="flex h-7 w-full cursor-pointer items-center gap-1 rounded-md pl-1 text-[11px] font-medium uppercase tracking-wider text-subtle-foreground outline-none hover:bg-state-hover hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
    >
      <Icon name="FolderPlus" className="size-3 shrink-0" aria-hidden="true" />
      New folder
    </button>
  );
}

function MenuItem({
  children,
  onSelect,
  destructive = false,
  disabled = false,
}: {
  children: ReactNode;
  onSelect: () => void;
  destructive?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-state-hover focus-visible:bg-state-hover disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent",
        destructive && "text-destructive",
      )}
    >
      {children}
    </button>
  );
}

function FolderMenu({
  menu,
  folders,
  onClose,
  onRename,
  onMove,
  onDelete,
  onNewFolder,
  onNewThread,
  onWords,
  onReparent,
  threadChoices,
  onFileThread,
  projectChoices,
  onFileProject,
  collapsed,
  onSetFolded,
}: {
  menu: MenuState;
  folders: readonly Folder[];
  onClose: () => void;
  onRename: () => void;
  onMove: (direction: "up" | "down") => void;
  onDelete: () => void;
  onNewFolder: () => void;
  onNewThread: () => void;
  onWords: () => void;
  onReparent: (parentId: string | null) => void;
  threadChoices: readonly { id: string; displayTitle: string }[];
  onFileThread: (threadId: string) => void;
  projectChoices: readonly { id: string; name: string }[];
  onFileProject: (projectId: string) => void;
  collapsed: ReadonlySet<string>;
  onSetFolded: (ids: readonly string[], folded: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const scope = usePortalScopeProps();
  const folder = folders.find((candidate) => candidate.id === menu.folderId);
  const siblings = folders.filter((candidate) => candidate.parentId === folder?.parentId);
  const index = folder ? siblings.indexOf(folder) : -1;
  const descendants = new Set([menu.folderId]);
  for (const { folder: candidate } of folderTree(folders, new Set())) {
    if (candidate.parentId !== null && descendants.has(candidate.parentId)) descendants.add(candidate.id);
  }

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose]);

  // Keep the menu on screen: below the button, flipped up if it would overflow.
  const [position, setPosition] = useState({ left: menu.anchor.left, top: menu.anchor.bottom + 4 });
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const { width, height } = element.getBoundingClientRect();
    const left = Math.max(8, Math.min(menu.anchor.left, window.innerWidth - width - 8));
    const below = menu.anchor.bottom + 4;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, menu.anchor.top - height - 4) : below;
    setPosition({ left, top });
  }, [menu.anchor]);

  if (folder === undefined) return null;
  const branchIds = [...descendants];
  const select = (action: () => void) => () => {
    onClose();
    action();
  };

  return createPortal(
    <div {...scope} className="contents">
      <div
        ref={ref}
        role="menu"
        style={{ left: position.left, top: position.top }}
        className="fixed z-50 w-48 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
      >
        <MenuItem onSelect={select(onNewThread)}>New thread here</MenuItem>
        <MenuItem disabled={branchIds.every((id) => collapsed.has(id))}
          onSelect={select(() => onSetFolded(branchIds, true))}>
          Collapse all
        </MenuItem>
        <MenuItem disabled={branchIds.every((id) => !collapsed.has(id))}
          onSelect={select(() => onSetFolded(branchIds, false))}>
          Expand all
        </MenuItem>
        <MenuItem onSelect={select(onNewFolder)}>New subfolder</MenuItem>
        <label className="block px-2 py-1 text-xs">
          File thread
          <select className="mt-1 w-full rounded border border-border bg-background"
            value="" onChange={(event) => select(() => onFileThread(event.target.value))()}>
            <option value="" disabled>Choose thread…</option>
            {threadChoices.map((thread) => (
              <option key={thread.id} value={thread.id}>{thread.displayTitle}</option>
            ))}
          </select>
        </label>
        <label className="block px-2 py-1 text-xs">
          File project
          <select className="mt-1 w-full rounded border border-border bg-background"
            value="" onChange={(event) => select(() => onFileProject(event.target.value))()}>
            <option value="" disabled>Choose project…</option>
            {projectChoices.map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </select>
        </label>
        <label className="block px-2 py-1 text-xs">
          Move to folder
          <select className="mt-1 w-full rounded border border-border bg-background"
            value={folder.parentId ?? ""} onChange={(event) => select(() => onReparent(event.target.value || null))()}>
            <option value="">Top level</option>
            {folderTree(folders, new Set()).filter(({ folder: target }) => !descendants.has(target.id)).map(({ folder: target, depth }) => (
              <option key={target.id} value={target.id}>{"· ".repeat(depth)}{target.name}</option>
            ))}
          </select>
        </label>
        <MenuItem onSelect={select(onWords)}>Auto-sort words…</MenuItem>
        <MenuItem onSelect={select(onRename)}>Rename</MenuItem>
        <MenuItem disabled={index === 0} onSelect={select(() => onMove("up"))}>
          Move up
        </MenuItem>
        <MenuItem disabled={index === siblings.length - 1} onSelect={select(() => onMove("down"))}>
          Move down
        </MenuItem>
        <MenuItem destructive onSelect={select(onDelete)}>
          Delete folder
        </MenuItem>
      </div>
    </div>,
    document.body,
  );
}

function report(error: unknown) {
  experimental_showErrorToast({ error, fallbackMessage: "Could not update the sidebar." });
}

function ViewPicker({ dismiss }: ExperimentalSidebarFooterDisclosureProps) {
  const rpc = useRpc<typeof rpcContract>();
  const [busy, setBusy] = useState(false);
  const select = (view: SidebarView) => {
    setBusy(true);
    rpc.call("view_set", { view }).then(dismiss, report).finally(() => setBusy(false));
  };

  return (
    <div aria-label="Sidebar views" className="min-w-36 p-1">
      <MenuItem disabled={busy} onSelect={() => select("folders")}>Nested Folders</MenuItem>
      <MenuItem disabled={busy} onSelect={() => select("recent")}>Recent Activity</MenuItem>
      <MenuItem disabled={busy} onSelect={() => select("projects")}>Projects</MenuItem>
      <MenuItem disabled={busy} onSelect={() => select("sections")}>Sections</MenuItem>
    </div>
  );
}

function ThreadRow({
  thread, provider, active, shortcut, onNavigate, onRemove, onKeep, drag, link, runs = 0, branches,
}: {
  thread: PluginSidebarThread;
  provider?: PluginProvidersState["providers"][number];
  active: boolean;
  shortcut: boolean;
  onNavigate: () => void;
  onRemove?: () => void;
  /** Files an automatically placed thread where it is shown. */
  onKeep?: () => void;
  link?: LinkKind;
  /** Older runs of the same automation behind this row. */
  runs?: number;
  /** Set when the thread's branches can fold. */
  branches?: { count: number; open: boolean; needsYou: boolean; toggle: () => void };
  drag?: { start: (threadId: string) => void; place?: (side: DropSide) => void };
}) {
  const navigate = useBbNavigate();
  const [hoverSide, setHoverSide] = useState<DropSide | null>(null);
  return (
    <div
      className={cn("group relative flex min-w-0 items-center gap-0.5 rounded-md px-1 hover:bg-state-hover",
        active && "bg-state-hover", drag && "cursor-grab",
        drag?.place && hoverSide && "after:pointer-events-none after:absolute after:inset-x-0 after:h-0.5 after:bg-primary",
        hoverSide === "before" ? "after:top-0" : "after:bottom-0")}
      draggable={drag !== undefined}
      onDragStart={drag && ((event) => {
        event.dataTransfer.setData(THREAD_DRAG_KIND, thread.id);
        event.dataTransfer.effectAllowed = "move";
        drag.start(thread.id);
      })}
      onDragOver={drag?.place && ((event) => {
        if (!event.dataTransfer.types.includes(THREAD_DRAG_KIND)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setHoverSide(dropSide(event));
      })}
      onDragLeave={drag && ((event) => {
        if (leftDropTarget(event)) setHoverSide(null);
      })}
      onDrop={drag?.place && ((event) => {
        if (!event.dataTransfer.getData(THREAD_DRAG_KIND)) return;
        event.preventDefault();
        event.stopPropagation();
        setHoverSide(null);
        drag.place?.(dropSide(event));
      })}
    >
      {link && (
        <Icon name={link === "sub" ? "CornerDownRight" : link === "fork" ? "Fork" : "ArrowTurnForward"}
          className="size-2.5 shrink-0 text-subtle-foreground" aria-label={LINK_LABEL[link]} />
      )}
      <ProviderIcon providerKind="agent" provider={provider ?? { id: thread.providerId }}
        className="size-3.5 shrink-0" aria-label={provider?.displayName ?? thread.providerId} />
      <a
        href={thread.href}
        draggable={drag ? false : undefined}
        title={thread.displayTitle}
        aria-current={active ? "page" : undefined}
        data-sidebar-thread-shortcut-target={shortcut ? "" : undefined}
        data-sidebar-thread-id={shortcut ? thread.id : undefined}
        className="min-w-0 flex-1 truncate px-1 py-1 text-xs text-foreground aria-[current=page]:font-semibold"
        onClick={(event) => {
          if (event.button !== 0 || event.altKey || event.shiftKey) return;
          event.preventDefault();
          navigate.toThread(thread.id, { split: event.metaKey || event.ctrlKey });
          onNavigate();
        }}
      >
        {thread.displayTitle}
      </a>
      {runs > 0 && <span className="shrink-0 text-xs text-subtle-foreground" title={`${runs} earlier runs`}>+{runs}</span>}
      {branches && (
        <button type="button" aria-expanded={branches.open} onClick={branches.toggle}
          aria-label={`${branches.open ? "Hide" : "Show"} ${branches.count} branches of ${thread.displayTitle}`}
          className="flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 text-xs tabular-nums text-subtle-foreground hover:text-foreground">
          {!branches.open && branches.needsYou && <span className="size-1.5 rounded-full bg-primary" title="A branch needs you" />}
          {branches.count}
          <Icon name="ChevronRight" className={cn("size-3", branches.open && "rotate-90")} aria-hidden="true" />
        </button>
      )}
      <ThreadStatusGlyph indicator={thread.indicator} archived={thread.isArchived} size="compact" />
      {onRemove && (
        <button type="button" aria-label={`Remove ${thread.displayTitle} from folder`}
          className="sr-only shrink-0 px-1 text-subtle-foreground focus:not-sr-only group-hover:not-sr-only pointer-coarse:not-sr-only"
          onClick={onRemove}>×</button>
      )}
      {onKeep && (
        <button type="button" title="Placed here automatically. Click to keep it here."
          aria-label={`Keep ${thread.displayTitle} in this folder`}
          className="sr-only shrink-0 px-1 text-subtle-foreground focus:not-sr-only group-hover:not-sr-only pointer-coarse:not-sr-only"
          onClick={onKeep}>✓</button>
      )}
      <ThreadActionsMenu
        thread={thread}
        trigger={(props) => (
          <button {...props} type="button" aria-label={`Actions for ${thread.displayTitle}`}
            className="shrink-0 rounded p-0.5 text-subtle-foreground opacity-0 group-hover:opacity-100 focus:opacity-100 pointer-coarse:opacity-100">
            <Icon name="MoreHorizontal" className="size-3.5" aria-hidden="true" />
          </button>
        )}
      />
    </div>
  );
}

function ThreadGroup({
  title, folded, onToggle, children,
}: {
  title: string;
  folded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <button
        type="button"
        className="flex h-7 w-full items-center gap-1 rounded-md px-1 text-left text-xs font-semibold hover:bg-state-hover"
        aria-expanded={!folded}
        onClick={onToggle}
      >
        <Icon name="ChevronRight" className={cn("size-3", !folded && "rotate-90")} aria-hidden="true" />
        {title}
      </button>
      {!folded && <div className="pl-3">{children}</div>}
    </section>
  );
}

type Row = WorkRow<ShownThread>;
type Group = WorkGroup<ShownThread>;

const wantsYou = (thread: PluginSidebarThread | undefined) => thread !== undefined && (thread.hasPendingInteraction || thread.isUnread);
const rowWantsYou = (row: Row): boolean => wantsYou(row.thread.live) || row.branches.some(rowWantsYou);
const groupWantsYou = (group: Group): boolean => group.rows.some(rowWantsYou) || group.groups.some(groupWantsYou);
const branchCount = (row: Row): number => row.branches.reduce((sum, branch) => sum + 1 + branchCount(branch), 0);
const holds = (row: Row, id: string | null): boolean => row.branches.some((branch) => branch.thread.id === id || holds(branch, id));

function SidebarFolders({ activeThreadId, onNavigate }: PluginThreadListProps) {
  const sdk = useSdk();
  const [days, setDays] = useDays();
  const showAll = days === null;
  const { rpc, folders, threads: activeThreads, projects, status, map } = useWork(days);
  const { collapsed, toggle, expand, setFolded } = useCollapsed();
  useRevealActiveFolder(folders, (id) => map.placements.get(id)?.folderId, expand);
  const navigate = useBbNavigate();
  const { providers } = experimental_useProviders();
  const providersById = new Map(providers.map((provider) => [provider.id, provider]));
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [namingParent, setNamingParent] = useState<string | null>(null);
  const [wordsFor, setWordsFor] = useState<string | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [hoverFolderId, setHoverFolderId] = useState<string | null>(null);

  const byId = new Map(activeThreads.map((thread) => [thread.id, thread]));
  const draggedThread = draggedId === null ? undefined : byId.get(draggedId);
  const byProject = new Map(projects.map((project) => [project.id, project]));
  const pinned = sortedPins(activeThreads);
  const pinOrder = new Map(pinned.map((thread, index) => [thread.id, index]));
  const pinsByFolder = folderPins(folders, activeThreads);

  // Folders with nothing in view stay out of the way until All is chosen.
  const visibleGroups: Group[] = [];
  const collect = (groups: readonly Group[]) => {
    for (const group of groups) {
      const inUse = group.active > 0 || group.folder.id === namingParent || group.folder.id === wordsFor || group.folder.id === editingId;
      if (!showAll && !inUse) continue;
      visibleGroups.push(group);
      if (!collapsed.has(group.folder.id)) collect(group.groups);
    }
  };
  collect(map.groups);

  const createFolder = (name: string, parentId?: string) => {
    rpc.call("folder_create", { name, parentId }).catch(report);
  };
  const assignProject = (projectId: string, folderId: string | null) => {
    if (!byProject.has(projectId)) return;
    if (folderId !== null) expand(folderId);
    rpc.call("project_assign", { projectId, folderId }).catch(report);
  };
  const closeMenu = useCallback(() => setMenu(null), []);

  const endDrag = () => {
    setDraggedId(null);
    setHoverFolderId(null);
  };
  const placeInFolder = (threadId: string, folderId: string, position?: { anchorId: string; side: DropSide }) => {
    endDrag();
    rpc.call("thread_assign", position ? { threadId, folderId, position } : { threadId, folderId }).then(({ ok }) => {
      if (!ok) throw new Error("The drop target moved or was removed. Try again.");
      expand(folderId);
    }).catch(report);
  };
  const placePin = (threadId: string, anchorId: string, side: DropSide) => {
    endDrag();
    const otherPins = pinned.filter((thread) => thread.id !== threadId);
    const anchorIndex = otherPins.findIndex((thread) => thread.id === anchorId);
    if (anchorIndex === -1) return;
    const index = anchorIndex + (side === "after" ? 1 : 0);
    sdk.threads.reorderPinned({
      threadId,
      previousThreadId: otherPins[index - 1]?.id ?? null,
      nextThreadId: otherPins[index]?.id ?? null,
    }).catch(report);
  };
  const row = (
    thread: PluginSidebarThread,
    shortcut: boolean,
    folder?: { id: string; direct: boolean },
    extra?: { link?: LinkKind; runs: number; keep: boolean; branches?: Parameters<typeof ThreadRow>[0]["branches"] },
  ) => {
    let place: ((side: DropSide) => void) | undefined;
    if (draggedThread && draggedThread.id !== thread.id && draggedThread.isPinned === thread.isPinned) {
      if (thread.isPinned) {
        place = (side) => placePin(draggedThread.id, thread.id, side);
      } else if (folder?.direct && showAll) {
        // Only All keeps the hand-made order; shorter periods sort by activity.
        place = (side) => placeInFolder(draggedThread.id, folder.id, { anchorId: thread.id, side });
      }
    }
    return (
      <ThreadRow key={thread.id} thread={thread} provider={providersById.get(thread.providerId)}
        active={activeThreadId === thread.id} shortcut={shortcut} onNavigate={onNavigate}
        drag={{ start: setDraggedId, place }}
        link={extra?.link} runs={extra?.runs} branches={extra?.branches}
        onKeep={folder && extra?.keep ? () => placeInFolder(thread.id, folder.id) : undefined}
        onRemove={folder?.direct ? () => {
          rpc.call("thread_assign", { threadId: thread.id, folderId: null }).catch(report);
        } : undefined} />
    );
  };

  const workRow = (item: Row, folderId: string | null): ReactNode => {
    const thread = item.thread.live;
    if (!thread) return null;
    const count = branchCount(item);
    const key = `branches:${thread.id}`;
    // The stored set marks a change from the default, which depends on how many there are.
    const open = holds(item, activeThreadId) || (count <= BRANCHES_SHOWN) !== collapsed.has(key);
    const filed = item.placedBy === "filed";
    return (
      <div key={thread.id}>
        {row(thread, !thread.isPinned, folderId === null ? undefined : { id: folderId, direct: filed }, {
          link: item.link?.kind,
          runs: item.earlierRuns.length,
          keep: !filed,
          branches: count > 0
            ? { count, open, needsYou: item.branches.some(rowWantsYou), toggle: () => toggle(key) }
            : undefined,
        })}
        {open && count > 0 && (
          <div className="ml-2.5 border-l border-border pl-1">{item.branches.map((branch) => workRow(branch, folderId))}</div>
        )}
      </div>
    );
  };
  const orderRows = (folder: Folder, rows: readonly Row[]): Row[] => {
    const manual = new Map(folder.threadIds.map((id, index) => [id, index]));
    return [...rows].sort((a, b) =>
      (pinOrder.get(a.thread.id) ?? Infinity) - (pinOrder.get(b.thread.id) ?? Infinity) || 0
      || (showAll ? (manual.get(a.thread.id) ?? Infinity) - (manual.get(b.thread.id) ?? Infinity) || 0 : 0));
  };
  const openCount = activeThreads.length;

  return (
    <div className="min-w-0 space-y-2 px-2 pb-3" aria-label="Nested Folders" onDragEnd={endDrag}>
      <div className="flex items-center justify-between gap-1 px-1">
        <DaysPicker days={days} onChange={setDays} />
        <button type="button" title="Open the Active work page"
          onClick={() => {
            navigate.toPluginPanel(ACTIVE_WORK_PATH);
            onNavigate();
          }}
          className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground outline-none hover:bg-state-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring">
          Overview
          <Icon name="ArrowRight" className="size-3" aria-hidden="true" />
        </button>
      </div>
      {status === "error" && <p role="status" className="px-1 text-xs">Could not load threads.</p>}
      {pinned.length > 0 && (
        <ThreadGroup title="Pinned" folded={collapsed.has(PINNED_GROUP)} onToggle={() => toggle(PINNED_GROUP)}>
          {pinned.map((thread) => row(thread, true))}
        </ThreadGroup>
      )}
      {visibleGroups.map((group) => {
        const { depth } = group;
        const folder = folders.find(({ id }) => id === group.folder.id);
        if (!folder) return null;
        const isCollapsed = collapsed.has(folder.id);
        // In All, pins filed deeper also show in every folder above them.
        const pinnedBelow = !showAll ? [] : (pinsByFolder.get(folder.id) ?? []).filter((id) => !folder.threadIds.includes(id));
        return (
          <section key={folder.id} aria-label={folder.name} style={{ paddingInlineStart: depth * 12 }}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes(PROJECT_DRAG_KIND)) event.preventDefault();
            }}
            onDrop={(event) => {
              const projectId = event.dataTransfer.getData(PROJECT_DRAG_KIND);
              if (!projectId) return;
              event.preventDefault();
              assignProject(projectId, folder.id);
            }}>
            <div className={cn("rounded-md", hoverFolderId === folder.id && "ring-1 ring-inset ring-primary")}
              onDragOver={(event) => {
                if (!draggedThread || !event.dataTransfer.types.includes(THREAD_DRAG_KIND)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setHoverFolderId(folder.id);
              }}
              onDragLeave={(event) => {
                if (leftDropTarget(event)) setHoverFolderId(null);
              }}
              onDrop={(event) => {
                if (!draggedThread || event.dataTransfer.getData(THREAD_DRAG_KIND) !== draggedThread.id) return;
                event.preventDefault();
                event.stopPropagation();
                placeInFolder(draggedThread.id, folder.id);
              }}>
              <FolderHeader
                folder={folder}
                collapsed={isCollapsed}
                active={group.active}
                quiet={group.quiet}
                needsYou={groupWantsYou(group)}
                editing={editingId === folder.id}
                onToggle={() => toggle(folder.id)}
                onOpenMenu={(anchor) => setMenu({ folderId: folder.id, anchor })}
                onRename={(name) => {
                  setEditingId(null);
                  rpc.call("folder_rename", { id: folder.id, name }).catch(report);
                }}
                onCancelRename={() => setEditingId(null)}
              />
            </div>
            {!isCollapsed && (
              <div className="pl-3">
                {pinnedBelow.map((id) => {
                  const thread = byId.get(id);
                  return thread && row(thread, false);
                })}
                {orderRows(folder, group.rows).map((item) => workRow(item, folder.id))}
                {showAll && folder.projectIds.map((projectId) => {
                  const project = byProject.get(projectId);
                  if (!project) return null;
                  return (
                    <div key={projectId} className="group flex items-center rounded-md px-1 hover:bg-state-hover"
                      draggable onDragStart={(event) => {
                        event.dataTransfer.setData(PROJECT_DRAG_KIND, projectId);
                        event.dataTransfer.effectAllowed = "move";
                      }}>
                      <a href={project.href} title={`New thread in project ${project.name}`}
                        className="flex min-w-0 flex-1 items-center gap-1 truncate py-1 text-xs text-subtle-foreground"
                        onClick={(event) => {
                          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                          event.preventDefault();
                          navigate.toCompose({ projectId, focusPrompt: true });
                          onNavigate();
                        }}>
                        <Icon name="FolderGit" className="size-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{project.name}</span>
                      </a>
                      <button type="button" aria-label={`Remove project ${project.name} from folder`}
                        className="shrink-0 px-1 text-subtle-foreground opacity-0 group-hover:opacity-100 focus:opacity-100 pointer-coarse:opacity-100"
                        onClick={() => assignProject(projectId, null)}>×</button>
                    </div>
                  );
                })}
              </div>
            )}
            {wordsFor === folder.id && (
              <div className="space-y-1 py-1 pl-4 text-xs text-subtle-foreground">
                <p>Threads with these words appear here. Separate with commas; leave empty to use the folder’s name.</p>
                <div className="flex h-6 items-center">
                  <NameInput initial={folder.words.join(", ")} placeholder="kiosk, ticket hall" label={`Auto-sort words for ${folder.name}`}
                    maxLength={1000} allowEmpty
                    onSubmit={(text) => {
                      setWordsFor(null);
                      const words = text.split(",").map((word) => word.trim()).filter(Boolean);
                      rpc.call("folder_words", { id: folder.id, words }).catch(report);
                    }}
                    onCancel={() => setWordsFor(null)} />
                </div>
              </div>
            )}
            {namingParent === folder.id && (
              <div className="flex h-7 items-center pl-4">
                <NameInput initial="" placeholder="Subfolder name"
                  onSubmit={(name) => { setNamingParent(null); createFolder(name, folder.id); }}
                  onCancel={() => setNamingParent(null)} />
              </div>
            )}
          </section>
        );
      })}
      {map.unsorted.length > 0 && (
        <ThreadGroup title="Not sorted" folded={collapsed.has(UNSORTED_GROUP)} onToggle={() => toggle(UNSORTED_GROUP)}>
          {map.unsorted.map((item) => workRow(item, null))}
        </ThreadGroup>
      )}
      {!showAll && status === "ready" && openCount > map.active && (
        <button type="button" onClick={() => setDays(null)}
          className="w-full cursor-pointer rounded-md px-1 py-1 text-left text-xs text-subtle-foreground hover:bg-state-hover hover:text-foreground">
          {openCount - map.active} quiet threads hidden. Show all
        </button>
      )}
      <NewFolderRow onCreate={createFolder} />
      {menu !== null && (
        <FolderMenu
          menu={menu}
          folders={folders}
          onClose={closeMenu}
          onRename={() => setEditingId(menu.folderId)}
          onNewFolder={() => { expand(menu.folderId); setNamingParent(menu.folderId); }}
          onWords={() => { expand(menu.folderId); setWordsFor(menu.folderId); }}
          onNewThread={() => navigate.toPluginPanel(FOLDER_COMPOSER_PATH, { subPath: menu.folderId })}
          threadChoices={activeThreads}
          projectChoices={projects}
          onFileProject={(id) => assignProject(id, menu.folderId)}
          collapsed={collapsed}
          onSetFolded={setFolded}
          onFileThread={(threadId) => {
            expand(menu.folderId);
            rpc.call("thread_assign", { threadId, folderId: menu.folderId }).catch(report);
          }}
          onReparent={(parentId) => {
            if (parentId !== null) expand(parentId);
            rpc.call("folder_reparent", { id: menu.folderId, parentId }).catch(report);
          }}
          onMove={(direction) => rpc.call("folder_move", { id: menu.folderId, direction }).catch(report)}
          onDelete={() => rpc.call("folder_delete", { id: menu.folderId }).catch(report)}
        />
      )}
    </div>
  );
}

function lastActivity(thread: PluginSidebarThread): number {
  return thread.parentThreadId === null
    ? thread.latestAttentionAt
    : Math.max(thread.latestAttentionAt, thread.experimental_statusChangedAt);
}

function RecentActivity({ activeThreadId, onNavigate }: PluginThreadListProps) {
  const [filter, setFilter] = useState<"active" | "archived" | "all">("active");
  const { threads, status, experimental_archived: archive } = experimental_useSidebarThreads({
    experimental_lifecycles: filter === "all" ? ["active", "archived"] : [filter],
  });
  const { providers } = experimental_useProviders();
  const providersById = new Map(providers.map((provider) => [provider.id, provider]));
  const ordered = threads
    .filter((thread) => !thread.isHidden && (filter === "all" || thread.isArchived === (filter === "archived")))
    .sort((a, b) => lastActivity(b) - lastActivity(a) || b.createdAt - a.createdAt);

  return (
    <section aria-label="Recent Activity" className="min-w-0 px-2 pb-3">
      <div className="flex items-center justify-between gap-2 px-1 pb-1">
        <h2 className="text-xs font-semibold">Recent Activity</h2>
        <select aria-label="Filter threads" value={filter}
          onChange={(event) => {
            const value = event.target.value;
            if (value === "active" || value === "archived" || value === "all") setFilter(value);
          }}
          className="rounded border border-border bg-background px-1 py-0.5 text-xs">
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="all">All</option>
        </select>
      </div>
      {ordered.map((thread) => (
        <ThreadRow key={thread.id} thread={thread} provider={providersById.get(thread.providerId)}
          active={thread.id === activeThreadId} shortcut onNavigate={onNavigate} />
      ))}
      {(status === "error" || archive?.status === "error") && (
        <p role="status" className="px-1 text-xs">Could not load threads.</p>
      )}
      {status === "ready" && ordered.length === 0 && !archive?.hasNextPage && (
        <p className="px-1 py-1 text-xs text-subtle-foreground">No threads to show.</p>
      )}
      {archive?.hasNextPage && (
        <button type="button" className="rounded px-1 py-1 text-xs hover:bg-state-hover"
          disabled={archive.isFetchingNextPage} onClick={() => archive.fetchNextPage().catch(report)}>
          {archive.isFetchingNextPage ? "Loading…" : "Show more archived"}
        </button>
      )}
    </section>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: FOLDER_COMPOSER_PATH,
    path: FOLDER_COMPOSER_PATH,
    title: "New thread",
    icon: "Folder",
    component: FolderComposerPage,
    experimental_hideFromNavigation: true,
  });
  app.slots.navPanel({
    id: ACTIVE_WORK_PATH,
    path: ACTIVE_WORK_PATH,
    title: "Active work",
    icon: "Layers",
    component: ActiveWorkPage,
  });
  app.slots.experimental_appOverlay({ id: "folder-picker", component: FolderPickerOverlay });
  app.slots.experimental_threadAction({
    id: "move-to-folder",
    title: "Move to folder",
    icon: "Folder",
    group: experimental_THREAD_ACTION_GROUPS.organize,
    order: 200,
    useData: useThreadFilingData,
    item: ({ thread, data }) => {
      if (thread.isHidden) return null;
      const current = data.threadFolders.get(thread.id) ?? "unfiled";
      const suggested = data.suggest?.(thread);
      const suggestedPath = suggested && data.paths.get(suggested);
      return {
        label: "Move to folder",
        icon: "Folder",
        detail: data.paths.get(current) ?? "Unfiled",
        choices: {
          items: [
            ...(suggested && suggestedPath
              ? [{ id: suggested, label: `Suggested · ${suggestedPath}`, icon: "Star", selected: suggested === current }]
              : []),
            { id: NEW_FOLDER_CHOICE, label: "New folder…", icon: "FolderPlus" },
            ...data.choices
              .filter(({ id }) => id !== suggested)
              .map((choice) => ({ ...choice, selected: choice.id === current })),
            { id: "unfiled", label: "Unfiled", selected: current === "unfiled" },
          ],
        },
        run: async ({ value }) => {
          if (!value || value === current) return;
          if (value === NEW_FOLDER_CHOICE) {
            folderPickerEvents.dispatchEvent(new CustomEvent<CreateFolderRequest>(NEW_FOLDER_CHOICE, {
              detail: { threadId: thread.id, parentId: current === "unfiled" ? "" : current, choices: data.choices },
            }));
            return;
          }
          try {
            const result = await data.rpc.call("thread_assign", {
              threadId: thread.id,
              folderId: value === "unfiled" ? null : value,
            });
            if (!result.ok) throw new Error("That folder no longer exists.");
          } catch (error) {
            report(error);
          }
        },
      };
    },
  });
  app.slots.experimental_threadList({
    id: "folders",
    title: "Nested Folders",
    description: "What is being worked on now, sorted into your folders.",
    component: SidebarFolders,
  });
  app.slots.experimental_threadList({
    id: "recent",
    title: "Recent Activity",
    description: "See the latest thread activity across projects.",
    component: RecentActivity,
  });
  app.experimental_sidebarFooter.register({
    kind: "disclosure",
    id: "views",
    label: "Sidebar views",
    icon: "Folder",
    component: ViewPicker,
  });
});
