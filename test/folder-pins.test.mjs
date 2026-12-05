import assert from "node:assert/strict";
import test from "node:test";
import { folderPins } from "../lib/folder-pins.ts";

const folders = [
  { id: "work", parentId: null, projectIds: ["work-project"], threadIds: ["root-filed"] },
  { id: "infra", parentId: "work", projectIds: [], threadIds: [] },
  { id: "builder", parentId: "infra", projectIds: [], threadIds: ["filed", "unpinned"] },
  { id: "other", parentId: null, projectIds: ["other-project"], threadIds: [] },
];

const thread = (id, projectId, fields = {}) => ({
  id, projectId, isPinned: true, pinSortKey: null, pinnedAt: 100, ...fields,
});

test("a filed thread rolls up through every ancestor, regardless of its native project", () => {
  const threads = [
    thread("filed", "other-project"),
    thread("unpinned", "other-project", { isPinned: false }),
    thread("project-only", "work-project", { pinSortKey: "A" }),
    thread("root-filed", "other-project", { pinSortKey: "B" }),
  ];
  const pins = folderPins(folders, threads);
  assert.deepEqual(pins.get("builder"), ["filed"]);
  assert.deepEqual(pins.get("infra"), ["filed"]);
  assert.deepEqual(pins.get("work"), ["root-filed", "filed"]);
  assert.equal(pins.has("other"), false);
});

test("unpinning clears every rolled-up copy", () => {
  const pins = folderPins(folders, [thread("filed", "other-project", { isPinned: false })]);
  assert.equal(pins.size, 0);
});
