import assert from "node:assert/strict";
import { test } from "node:test";
import "fake-indexeddb/auto";
import { flush, submit } from "../src/queue.ts";
import { flush as otherTab } from "../src/queue.ts?other-tab";
import { Latest } from "../src/latest.ts";

Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: () => null, removeItem() {} },
});
const shot = (group = null) => ({
  file: new Blob(["scan"]), name: "page.jpg", group, directory_id: null, docId: null,
});

test("503 retains queued pages, preserves ordering and retries the same IDs", async () => {
  const calls = [];
  let failing = true;
  globalThis.fetch = async (_, { body }) => {
    const group = body.get("capture_group");
    calls.push([group, body.get("upload_id")]);
    if (failing && group === "a") return new Response("", { status: 503 });
    return Response.json({ id: 10 });
  };
  assert.ok((await submit(shot("a"))).queued);
  assert.ok((await submit(shot("a"))).queued);
  assert.equal(await flush(), 0);
  assert.equal(calls.length, 2);
  failing = false;
  assert.equal(await flush(), 2);
  assert.equal((await submit(shot("a"))).doc.id, 10);
  assert.deepEqual(calls.map(([g]) => g), Array(5).fill("a"));
  assert.equal(calls[0][1], calls[2][1]);
  assert.equal(new Set(calls.map(([, id]) => id)).size, 3);
});

test("two tabs drain a queue once and retain an unconfirmed response", async () => {
  globalThis.fetch = async () => { throw new TypeError("offline"); };
  await submit(shot());
  globalThis.fetch = async () => Response.json({});
  assert.equal(await flush(), 0);
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return Response.json({ id: 99 });
  };
  const counts = await Promise.all([flush(), otherTab()]);
  assert.equal(counts[0] + counts[1], 1);
  assert.equal(calls, 1);
});

test("failed group does not block other documents or lose its later pages", async () => {
  globalThis.fetch = async () => { throw new TypeError("offline"); };
  await submit(shot("bad"));
  await submit(shot("bad"));
  await submit(shot("good"));
  globalThis.fetch = async (_, { body }) => body.get("capture_group") === "bad"
    ? new Response("", { status: 404 }) : Response.json({ id: 2 });
  assert.equal(await flush(), 1);
  globalThis.fetch = async () => Response.json({ id: 3 });
  assert.equal(await flush(), 2);
});

test("a late folder result cannot overwrite a newer folder, even during debounce", async () => {
  const request = new Latest();
  const shown = [];
  const { promise, resolve } = Promise.withResolvers();
  const old = request.load(() => promise, (x) => shown.push(x));
  await request.load(async () => "B", (x) => shown.push(x));
  resolve("A");
  await old;
  const delayed = request.load(async () => "C", (x) => shown.push(x));
  request.cancel();
  await delayed;
  assert.deepEqual(shown, ["B"]);
});
