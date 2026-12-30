import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({ get: vi.fn(), isAxiosError: vi.fn(() => false) }));
vi.mock("axios", () => ({ default: http }));

let directory: string;
const original = { ...process.env };
beforeEach(() => {
  const state = (
    globalThis as typeof globalThis & {
      __jkt48Connect?: { blockedUntil: number; requests: number[]; failures: Map<string, unknown> };
    }
  ).__jkt48Connect;
  if (state) {
    state.blockedUntil = 0;
    state.requests = [];
    state.failures.clear();
  }
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "connect-test-"));
  process.env.DB_PATH = path.join(directory, "whitelist.db");
  process.env.JKT48CONNECT_API_KEY = "synthetic-key";
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  http.get.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  process.env = { ...original };
  fs.rmSync(directory, { recursive: true, force: true });
});

const show = {
  title: "Synthetic Show",
  setlist: "Synthetic Set",
  date: "2026-12-03",
  time: "19:00",
  members: [" Alpha ", "Beta"],
};

describe("JKT48Connect", () => {
  it.each([{ date: "2026-02-30" }, { time: "25:00" }, { time: "19:70" }])(
    "rejects invalid show dates and times",
    async (invalid) => {
      const { theater } = await import("../connect");
      http.get.mockResolvedValue({ status: 200, data: [{ ...show, ...invalid }] });
      await expect(theater()).rejects.toThrow();
    },
  );

  it("rejects unsafe links and accepts detail without an identifier", async () => {
    const { news, newsDetail } = await import("../connect");
    http.get.mockImplementation(async (url: string) =>
      url.endsWith("/news")
        ? { status: 200, data: [{ news_id: 123, title: "News", url: "https://user:pass@example.com/" }] }
        : { status: 200, data: { title: "News", content: "Hello" } },
    );
    expect((await news()).data[0].url).toBeUndefined();
    expect((await newsDetail("123")).data).toMatchObject({ id: "123", content: "Hello" });
  });

  it("never persists a response containing the API key", async () => {
    const { theater } = await import("../connect");
    http.get.mockResolvedValue({ status: 200, data: [{ ...show, extra: "synthetic-key" }] });
    await expect(theater()).rejects.toThrow();
    expect(fs.existsSync(path.join(directory, ".jkt48connect", "theater.json"))).toBe(false);
  });

  it("honors HTTP-date retry-after beyond one hour", async () => {
    const { theater, events } = await import("../connect");
    http.get.mockResolvedValue({ status: 429, headers: { "retry-after": "Tue, 01 Dec 2026 15:00:00 GMT" } });
    await expect(theater()).rejects.toThrow();
    vi.advanceTimersByTime(2 * 60 * 60_000);
    await expect(events()).rejects.toThrow();
    expect(http.get).toHaveBeenCalledTimes(1);
  });
  it("normalizes documented rows and shares concurrent requests", async () => {
    const { theater } = await import("../connect");
    http.get.mockResolvedValue({ status: 200, data: [show, show] });
    const [first, second] = await Promise.all([theater(), theater()]);
    expect(first).toEqual(second);
    expect(first.data).toEqual([
      expect.objectContaining({ ...show, members: ["Alpha", "Beta"] }),
      expect.objectContaining({ ...show, members: ["Alpha", "Beta"] }),
    ]);
    expect(http.get).toHaveBeenCalledTimes(1);
    expect(http.get.mock.calls[0][1]).toMatchObject({ params: { apikey: "synthetic-key" } });
  });

  it("restores fresh cache across module reloads and serves stale only for display", async () => {
    let connect = await import("../connect");
    http.get.mockResolvedValueOnce({ status: 200, data: [show] });
    const first = await connect.theater();
    vi.resetModules();
    connect = await import("../connect");
    expect(await connect.theater()).toEqual(first);
    vi.advanceTimersByTime(16 * 60_000);
    http.get.mockRejectedValue(new Error("network"));
    await expect(connect.theater()).rejects.toThrow("temporarily unavailable");
    expect(await connect.theater(true)).toMatchObject({ data: first.data, staleAt: first.observedAt });
    expect(http.get).toHaveBeenCalledTimes(2);
  });

  it("keeps the last good lineup when upstream returns empty or malformed data", async () => {
    const { theater } = await import("../connect");
    http.get.mockResolvedValueOnce({ status: 200, data: [show] });
    await theater();
    vi.advanceTimersByTime(16 * 60_000);
    http.get.mockResolvedValueOnce({ status: 200, data: [] });
    await expect(theater()).rejects.toThrow();
    expect((await theater(true)).data[0].members).toEqual(["Alpha", "Beta"]);
  });

  it("normalizes events, news, detail and members", async () => {
    const { events, news, newsDetail, members } = await import("../connect");
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith("/events"))
        return { status: 200, data: [{ title: "Event", date: "2026-12-05", venue: "Hall", members: ["Alpha"] }] };
      if (url.endsWith("/news"))
        return {
          status: 200,
          data: [{ news_id: 123, title: "News", date: "2026-12-01", url: "https://example.com/news" }],
        };
      if (url.endsWith("/news/123"))
        return { status: 200, data: { news_id: 123, title: "News", content: "<p>Hello</p>" } };
      return {
        status: 200,
        data: [
          {
            name: "Alpha",
            img: "https://example.com/a.jpg",
            generation: "Gen 1",
            status: "active",
            is_graduate: false,
          },
        ],
      };
    });
    expect((await events()).data[0]).toMatchObject({ title: "Event", venue: "Hall", members: ["Alpha"] });
    expect((await news()).data[0]).toMatchObject({ id: "123", title: "News" });
    expect((await newsDetail("123")).data).toMatchObject({ id: "123", content: "<p>Hello</p>" });
    expect((await members()).data[0]).toMatchObject({ name: "Alpha", graduated: false });
  });

  it("backs off after 429 and does not leak keys in errors", async () => {
    const { theater, events } = await import("../connect");
    http.get.mockResolvedValue({ status: 429, headers: { "retry-after": "120" } });
    await expect(theater()).rejects.toThrow("temporarily unavailable");
    await expect(events()).rejects.toThrow("temporarily unavailable");
    expect(http.get).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(121_000);
    http.get.mockResolvedValue({ status: 200, data: [show] });
    expect((await theater()).data[0].title).toBe(show.title);
  });

  it("keeps the request budget across restarts", async () => {
    const { theater } = await import("../connect");
    const cache = path.join(directory, ".jkt48connect");
    fs.mkdirSync(cache);
    fs.writeFileSync(path.join(cache, "budget.json"), JSON.stringify({ month: "2026-12", count: 45000 }));
    await expect(theater()).rejects.toThrow();
    expect(http.get).not.toHaveBeenCalled();
  });

  it("rejects unsafe detail identifiers without a request", async () => {
    const { newsDetail } = await import("../connect");
    await expect(newsDetail("../../other")).rejects.toThrow("Invalid provider news identifier");
    expect(http.get).not.toHaveBeenCalled();
  });
});
