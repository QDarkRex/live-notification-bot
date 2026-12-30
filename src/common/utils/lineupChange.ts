import type { Schedule } from "./calendar";

export interface LineupChange {
  code: string;
  title: string;
  showInfo: string;
  masuk: string[];
  keluar: string[];
}

/** Where the last-announced lineup per show code lives (sqlite in the bot, a Map in tests). */
export interface LineupStore {
  get(code: string): Promise<string[] | null>;
  set(code: string, members: string[]): Promise<void>;
  getLegacy?(showInfo: string): Promise<string[] | null>;
}

export interface LineupMember {
  name: string;
  nicknames: string[];
}

/** Resolve only unambiguous roster names and aliases. */
export function canonicalLineup(names: string[], roster: LineupMember[]): string[] | null {
  const aliases = new Map<string, string | null>();
  const key = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  for (const member of roster) {
    for (const alias of [member.name, ...(member.nicknames ?? [])]) {
      const normalized = key(alias);
      if (!normalized) continue;
      if (aliases.has(normalized) && aliases.get(normalized) !== member.name) aliases.set(normalized, null);
      else aliases.set(normalized, member.name);
    }
  }
  const resolved = names.map((name) => (typeof name === "string" ? aliases.get(key(name)) : null));
  if (!resolved.length || resolved.some((name) => !name) || new Set(resolved).size !== resolved.length) return null;
  return resolved as string[];
}

/** Set difference both ways; reordering alone yields empty `masuk`/`keluar`. */
export function diffLineup(prev: string[], next: string[]): { masuk: string[]; keluar: string[] } {
  const before = new Set(prev);
  const after = new Set(next);
  return { masuk: next.filter((m) => !before.has(m)), keluar: prev.filter((m) => !after.has(m)) };
}

/** "Sabtu, 22.11.2026 Show 19:00" (WIB) -> epoch ms, or NaN. */
export function showStartMs(showInfo: string): number {
  const m = /(\d+)\.(\d+)\.(\d{4}) Show (\d{1,2}):(\d{2})/.exec(showInfo);
  if (!m) return Number.NaN;
  const [, d, mo, y, h, mi] = m;
  return Date.parse(`${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}T${h.padStart(2, "0")}:${mi}:00+07:00`);
}

/**
 * Compare each upcoming show's lineup with the last announced one. The first
 * time a lineup is seen (no row) or while it is still empty, nothing is
 * announced. The store is updated BEFORE the caller sends, so a crash mid-send
 * loses one notice instead of repeating it on every restart.
 */
export async function detectLineupChanges(
  schedules: Schedule[],
  store: LineupStore,
  now: number = Date.now(),
  roster?: LineupMember[],
): Promise<LineupChange[]> {
  const out: LineupChange[] = [];
  for (const s of schedules) {
    if (!s.code || s.members.length === 0) continue;
    if (!(showStartMs(s.showInfo) > now)) continue; // past (or unparseable)
    if (roster) {
      const members = canonicalLineup(s.members, roster);
      if (!members || !s.observedAt || s.observedAt > now) continue;
      let prev = await store.get(s.code);
      if (!prev) {
        const legacy = await store.getLegacy?.(s.showInfo);
        prev = legacy ? canonicalLineup(legacy, roster) : null;
        await store.set(s.code, prev ?? members);
        if (!prev) continue;
      }
      const baseline = canonicalLineup(prev, roster);
      if (!baseline) continue;
      const { masuk, keluar } = diffLineup(baseline, members);
      const pendingKey = `pending:${s.code}`;
      const pending = await store.get(pendingKey);
      if (!masuk.length && !keluar.length) {
        if (pending?.length) await store.set(pendingKey, []);
        continue;
      }
      // A shorter response may be a partial lineup.
      if (members.length < baseline.length) continue;
      const signature = [...members].sort().join("\n");
      if (!pending?.length || pending[1] !== signature) {
        await store.set(pendingKey, [String(s.observedAt), signature]);
        continue;
      }
      if (s.observedAt <= Number(pending[0])) continue;
      await store.set(s.code, members);
      await store.set(pendingKey, []);
      // A larger lineup may be the first complete publication. Establish it quietly.
      if (members.length > baseline.length) continue;
      out.push({ code: s.code, title: s.setlist, showInfo: s.showInfo, masuk, keluar });
      continue;
    }
    const prev = await store.get(s.code);
    if (!prev) {
      await store.set(s.code, s.members);
      continue;
    }
    const { masuk, keluar } = diffLineup(prev, s.members);
    if (masuk.length === 0 && keluar.length === 0) continue;
    await store.set(s.code, s.members);
    out.push({ code: s.code, title: s.setlist, showInfo: s.showInfo, masuk, keluar });
  }
  return out;
}

/** "Sabtu, 22.11.2026 Show 19:00" -> "22 Nov 2026, 19:00 WIB". */
export function formatShowWib(showInfo: string): string {
  const m = /(\d+)\.(\d+)\.(\d{4}) Show (\d{1,2}:\d{2})/.exec(showInfo);
  if (!m) return showInfo;
  const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Juni", "Juli", "Agt", "Sept", "Okt", "Nov", "Des"];
  return `${m[1]} ${months[Number(m[2]) - 1]} ${m[3]}, ${m[4]} WIB`;
}
