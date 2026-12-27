import assert from "node:assert/strict";
import test from "node:test";
import { askText, buildWorkMap, DAY_MS, placeThreads, threadLinks } from "../lib/work-map.ts";

const now = 100 * DAY_MS;
const folder = (id, parentId = null, extra = {}) => ({ id, name: id, parentId, projectIds: [], threadIds: [], words: [], ...extra });
const thread = (id, extra = {}) => ({
  id, title: "", ask: "", projectId: "p", originPluginId: null, parentThreadId: null, sourceThreadId: null,
  createdAt: now - DAY_MS, activeAt: now - DAY_MS / 2, isArchived: false, isHot: false, ...extra,
});
const map = (folders, threads, days = 3) => buildWorkMap({ folders, threads, now, days });
const placed = (folders, threads) =>
  Object.fromEntries([...placeThreads(folders, threads)].map(([id, { folderId, by }]) => [id, `${folderId}:${by}`]));

test("a continuation is a link, outranks the parent field, and is removed from the shown text", () => {
  const links = threadLinks([
    thread("thr_a"), thread("thr_b"),
    thread("thr_c", { ask: "Continue from @thread:thr_a Do you agree?", parentThreadId: "thr_b" }),
    thread("thr_d", { ask: "Look at @thread:thr_a later" }),
    thread("thr_e", { parentThreadId: "thr_gone" }),
  ]);
  assert.deepEqual([...links], [["thr_c", { id: "thr_a", kind: "continued" }]]);
  assert.equal(askText("Continue from @thread:thr_a Do you agree?"), "Do you agree?");
});

test("threads that point at each other still produce a finite map", () => {
  const threads = [thread("thr_a", { parentThreadId: "thr_b", createdAt: 1 }), thread("thr_b", { parentThreadId: "thr_a", createdAt: 2 })];
  assert.equal(threadLinks(threads).size, 1);
  const result = map([folder("f")], threads);
  assert.equal(result.active, 2);
  assert.equal(result.lines[0].threads, 2);
});

test("filing by hand wins over every automatic reason", () => {
  const folders = [folder("kiosk", null, { words: ["kiosk"] }), folder("mine", null, { threadIds: ["thr_a"] })];
  assert.deepEqual(placed(folders, [
    thread("thr_a", { title: "Kiosk setup" }),
    thread("thr_b", { title: "Something else", parentThreadId: "thr_a" }),
  ]), { thr_a: "mine:filed", thr_b: "mine:line" });
});

test("an unfiled thread joins the folder its branches share, but not a shared top-level area", () => {
  const folders = [
    folder("top"), folder("area", "top"),
    folder("one", "area", { threadIds: ["thr_1"] }), folder("two", "area", { threadIds: ["thr_2"] }),
    folder("far", "top", { threadIds: ["thr_3"] }),
  ];
  const branches = ["thr_1", "thr_2"].map((id) => thread(id, { parentThreadId: "thr_plan" }));
  assert.equal(placed(folders, [thread("thr_plan"), ...branches]).thr_plan, "area:branches");
  assert.equal(placed(folders, [thread("thr_plan"), ...branches, thread("thr_3", { parentThreadId: "thr_plan" })]).thr_plan, undefined);
});

test("words match inflected forms, prefer the more specific one, and replace the folder name", () => {
  const folders = [
    folder("maps", null, { words: ["map"] }),
    folder("client", null, { words: ["werkstatt", "acme arena"] }),
    folder("multi", null, { name: "Multiple logins", words: ["adr 217"] }),
    folder("named", null, { name: "Harbor upgrade" }),
  ];
  assert.deepEqual(placed(folders, [
    thread("a", { title: "Fehler in den Werkstätten und der Werkstatthalle" }),
    thread("b", { title: "Sync Acme Arena map" }),
    thread("c", { title: "Multiple servers" }),
    thread("d", { title: "Harbor check" }),
    thread("e", { title: "Mapping tools" }),
  ]), { a: "client:words", b: "client:words", d: "named:words" });
});

test("the project folder is the last resort", () => {
  const folders = [folder("work", null, { projectIds: ["p"] }), folder("kiosk", "work", { words: ["kiosk"] })];
  assert.deepEqual(placed(folders, [thread("a", { title: "Kiosk" }), thread("b"), thread("c", { projectId: "q" })]),
    { a: "kiosk:words", b: "work:project" });
});

test("the period hides quiet threads, keeps running and pinned ones, and counts the rest", () => {
  const old = { activeAt: now - 10 * DAY_MS };
  const folders = [folder("f", null, { threadIds: ["new", "old", "hot", "gone"] }), folder("idle", null, { threadIds: ["old2"] })];
  const threads = [thread("new"), thread("old", old), thread("hot", { ...old, isHot: true }), thread("gone", { isArchived: true }), thread("old2", old)];
  const [f, idle] = map(folders, threads).groups;
  assert.deepEqual(f.rows.map((row) => row.thread.id), ["new", "hot"]);
  assert.deepEqual([f.active, f.quiet, idle.active, idle.quiet], [2, 1, 0, 1]);
  assert.equal(map(folders, threads, null).active, 4);
});

test("a branch nests under its nearest origin in view and lines keep archived steps", () => {
  const folders = [folder("f", null, { threadIds: ["root"] })];
  const threads = [
    thread("root", { createdAt: 1 }),
    thread("middle", { parentThreadId: "root", isArchived: true, createdAt: 2 }),
    thread("leaf", { parentThreadId: "middle", createdAt: 3 }),
  ];
  const result = map(folders, threads);
  assert.deepEqual(result.groups[0].rows.map((row) => [row.thread.id, row.branches.map((b) => b.thread.id)]), [["root", ["leaf"]]]);
  const [line] = result.lines;
  assert.deepEqual([line.threads, line.active, line.root.next[0].inView, line.root.next[0].next[0].thread.id], [3, 2, false, "leaf"]);
});

test("runs of one automation share a row", () => {
  const run = (id, activeAt) => thread(id, { title: "Weekly check", originPluginId: "automations", activeAt });
  const { unsorted, active } = map([], [run("a", now - 3000), run("b", now - 1000), run("c", now - 2000)]);
  assert.deepEqual(unsorted.map((row) => [row.thread.id, row.earlierRuns.map(({ id }) => id)]), [["b", ["c", "a"]]]);
  assert.equal(active, 3);
});

test("a title match beats any number of matches in the first message", () => {
  const folders = [folder("tools", null, { words: ["thread", "threads", "plugin", "review"] }), folder("client", null, { words: ["acme"] })];
  assert.equal(placed(folders, [thread("a", { title: "Acme status", ask: "Review all threads about the plugin" })]).a, "client:words");
});
