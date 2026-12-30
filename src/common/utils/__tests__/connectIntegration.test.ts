import { afterEach, beforeEach, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({
  theater: vi.fn(),
  events: vi.fn(),
  news: vi.fn(),
  newsDetail: vi.fn(),
}));
vi.mock("../connect", () => provider);
vi.mock("../envConfig", () => ({ env: { JKT48CONNECT_API_KEY: "fixture", JKT48_SNAPSHOT_ONLY: true } }));
import { fetchScheduleSectionData, getSchedule, parseScheduleData, parseScheduleSectionData } from "../calendar";
import { fetchNewsData, fetchNewsDetail, parseNewsData } from "../news";

const at = Date.parse("2026-12-31T00:00:00Z");
const show = { title: "Test", setlist: "Set", date: "2027-01-02", time: "19:00", members: ["Alpha", "Beta"] };
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(at);
  vi.resetAllMocks();
});
afterEach(() => vi.useRealTimers());

it("preserves observation identity, excludes cancelled shows and separates stale display", async () => {
  const data = [show, { ...show, cancelled: true }, { ...show, upcoming: false }];
  provider.theater.mockResolvedValueOnce({ data, observedAt: at });
  const fresh = parseScheduleData((await getSchedule())!);
  expect(fresh).toHaveLength(1);
  expect(fresh[0]).toMatchObject({ code: "connect:2027-01-02:19:00", observedAt: at });
  provider.theater.mockResolvedValueOnce({ data, staleAt: at, observedAt: at });
  const stale = parseScheduleData((await getSchedule(true))!);
  expect(stale[0].staleAt).toBe(at);
  expect(stale[0].observedAt).toBeUndefined();
  expect(provider.theater.mock.calls).toEqual([[false], [true]]);
});

it("rejects ambiguous performance slots instead of sending conflicting lineups", async () => {
  provider.theater.mockResolvedValue({ data: [show, { ...show, title: "Other" }], observedAt: at });
  expect(await getSchedule()).toBeNull();
});

it("retains event year and stale status without inventing a detail URL", async () => {
  provider.events.mockResolvedValue({ data: [{ date: "2027-01-02", title: "Event" }], staleAt: at });
  const events = parseScheduleSectionData((await fetchScheduleSectionData(true))!);
  expect(events[0].year).toBe(2027);
  expect(events[0].events[0].staleAt).toBe(at);
  expect(events[0].events[0].eventUrl).toBeUndefined();
});

it("uses a bounded Discord identifier and resolves full article URLs from the list", async () => {
  const url = "https://example.org/" + "a".repeat(120);
  provider.news.mockResolvedValue({
    data: [{ id: url, title: "News", url, content: "<p>Announcement</p>" }],
    staleAt: at,
  });
  const parsed = parseNewsData((await fetchNewsData(true))!);
  const id = parsed.berita[0].berita_id;
  expect(id.length).toBeLessThanOrEqual(100);
  expect(parsed.berita[0].staleAt).toBe(at);
  expect(await fetchNewsDetail(id, true)).toMatchObject({ konten: "Announcement", url, staleAt: at });
  expect(provider.newsDetail).not.toHaveBeenCalled();
});
