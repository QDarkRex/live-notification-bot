import { describe, expect, it } from "vitest";
import type { Schedule } from "../calendar";
import { type LineupStore, canonicalLineup, detectLineupChanges, diffLineup, formatShowWib } from "../lineupChange";

const NOW = Date.parse("2026-11-21T12:00:00+07:00");
const memStore = (): LineupStore & { rows: Map<string, string[]> } => {
  const rows = new Map<string, string[]>();
  return { rows, get: async (c) => rows.get(c) ?? null, set: async (c, m) => void rows.set(c, m) };
};
const show = (members: string[], showInfo = "Minggu, 22.11.2026 Show 19:00"): Schedule => ({
  showInfo,
  setlist: "Pertaruhan Cinta",
  members,
  code: "SHF768",
});

describe("diffLineup", () => {
  it("reports who came in and who left", () => {
    expect(diffLineup(["Elin", "Ara"], ["Greesel", "Ara"])).toEqual({ masuk: ["Greesel"], keluar: ["Elin"] });
  });
  it("ignores order-only changes", () => {
    expect(diffLineup(["A", "B"], ["B", "A"])).toEqual({ masuk: [], keluar: [] });
  });
});

describe("detectLineupChanges", () => {
  it("stays quiet on first publication and while the lineup is empty", async () => {
    const store = memStore();
    expect(await detectLineupChanges([show([])], store, NOW)).toEqual([]);
    expect(store.rows.size).toBe(0);
    expect(await detectLineupChanges([show(["Elin", "Ara"])], store, NOW)).toEqual([]);
    expect(store.rows.get("SHF768")).toEqual(["Elin", "Ara"]);
  });

  it("announces a swap once, even across runs sharing the store", async () => {
    const store = memStore();
    await detectLineupChanges([show(["Elin", "Ara"])], store, NOW);
    const swapped = [show(["Greesel", "Ara"])];
    const first = await detectLineupChanges(swapped, store, NOW);
    expect(first).toMatchObject([{ code: "SHF768", masuk: ["Greesel"], keluar: ["Elin"] }]);
    expect(await detectLineupChanges(swapped, store, NOW + 60_000)).toEqual([]);
  });

  it("does not announce an order-only change", async () => {
    const store = memStore();
    await detectLineupChanges([show(["Elin", "Ara"])], store, NOW);
    expect(await detectLineupChanges([show(["Ara", "Elin"])], store, NOW)).toEqual([]);
  });

  it("ignores past shows", async () => {
    const store = memStore();
    const past = "Sabtu, 21.11.2026 Show 11:00";
    store.rows.set("SHF768", ["Elin"]);
    expect(await detectLineupChanges([show(["Greesel"], past)], store, NOW)).toEqual([]);
    expect(store.rows.get("SHF768")).toEqual(["Elin"]);
  });
});

describe("formatShowWib", () => {
  it("renders date and WIB time", () => {
    expect(formatShowWib("Minggu, 22.11.2026 Show 19:00")).toBe("22 Nov 2026, 19:00 WIB");
  });
});

describe("Connect lineup observations", () => {
  const roster = [
    { name: "Elin Putri", nicknames: ["Elin"] },
    { name: "Ara Putri", nicknames: ["Ara"] },
    { name: "Greesel Adellia", nicknames: ["Greesel"] },
  ];
  const observation = (members: string[], observedAt: number): Schedule => ({ ...show(members), observedAt });

  it("resolves aliases and rejects ambiguous or unknown names", () => {
    expect(canonicalLineup(["  eLiN ", "ARA   PUTRI"], roster)).toEqual(["Elin Putri", "Ara Putri"]);
    expect(canonicalLineup(["Elin", "Elin Putri"], roster)).toBeNull();
    expect(canonicalLineup(["Unknown"], roster)).toBeNull();
    expect(canonicalLineup(["Elin"], [...roster, { name: "Other", nicknames: ["Elin"] }])).toBeNull();
  });

  it("persists a pending substitution and requires a distinct observation", async () => {
    const store = memStore();
    const check = (members: string[], at: number) =>
      detectLineupChanges([observation(members, at)], store, NOW, roster);
    expect(await check(["Elin", "Ara"], 1)).toEqual([]);
    expect(await check(["ara", "ELIN PUTRI"], 2)).toEqual([]);
    expect(await check(["Ara"], 3)).toEqual([]);
    expect(await check([], 4)).toEqual([]);
    expect(await check(["Ara", "Greesel"], 5)).toEqual([]);
    expect(await check(["Greesel", "Ara"], 5)).toEqual([]);
    expect(await check(["Greesel", "Ara"], 6)).toMatchObject([{ masuk: ["Greesel Adellia"], keluar: ["Elin Putri"] }]);
    expect(await check(["Ara", "Greesel"], 7)).toEqual([]);
  });

  it("migrates the existing show baseline before comparing", async () => {
    const store: LineupStore = { ...memStore(), getLegacy: async () => ["Elin", "Ara"] };
    expect(await detectLineupChanges([observation(["Greesel", "Ara"], 10)], store, NOW, roster)).toEqual([]);
    expect(await detectLineupChanges([observation(["Greesel", "Ara"], 11)], store, NOW, roster)).toMatchObject([
      { masuk: ["Greesel Adellia"], keluar: ["Elin Putri"] },
    ]);
  });

  it("quietly establishes a larger complete lineup after two observations", async () => {
    const store = memStore();
    const check = (members: string[], at: number) =>
      detectLineupChanges([observation(members, at)], store, NOW, roster);
    await check(["Elin", "Ara"], 1);
    await check(["Elin", "Ara", "Greesel"], 2);
    expect(store.rows.get("SHF768")).toHaveLength(2);
    expect(await check(["Greesel", "Ara", "Elin"], 3)).toEqual([]);
    expect(store.rows.get("SHF768")).toHaveLength(3);
    await check(["Elin", "Ara"], 4);
    expect(store.rows.get("SHF768")).toHaveLength(3);
  });
});
