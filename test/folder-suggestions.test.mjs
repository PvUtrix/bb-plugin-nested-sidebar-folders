import assert from "node:assert/strict";
import test from "node:test";
import { makeFolderSuggester } from "../lib/folder-suggestions.ts";

const folders = [
  { id: "work", name: "Work", parentId: null, projectIds: ["atlas"], threadIds: [] },
  { id: "releases", name: "Releases", parentId: "work", projectIds: [], threadIds: ["release"] },
  { id: "clients", name: "Clients", parentId: "work", projectIds: [], threadIds: ["client"] },
  { id: "personal", name: "Personal", parentId: null, projectIds: [], threadIds: [] },
];
const projects = [
  { id: "atlas", name: "Atlas", isPersonal: false },
  { id: "private", name: "Personal", isPersonal: true },
];
const thread = (id, projectId, displayTitle = "", parentThreadId = null) => ({
  id, projectId, displayTitle, parentThreadId, isHidden: false,
});

test("suggestions use the topic, existing filing, parent, and project in order", () => {
  const archived = thread("archive", "atlas", "Plan the releases for next month");
  const threads = [archived, thread("release", "atlas"), thread("client", "birch")];
  const suggest = makeFolderSuggester(folders, threads, projects, new Map([
    ["release", "releases"], ["client", "clients"],
  ]));

  assert.equal(suggest(archived), "releases");
  assert.equal(suggest(thread("release", "atlas")), "releases");
  assert.equal(suggest(thread("reply", "atlas", "", "release")), "releases");
  assert.equal(suggest(thread("new", "atlas")), "work");
  assert.equal(suggest(thread("new", "birch")), "clients");
  assert.equal(suggest(thread("new", "private")), "personal");
  assert.equal(suggest(thread("new", "unrecognized")), "work");
});

test("folder suggestions require a whole topic and a destination", () => {
  const target = thread("new", "atlas", "Discuss releases2");
  const suggest = makeFolderSuggester(folders, [target], projects, new Map());
  assert.equal(suggest(target), "work");
  assert.equal(makeFolderSuggester([], [target], projects, new Map())(target), undefined);
});
