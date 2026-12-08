# Nested Sidebar Folders

Organize threads and project shortcuts in a dedicated BB sidebar. Folders can contain subfolders, threads, and project shortcuts.

<img src="screenshots/nested-folders.jpg" width="405" alt="BB sidebar with Codex, Claude Code, and Pi icons beside fictional threads in three levels of folders">

*Example workspace with fictional projects and threads.*

Click a folder to fold or unfold its contents. A folded folder shows a dot when a thread anywhere beneath it needs you.

## Install

Search for **Nested Sidebar Folders** in the BB Community marketplace after
the release is listed. You can also install the tagged release from GitHub.

```sh
bb plugin install git:https://github.com/PvUtrix/bb-plugin-nested-sidebar-folders.git@v0.3.0
```

Requires BB 0.51 or later and BB Plugin SDK 0.6.216 or later.

## Use

Select **Nested Folders** under **Settings → Appearance → Sidebar**, or use
**Sidebar views** in the sidebar footer to switch between Nested Folders,
Recent Activity, Projects, and Sections. Recent Activity shows one list, newest
activity first, with Active, Archived, and All filters. Projects and Sections
use BB's bundled thread list.

The Nested Folders list shows threads at their explicitly filed locations.
Unfiled threads appear together below the folders. Project entries are
shortcuts for starting threads in those projects.

- Drag a thread above or below another thread to set its position, including across folders. Drop it on a folder heading to file it at the end of that folder. Drag between pinned rows to update their shared order.
- Choose **New thread here** in a folder’s **⋯** menu. The composer shows the destination above the prompt. Pick a project or personal workspace, then send to create the thread in that folder.
- A folder’s **⋯** menu has **Collapse all** and **Expand all** for that folder and its subfolders.
- Use **New folder** at the end of the list, or **New subfolder** in a folder's menu.
- Use **Move to folder** from a thread’s **⋯** menu in any sidebar view. Choose a folder by its full path or choose **Unfiled** to remove the assignment.
- Choose **New folder…** in **Move to folder**, enter a name, and choose a parent folder or **Top level**. **Create and move** creates the folder and files the thread in it.
- Use **File thread** or **File project** in a folder's menu to put something inside.
  You can also drag an existing project shortcut onto another folder heading.
- The folder menu also lets you rename, move, or delete it.

## Sidebar and composer screenshots

**Folder menu** · Start a thread here, create a subfolder, or collapse an entire branch.

<img src="screenshots/folder-menu.jpg" width="620" alt="Work folder menu with New thread here, Collapse all, Expand all, and New subfolder">

**New thread here** · The composer shows the destination folder above the prompt.

<img src="screenshots/folder-composer.jpg" width="860" alt="New thread composer targeting the fictional Work folder with the Atlas project selected">

**Thread menu** · Pin or unpin a thread from its **⋯** menu.

<img src="screenshots/thread-menu.jpg" width="405" alt="Thread actions menu showing Unpin and Move to folder">

**Move to folder** · Select **New folder…**, choose a full folder path, or select **Unfiled**.

<img src="screenshots/move-to-folder-menu.jpg" width="690" alt="Move to folder submenu with a folder-plus icon, New folder, and Work / Engineering / Releases selected">

**Sidebar views** · Switch views from the sidebar footer.

<img src="screenshots/sidebar-views-menu.jpg" width="405" alt="Sidebar views menu showing Nested Folders, Recent Activity, Projects, and Sections">

## Storage

- Folders and their projects: plugin storage on the BB server. All clients
  show the same folders.
- Which folders are folded: `localStorage`, per client. A work laptop can fold
  Personal while a home machine folds Work.

## Develop

```sh
npm ci
npm run check
npm test
npm run build
bb plugin install .
bb plugin reload nested-sidebar-folders
```

## Nested folders and thread links

Use a folder's menu to create a subfolder, move the folder, or file an
existing thread. Projects can be dragged onto any visible folder heading.
A folder can contain subfolders, BB projects, and individual thread links.
A thread link opens the original thread in its project. Removing the link
leaves the thread in BB.

```sh
bb nested-sidebar-folders create "Infrastructure" --parent <folder-id>
bb nested-sidebar-folders reparent <folder-id> <parent-id|none>
bb nested-sidebar-folders assign-thread <thread-id> <folder-id|none>
```

Reordering applies within each folder's siblings. Deleting a folder promotes
its immediate subfolders and releases its project and thread assignments.
Existing flat folder records are read as top-level folders.

### Pinning threads

Open the thread’s **⋯** menu and choose **Pin** or **Unpin**. Pinned threads appear
at the top of their folder, each ancestor folder, and the sidebar’s **Pinned** group.
Unpinning from any copy clears the pin at every level.

## License

MIT. Based on [Simple Sidebar Folders](https://github.com/chug2k/bb-plugin-simple-sidebar-folders) by Charles Lee.
