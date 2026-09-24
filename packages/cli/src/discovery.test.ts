import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { reusableServer, winnerAfterCollision } from "./discovery.ts";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function discovery(url = "http://127.0.0.1:12345/?token=secret") {
  const directory = mkdtempSync(path.join(os.tmpdir(), "theoria-discovery-"));
  dirs.push(directory);
  const file = path.join(directory, "server.json");
  writeFileSync(file, JSON.stringify({ url, pid: process.pid, instanceId: "right-id" }));
  return file;
}

it("never sends the bearer token to a listener with the wrong instance id", async () => {
  const file = discovery();
  const requests: Request[] = [];
  const request: typeof fetch = async (input, init) => {
    requests.push(new Request(input, init));
    return new Response(JSON.stringify({ instanceId: "wrong-id", recent: [] }), { status: 200 });
  };
  expect(await reusableServer(file, request)).toBeUndefined();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.headers.has("authorization")).toBe(false);
});

it("rejects a non-loopback discovery URL before probing", async () => {
  const file = discovery("http://example.com/?token=secret");
  let probed = false;
  expect(await reusableServer(file, async () => { probed = true; throw new Error("unexpected"); })).toBeUndefined();
  expect(probed).toBe(false);
});

it("retries a transient probe failure while the live winner's file stays unchanged", async () => {
  const file = discovery();
  let calls = 0;
  expect(await winnerAfterCollision(file, async () => ++calls === 1 ? undefined : "http://127.0.0.1/open/code")).toBe("http://127.0.0.1/open/code");
  expect(calls).toBe(2);
});

it("restarts the probe when a new winner replaces the discovery file", async () => {
  const file = discovery();
  let calls = 0;
  const winner = await winnerAfterCollision(file, async () => {
    calls++;
    if (calls === 1) {
      writeFileSync(file, JSON.stringify({ url: "http://127.0.0.1:54321/?token=new-secret", pid: process.pid, instanceId: "new-id" }));
      return undefined;
    }
    const saved = JSON.parse(readFileSync(file, "utf8")) as { instanceId: string };
    return saved.instanceId === "new-id" ? `http://127.0.0.1/open/${saved.instanceId}` : undefined;
  });
  expect(winner).toBe("http://127.0.0.1/open/new-id");
  expect(calls).toBe(2);
});
