// The hall box client: what counts as a box address, what is sent, and what
// an answer, a refusal or an older box turns into.

import { describe, expect, it, vi } from "vitest";
import { OfflineError } from "./api";
import { BOX_KEY, BoxError, boxClient, boxStore, byTable, NoBoxApi, readBoxAddress } from "./box";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("readBoxAddress", () => {
  it("takes the QR of an open box, a typed address and a sign-in link", () => {
    expect(readBoxAddress("http://192.168.1.20:4040/setup")).toEqual({ base: "http://192.168.1.20:4040", page: "http://192.168.1.20:4040/setup" });
    expect(readBoxAddress(" 192.168.1.20 ")).toMatchObject({ base: "http://192.168.1.20:4040" });
    expect(readBoxAddress("http://192.168.1.20:4040/log-in/qr/Ab_c-1?to=%2F")).toMatchObject({ base: "http://192.168.1.20:4040", code: "Ab_c-1" });
    expect(readBoxAddress("https://alnasl.example/log-in/qr/xyz")).toMatchObject({ base: "https://alnasl.example", code: "xyz" });
  });

  it("names what is wrong, and never sends plain http out of the building", () => {
    expect(readBoxAddress("")).toEqual({ problem: "empty" });
    expect(readBoxAddress("alnasl")).toEqual({ problem: "not_address" });
    expect(readBoxAddress("WIFI:S:hall;T:WPA;P:x;;")).toEqual({ problem: "wifi" });
    expect(readBoxAddress("https://pairings.example/api/boards/v1#oplt_x")).toEqual({ problem: "board_code" });
    expect(readBoxAddress("http://example.org:4040/")).toEqual({ problem: "not_local" });
  });
});

describe("boxClient", () => {
  it("sends the token, says JSON on a change, and keeps the box's own sentence", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => json(200, { ok: true, message: "Done." }));
    const client = boxClient("http://10.0.0.5:4040", "tok", fetchImpl as unknown as typeof fetch);
    expect(await client.boardAction(3, "flip")).toEqual({ ok: true, message: "Done." });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("http://10.0.0.5:4040/api/phone/v1/boards/3/flip");
    expect(init).toMatchObject({ method: "POST", body: "{}" });
    expect(init!.headers).toMatchObject({ Authorization: "Bearer tok", "Content-Type": "application/json" });

    fetchImpl.mockResolvedValueOnce(json(409, { error: "occupied", by: "Board 2", message: "Board 2 has it." }));
    await expect(client.boardAction(3, "link", { board_no: 1 })).rejects.toMatchObject({ code: "occupied", by: "Board 2", message: "Board 2 has it." });
    fetchImpl.mockResolvedValueOnce(json(401, { error: "unauthorized" }));
    await expect(client.state()).rejects.toBeInstanceOf(BoxError);
  });

  it("knows an older box, whether it says 404 in JSON or in HTML, and an unreachable one", async () => {
    for (const body of ['{"errors":{"detail":"Not Found"}}', "<h1>Not found</h1>"]) {
      const client = boxClient("http://10.0.0.5:4040", null, (async () => new Response(body, { status: 404 })) as unknown as typeof fetch);
      await expect(client.info()).rejects.toBeInstanceOf(NoBoxApi);
    }
    const gone = boxClient("http://10.0.0.5:4040", null, (async () => Promise.reject(new TypeError("no route"))) as unknown as typeof fetch);
    await expect(gone.info()).rejects.toBeInstanceOf(OfflineError);
  });
});

describe("the saved boxes", () => {
  const memory = () => {
    const map = new Map<string, string>();
    return { map, store: boxStore({ get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v) }) };
  };
  const box = (n: number, token: string | null = `t${n}`) => ({ base: `http://10.0.0.${n}:4040`, label: `Hall ${n}`, boxName: "Alnasl", token });

  it("are several; one is renamed, loses its token, or is forgotten with it", async () => {
    const { map, store } = memory();
    expect(await store.all()).toEqual({ boxes: [], last: null });
    await store.save(box(1));
    await store.save(box(2));
    await store.rename(box(1).base, "Club");
    await store.dropToken(box(2).base);
    expect(await store.all()).toEqual({ boxes: [{ ...box(1), label: "Club" }, box(2, null)], last: box(2).base });
    await store.forget(box(1).base);
    expect(map.get(BOX_KEY)).not.toContain("t1");
    expect((await store.all()).boxes).toHaveLength(1);
  });

  it("are checked again on load", async () => {
    const { map, store } = memory();
    map.set(BOX_KEY, JSON.stringify({ boxes: [{ base: "http://example.org", token: "t" }], last: null }));
    expect((await store.all()).boxes).toEqual([]);
  });

  it("orders boards by table, the unnumbered last", () => {
    const boards = [
      { table: null, name: "z" },
      { table: 10, name: "a" },
      { table: 2, name: "b" },
    ];
    expect(byTable(boards).map((b) => b.table)).toEqual([2, 10, null]);
  });
});
