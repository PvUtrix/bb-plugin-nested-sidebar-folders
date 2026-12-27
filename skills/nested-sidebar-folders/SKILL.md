---
name: nested-sidebar-folders
description: Put BB sidebar projects into folders with `bb nested-sidebar-folders`. Use when the user asks to group, file, sort, or tidy sidebar projects, to create, rename, reorder, or delete a sidebar folder, or asks which folder a project is in.
---

# Simple sidebar folders

The sidebar shows folders above projects: folder, then project, then its
threads. Folders only group projects. They do not change a project's files,
working directory, or threads.

Start with `bb nested-sidebar-folders list`. It prints every folder with its id and member
projects, then the unfiled projects. Folder ids are short random strings, so
take them from this output.

```sh
bb nested-sidebar-folders list [--json]
bb nested-sidebar-folders create <name>
bb nested-sidebar-folders rename <folder-id> <name>
bb nested-sidebar-folders delete <folder-id>             # its projects become unfiled
bb nested-sidebar-folders move <folder-id> up|down       # order of folders in the sidebar
bb nested-sidebar-folders assign <project-id> <folder-id|none>
```

A project is in one folder at most. `assign` moves it out of its old folder.
Get project ids from `bb nested-sidebar-folders list` or `bb project list`.

In the sidebar, the user files a project by dragging it onto a folder, and
unfiles it by dragging it above the first folder. Folding a folder is a
per-client choice the user makes in the sidebar. No command changes it.

Use `bb nested-sidebar-folders create <name> --parent <folder-id>` for subfolders.
Use `bb nested-sidebar-folders reparent <folder-id> <parent-id|none>` to change a
folder's parent, or `bb nested-sidebar-folders assign-thread <thread-id> <folder-id|none>`
to file or remove a link to an existing thread. Thread links leave the
conversation and workspace in its original project. Deleting a folder
promotes its immediate subfolders.

## What is being worked on

`bb nested-sidebar-folders overview [--days <n>|--all] [--json]` prints the folders and
threads active in the last 3 days, with each thread under the one it came from.
`~` marks a thread placed automatically; nothing is saved for those.

`bb nested-sidebar-folders words <folder-id> kiosk, ticket hall` sets the words that
bring unfiled threads into a folder. Without words the folder's name is used;
`none` clears them. Prefer words over filing threads one by one.
