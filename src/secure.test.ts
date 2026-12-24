import { describe, expect, it } from "vitest";
import { mergeLists, secureKeyValue, type PlainBackend, type SecureBackend } from "./secure";
import { ServerList, SERVERS_KEY, type SavedServer } from "./servers";

function plainStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const store: PlainBackend & { data: Map<string, string> } = {
    data,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async remove(key) {
      data.delete(key);
    },
  };
  return store;
}

function vault(initial: Record<string, string> = {}, failing: Partial<Record<"get" | "set" | "remove", boolean>> = {}) {
  const data = new Map(Object.entries(initial));
  const calls: string[] = [];
  const store: SecureBackend & { data: Map<string, string>; calls: string[] } = {
    data,
    calls,
    async getItem(key) {
      calls.push(`get ${key}`);
      if (failing.get) throw new Error("keychain locked");
      return data.get(key) ?? null;
    },
    async setItem(key, value) {
      calls.push(`set ${key}`);
      if (failing.set) throw new Error("keystore gone");
      data.set(key, value);
    },
    async removeItem(key) {
      calls.push(`remove ${key}`);
      data.delete(key);
    },
  };
  return store;
}

describe("secureKeyValue", () => {
  it("writes and reads the vault only", async () => {
    const secure = vault();
    const plain = plainStore();
    const kv = secureKeyValue({ secure, plain });

    await kv.set("servers", "[token]");
    expect(await kv.get("servers")).toBe("[token]");
    expect(secure.data.get("servers")).toBe("[token]");
    expect(plain.data.size).toBe(0);
  });

  it("moves a value from preferences into the vault once", async () => {
    const secure = vault();
    const plain = plainStore({ servers: "[old]" });
    const kv = secureKeyValue({ secure, plain });

    expect(await kv.get("servers")).toBe("[old]");
    expect(secure.data.get("servers")).toBe("[old]");
    expect(plain.data.has("servers")).toBe(false);

    // The second read never looks at preferences again.
    expect(await kv.get("servers")).toBe("[old]");
    expect(secure.calls).toEqual(["get servers", "set servers", "get servers"]);
  });

  it("prefers the vault when both have a value", async () => {
    const secure = vault({ servers: "[new]" });
    const plain = plainStore({ servers: "[stale]" });
    const kv = secureKeyValue({ secure, plain });

    expect(await kv.get("servers")).toBe("[new]");
    expect(plain.data.get("servers")).toBe("[stale]"); // untouched: nothing was migrated
  });

  it("returns null when neither has the key", async () => {
    const kv = secureKeyValue({ secure: vault(), plain: plainStore() });
    expect(await kv.get("missing")).toBeNull();
  });

  it("uses preferences alone when there is no vault (web)", async () => {
    const plain = plainStore();
    const kv = secureKeyValue({ secure: null, plain });

    await kv.set("servers", "[web]");
    expect(await kv.get("servers")).toBe("[web]");
    expect(plain.data.get("servers")).toBe("[web]");
  });

  it("falls back to preferences for the session when the vault fails to read", async () => {
    const secure = vault({}, { get: true });
    const plain = plainStore({ servers: "[kept]" });
    const warnings: string[] = [];
    const kv = secureKeyValue({ secure, plain, warn: (m) => warnings.push(m) });

    expect(await kv.get("servers")).toBe("[kept]");
    await kv.set("servers", "[later]");
    expect(plain.data.get("servers")).toBe("[later]");
    expect(secure.calls).toEqual(["get servers"]); // never asked again
    expect(warnings).toHaveLength(1);
  });

  it("keeps the old value in preferences when the migration write fails", async () => {
    const secure = vault({}, { set: true });
    const plain = plainStore({ servers: "[old]" });
    const kv = secureKeyValue({ secure, plain });

    expect(await kv.get("servers")).toBe("[old]");
    expect(plain.data.get("servers")).toBe("[old]"); // not removed: the copy did not land
  });

  it("falls back to preferences when the vault fails to write", async () => {
    const secure = vault({}, { set: true });
    const plain = plainStore();
    const kv = secureKeyValue({ secure, plain });

    await kv.set("servers", "[x]");
    expect(plain.data.get("servers")).toBe("[x]");
    expect(await kv.get("servers")).toBe("[x]");
  });
});

// The vault fails for one run of the app and works again in the next. Both
// stores live on; the key-value on top of them is new every time.
describe("after a session without the vault", () => {
  const server = (base: string, token = `key-${base}`) => ({ base, token }) as SavedServer;
  const merge = { [SERVERS_KEY]: mergeLists((s) => s.base) };

  /** One run of the app, with the vault failing on reads, on writes, or not at all. */
  function phone() {
    const plain = plainStore();
    const failing: Partial<Record<"get" | "set", boolean>> = {};
    const secure = vault({}, failing);
    const run = (fails: "get" | "set" | null = null) => {
      failing.get = fails === "get";
      failing.set = fails === "set";
      return new ServerList(secureKeyValue({ secure, plain, merge }));
    };
    return { plain, secure, run };
  }

  const bases = async (list: ServerList) => (await list.all()).map((s) => s.base);

  it("keeps the servers of before and the one connected without the vault, and leaves no key in preferences", async () => {
    const { plain, secure, run } = phone();
    await run().put(server("A"));
    await run().put(server("B"));

    const blind = run("get");
    expect(await bases(blind)).toEqual([]);
    await blind.put(server("C"));
    expect(await bases(blind)).toEqual(["C"]);

    const next = run();
    expect(await bases(next)).toEqual(["A", "B", "C"]);
    expect(await next.current()).toBe("C");
    expect(plain.data.size).toBe(0);
    expect(secure.data.get(SERVERS_KEY)).toContain("key-C");
  });

  it("takes the newer key of a server connected again", async () => {
    const { run } = phone();
    await run().put(server("A", "old"));
    await run("get").put(server("A", "new"));
    expect((await run().all()).map((s) => s.token)).toEqual(["new"]);
  });

  it("does not bring back a server removed when only writing failed", async () => {
    const { plain, run } = phone();
    await run().put(server("A"));
    await run().put(server("B"));

    const list = run("set");
    expect(await bases(list)).toEqual(["A", "B"]);
    await list.remove("A");
    expect(await bases(list)).toEqual(["B"]);

    expect(await bases(run())).toEqual(["B"]);
    // The other key of the list goes back on its own first read.
    expect(plain.data.has(SERVERS_KEY)).toBe(false);
  });

  it("goes on with what the vault had said when another key makes it fail", async () => {
    const { run } = phone();
    await run().put(server("A"));

    const list = run("set");
    expect(await bases(list)).toEqual(["A"]);
    await list.setCurrent("A");
    await list.put(server("B"));
    expect(await bases(run())).toEqual(["A", "B"]);
  });

  it("holds out over more than one such session", async () => {
    const { run } = phone();
    await run().put(server("A"));
    await run("get").put(server("B"));
    await run("get").put(server("C"));
    expect(await bases(run())).toEqual(["A", "B", "C"]);
  });

  it("tries again next time when moving it back fails", async () => {
    const { plain, run } = phone();
    await run().put(server("A"));
    await run("get").put(server("B"));

    const half = run("set");
    expect(await bases(half)).toEqual(["A", "B"]);
    await half.remove("A");
    expect(await bases(run())).toEqual(["B"]);
    expect(plain.data.has(SERVERS_KEY)).toBe(false);
  });

  it("lets two reads at once see the same", async () => {
    const { run } = phone();
    await run().put(server("A"));
    await run("get").put(server("B"));
    const list = run();
    expect(await Promise.all([bases(list), bases(list)])).toEqual([["A", "B"], ["A", "B"]]);
  });

  it("does not put an older value over one written since", async () => {
    const plain = plainStore();
    const secure = vault();
    await secureKeyValue({ secure: vault({}, { set: true }), plain }).set("code", "1111");
    await secureKeyValue({ secure, plain }).set("code", "2222");
    expect(await secureKeyValue({ secure, plain }).get("code")).toBe("2222");
    expect(plain.data.size).toBe(0);
  });
});
