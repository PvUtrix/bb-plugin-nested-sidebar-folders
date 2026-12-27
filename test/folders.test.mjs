import assert from "node:assert/strict";
import test from "node:test";
import plugin from "../server.ts";

async function setup(records = []) {
  let stored = structuredClone(records);
  let rpc;
  await plugin({
    settings: { define() {} },
    storage: {
      kv: {
        get: async () => structuredClone(stored),
        set: async (_key, value) => { stored = structuredClone(value); },
      },
    },
    realtime: { publish() {} },
    events: { on() {} },
    rpc: { register(_contract, handlers) { rpc = handlers; } },
    cli: { register() {} },
  });
  return rpc;
}

test("existing folders retain their project assignments and accept nested folders", async () => {
  const rpc = await setup([{ id: "personal", name: "Personal", projectIds: ["hibe"] }]);
  const subfolder = await rpc.folder_create({ name: "Zashlo", parentId: "personal" });
  const nested = await rpc.folder_create({ name: "Infrastructure", parentId: subfolder.id });
  await rpc.thread_assign({ threadId: "thread-1", folderId: nested.id });
  const { folders } = await rpc.folders_list();
  assert.deepEqual(folders.map(({ parentId }) => parentId), [null, "personal", subfolder.id]);
  assert.deepEqual(folders[0].projectIds, ["hibe"]);
  assert.deepEqual(folders[2].threadIds, ["thread-1"]);
  assert.deepEqual(await rpc.folder_reparent({ id: "personal", parentId: nested.id }), { ok: false });
  assert.deepEqual(await rpc.folder_delete({ id: subfolder.id }), { ok: true });
  assert.equal((await rpc.folders_list()).folders[1].parentId, "personal");
});

test("concurrent writes preserve other changes and a thread has one folder link", async () => {
  const rpc = await setup();
  const [personal, work] = await Promise.all([
    rpc.folder_create({ name: "Personal" }),
    rpc.folder_create({ name: "Work" }),
  ]);
  await Promise.all([
    rpc.project_assign({ projectId: "hibe", folderId: personal.id }),
    rpc.thread_assign({ threadId: "thread-1", folderId: work.id }),
  ]);
  await rpc.thread_assign({ threadId: "thread-1", folderId: personal.id });
  const { folders } = await rpc.folders_list();
  assert.deepEqual(folders[0].projectIds, ["hibe"]);
  assert.deepEqual(folders[0].threadIds, ["thread-1"]);
  assert.deepEqual(folders[1].threadIds, []);
});

test("thread placement reorders and moves links relative to a current destination row", async () => {
  const rpc = await setup([
    { id: "work", name: "Work", projectIds: [], threadIds: ["a", "b", "c"] },
    { id: "personal", name: "Personal", projectIds: [], threadIds: ["d"] },
  ]);

  assert.deepEqual(await rpc.thread_assign({
    threadId: "a", folderId: "work", position: { anchorId: "c", side: "after" },
  }), { ok: true });
  assert.deepEqual(await rpc.thread_assign({
    threadId: "d", folderId: "work", position: { anchorId: "a", side: "before" },
  }), { ok: true });
  assert.deepEqual(await rpc.thread_assign({
    threadId: "b", folderId: "personal", position: { anchorId: "d", side: "after" },
  }), { ok: false });

  const { folders } = await rpc.folders_list();
  assert.deepEqual(folders.map(({ threadIds }) => threadIds), [["b", "c", "d", "a"], []]);
});

test("creating a destination files the thread and preserves its assignment if the parent is gone", async () => {
  const rpc = await setup([
    { id: "work", name: "Work", projectIds: [], threadIds: ["thread", "other"] },
  ]);
  await assert.rejects(rpc.folder_create({ name: "Client", parentId: "missing", threadId: "thread" }));
  const before = await rpc.folders_list();
  assert.deepEqual(before.folders.map(({ threadIds }) => threadIds), [["thread", "other"]]);

  const destination = await rpc.folder_create({ name: "Client", parentId: "work", threadId: "thread" });
  const { folders } = await rpc.folders_list();
  assert.equal(folders[1].id, destination.id);
  assert.equal(folders[1].parentId, "work");
  assert.deepEqual(folders.map(({ threadIds }) => threadIds), [["other"], ["thread"]]);
});

test("auto-sort words are saved in lower case without repeats and survive other edits", async () => {
  const rpc = await setup([{ id: "work", name: "Work", projectIds: [] }]);
  assert.deepEqual(await rpc.folder_words({ id: "work", words: ["Kiosk", "kiosk", "Ticket Hall"] }), { ok: true });
  await rpc.folder_rename({ id: "work", name: "Venue" });
  const { folders } = await rpc.folders_list();
  assert.deepEqual([folders[0].name, folders[0].words], ["Venue", ["kiosk", "ticket hall"]]);
  assert.deepEqual(await rpc.folder_words({ id: "missing", words: [] }), { ok: false });
});
