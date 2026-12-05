import assert from "node:assert/strict";
import test from "node:test";
import plugin from "../server.ts";

async function setup(records = []) {
  let stored = structuredClone(records);
  let rpc;
  await plugin({
    storage: {
      kv: {
        get: async () => structuredClone(stored),
        set: async (_key, value) => { stored = structuredClone(value); },
      },
    },
    realtime: { publish() {} },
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
