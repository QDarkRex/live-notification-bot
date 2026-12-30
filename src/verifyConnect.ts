import { readFileSync } from "node:fs";
import { events, members, news, theater } from "./common/utils/connect";
import { type LineupMember, canonicalLineup } from "./common/utils/lineupChange";
import { fetchNewsData, fetchNewsDetail, parseNewsData } from "./common/utils/news";

async function verify() {
  const roster: LineupMember[] = JSON.parse(readFileSync("member.json", "utf8"));
  const results = await Promise.allSettled([theater(), events(), news(), members()] as const);
  const labels = ["theater", "events", "news", "members"];
  for (const [index, result] of results.entries()) {
    console.log(labels[index], result.status === "fulfilled" ? result.value.data.length : "unavailable");
    if (result.status === "rejected") process.exitCode = 1;
  }
  const [shows, eventList, articles] = results;
  if (shows.status === "fulfilled") {
    const active = shows.value.data.filter((show) => show.upcoming !== false && !show.cancelled);
    const published = active.filter((show) => show.members.length);
    const resolved = published.filter((show) => canonicalLineup(show.members, roster));
    const slots = new Set(active.map((show) => show.date + ":" + show.time.slice(0, 5)));
    console.log("upcoming", active.length, "published", published.length, "resolved", resolved.length);
    if (!published.length || resolved.length !== published.length || slots.size !== active.length) process.exitCode = 1;
  }
  if (eventList.status === "fulfilled") {
    console.log(
      "exclusive",
      eventList.value.data.filter((event) => /^(exclusive|eksklusif)$/i.test(event.type ?? "")).length,
    );
  }
  if (articles.status === "fulfilled") {
    const list = parseNewsData((await fetchNewsData()) ?? []).berita;
    const detail = list.length ? await fetchNewsDetail(list[0].berita_id) : null;
    console.log("latest article", detail?.konten ? "available" : "unavailable");
    if (!detail?.konten) process.exitCode = 1;
  }
}

verify().catch(() => {
  console.error("Provider verification failed");
  process.exitCode = 1;
});
