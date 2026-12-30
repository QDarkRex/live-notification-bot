import fs from "node:fs";
import path from "node:path";
import axios from "axios";

export interface ConnectShow {
  id?: string;
  title: string;
  setlist: string;
  date: string;
  time: string;
  members: string[];
  status?: string;
  cancelled?: boolean;
  upcoming?: boolean;
}

export interface ConnectEvent {
  id?: string;
  title: string;
  date: string;
  time?: string;
  url?: string;
  type?: string;
  venue?: string;
  description?: string;
  members: string[];
}

export interface ConnectNews {
  id: string;
  title: string;
  date?: string;
  url?: string;
  category?: string;
  content?: string;
}

export interface ConnectNewsDetail extends ConnectNews {
  content: string;
}

export interface ConnectMember {
  name: string;
  image?: string;
  generation?: string;
  status?: string;
  graduated?: boolean;
  birthday?: string;
}

export interface ConnectResult<T> {
  data: T;
  observedAt: number;
  staleAt?: number;
}

type RecordValue = Record<string, unknown>;
type Resource = "theater" | "events" | "news" | "members" | `news/${string}`;
interface CacheEntry {
  observedAt: number;
  payload: unknown;
}
interface ClientState {
  flights: Map<string, Promise<CacheEntry>>;
  failures: Map<string, { until: number; count: number }>;
  requests: number[];
  blockedUntil: number;
}

const globalState = globalThis as typeof globalThis & { __jkt48Connect?: ClientState };
const state = globalState.__jkt48Connect ?? {
  flights: new Map(),
  failures: new Map(),
  requests: [],
  blockedUntil: 0,
};
globalState.__jkt48Connect = state;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTHLY_BUDGET = 45_000;
const BASE = "https://v2.jkt48connect.com/api/jkt48";

function cacheDir(): string {
  return path.join(path.dirname(path.resolve(process.env.DB_PATH || "data/whitelist.db")), ".jkt48connect");
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function record(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid provider response");
  return value as RecordValue;
}

function string(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.normalize("NFKC").trim().replace(/\s+/g, " ") || undefined;
}

function identifier(value: unknown): string | undefined {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : string(value);
}

function required(value: unknown): string {
  const result = string(value);
  if (!result) throw new Error("Incomplete provider response");
  return result;
}

function date(value: unknown): string {
  const result = required(value);
  const parsed = new Date(`${result}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(result) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== result
  ) {
    throw new Error("Invalid provider date");
  }
  return result;
}

function time(value: unknown): string {
  const result = required(value);
  if (!/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(result)) throw new Error("Invalid provider time");
  return result;
}

function publicUrl(value: unknown): string | undefined {
  const raw = string(value);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !host.includes(".") ||
      /^(?:\d+\.|\[)/.test(host) ||
      /\.(?:local|localhost|internal|test)$/.test(host) ||
      [...url.searchParams.keys()].some((key) => /^(?:api_?key|token|secret|password|auth|signature)$/i.test(key))
    ) {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

function retryDelay(value: unknown, now: number): number {
  if (typeof value !== "string" && typeof value !== "number") return MINUTE;
  const raw = String(value).trim();
  if (/^\d+$/.test(raw)) {
    const milliseconds = Number(raw) * 1000;
    return Number.isFinite(milliseconds) ? milliseconds : Number.MAX_SAFE_INTEGER - now;
  }
  const dateMs = Date.parse(raw);
  return Number.isFinite(dateMs) ? Math.max(0, dateMs - now) : MINUTE;
}

function names(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error("Invalid provider lineup");
  const result = value.map((member) => required(typeof member === "string" ? member : record(member).name));
  const seen = new Set<string>();
  return result.filter((name) => {
    const key = name.toLocaleLowerCase("id");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function list<T>(payload: unknown, normalize: (row: RecordValue) => T): T[] {
  if (!Array.isArray(payload) || payload.length === 0) throw new Error("Empty or invalid provider response");
  return payload.map((row) => normalize(record(row)));
}

function show(row: RecordValue): ConnectShow {
  const status = string(row.status);
  return {
    id: identifier(row.id ?? row.show_id ?? row.reference_code),
    title: required(row.title),
    setlist: string(row.setlist) ?? required(row.title),
    date: date(row.date),
    time: time(row.time ?? row.start_time),
    members: names(row.members),
    status,
    upcoming: typeof row.is_upcoming === "boolean" ? row.is_upcoming : undefined,
    cancelled:
      typeof row.cancelled === "boolean"
        ? row.cancelled
        : typeof row.canceled === "boolean"
          ? row.canceled
          : status
            ? /^(cancelled|canceled|batal|dibatalkan)$/i.test(status)
            : undefined,
  };
}

function event(row: RecordValue): ConnectEvent {
  return {
    id: identifier(row.id ?? row.event_id),
    title: required(row.title),
    date: date(row.date),
    time: row.time == null || row.time === "" ? undefined : time(row.time),
    url: publicUrl(row.url),
    type: string(row.type ?? row.category),
    venue: string(row.venue),
    description: string(row.description),
    members: names(row.members),
  };
}

function article(row: RecordValue): ConnectNews {
  const url = publicUrl(row.url);
  const id = identifier(row.news_id ?? row.id ?? row.slug) ?? url;
  if (!id) throw new Error("Missing provider news identifier");
  return {
    id,
    title: required(row.title),
    date: string(row.date ?? row.published_at),
    url,
    category: string(row.category),
    content:
      typeof (row.content ?? row.plain_text ?? row.html_content) === "string"
        ? String(row.content ?? row.plain_text ?? row.html_content).trim() || undefined
        : undefined,
  };
}

function member(row: RecordValue): ConnectMember {
  return {
    name: required(row.name),
    image: publicUrl(row.img ?? row.image ?? row.photo),
    generation: string(row.generation),
    status: string(row.status),
    graduated: typeof row.is_graduate === "boolean" ? row.is_graduate : undefined,
    birthday: string(row.birthday ?? row.birth_date),
  };
}

function reserveRequest(now: number): void {
  state.requests = state.requests.filter((at) => now - at < MINUTE);
  const cooldown = readJson(path.join(cacheDir(), "cooldown.json")) as { until?: number } | null;
  if (state.blockedUntil > now || (cooldown?.until ?? 0) > now) throw new Error("Provider request limit reached");
  if (state.requests.length >= 10) throw new Error("Provider request limit reached");
  const file = path.join(cacheDir(), "budget.json");
  const month = new Date(now).toISOString().slice(0, 7);
  const stored = readJson(file) as { month?: string; count?: number } | null;
  const count = stored?.month === month && Number.isSafeInteger(stored.count) ? (stored.count as number) : 0;
  if (count >= MONTHLY_BUDGET) throw new Error("Provider monthly budget reached");
  writeJson(file, { month, count: count + 1 });
  state.requests.push(now);
}

function cacheFile(resource: Resource): string {
  return path.join(cacheDir(), `${encodeURIComponent(resource)}.json`);
}

function cachedEntry(resource: Resource): CacheEntry | null {
  const value = readJson(cacheFile(resource)) as CacheEntry | null;
  if (!value || !Number.isFinite(value.observedAt) || value.observedAt > Date.now() || value.payload == null)
    return null;
  return value;
}

async function load<T>(
  resource: Resource,
  ttl: number,
  maxStale: number,
  normalize: (payload: unknown) => T,
  display: boolean,
): Promise<ConnectResult<T>> {
  const key = cacheFile(resource);
  const now = Date.now();
  const cached = cachedEntry(resource);
  let cachedData: T | undefined;
  if (cached) {
    try {
      cachedData = normalize(cached.payload);
      if (now - cached.observedAt < ttl) return { data: cachedData, observedAt: cached.observedAt };
    } catch {
      // Ignore an invalid or obsolete cache entry.
    }
  }

  const stale = (): ConnectResult<T> | null => {
    if (!display || !cached || cachedData === undefined || now - cached.observedAt > maxStale) return null;
    return { data: cachedData, observedAt: cached.observedAt, staleAt: cached.observedAt };
  };

  if ((state.failures.get(key)?.until ?? 0) > now) {
    const fallback = stale();
    if (fallback) return fallback;
    throw new Error("JKT48Connect temporarily unavailable");
  }

  let flight = state.flights.get(key);
  if (!flight) {
    flight = (async () => {
      try {
        const apiKey = process.env.JKT48CONNECT_API_KEY;
        if (!apiKey) throw new Error("Provider key missing");
        reserveRequest(Date.now());
        const response = await axios.get(`${BASE}/${resource}`, {
          params: { apikey: apiKey },
          timeout: 15_000,
          maxRedirects: 0,
          validateStatus: () => true,
        });
        if (response.status === 429) {
          const delay = retryDelay(response.headers?.["retry-after"], Date.now());
          state.blockedUntil = Math.max(state.blockedUntil, Date.now() + delay);
          writeJson(path.join(cacheDir(), "cooldown.json"), { until: state.blockedUntil });
        }
        if (response.status !== 200) throw new Error("Provider request failed");
        normalize(response.data);
        if (JSON.stringify(response.data).includes(apiKey)) throw new Error("Provider response contains credentials");
        const entry = { observedAt: Date.now(), payload: response.data };
        writeJson(key, entry);
        state.failures.delete(key);
        return entry;
      } catch (error) {
        const count = (state.failures.get(key)?.count ?? 0) + 1;
        const response = axios.isAxiosError(error) ? error.response : undefined;
        const retryAfter = Number(response?.headers?.["retry-after"]);
        const delay = Math.min(
          HOUR,
          Math.max(MINUTE * 2 ** Math.min(count - 1, 6), Number.isFinite(retryAfter) ? retryAfter * 1000 : 0),
        );
        state.failures.set(key, { count, until: Date.now() + delay });
        throw new Error("JKT48Connect temporarily unavailable");
      }
    })();
    state.flights.set(key, flight);
    void flight.finally(() => state.flights.delete(key)).catch(() => {});
  }

  try {
    const entry = await flight;
    return { data: normalize(entry.payload), observedAt: entry.observedAt };
  } catch {
    const fallback = stale();
    if (fallback) return fallback;
    throw new Error("JKT48Connect temporarily unavailable");
  }
}

export const theater = (display = false) => load("theater", 15 * MINUTE, 2 * DAY, (p) => list(p, show), display);
export const events = (display = false) => load("events", HOUR, 2 * DAY, (p) => list(p, event), display);
export const news = (display = false) => load("news", HOUR, 2 * DAY, (p) => list(p, article), display);
export const members = (display = false) => load("members", DAY, 7 * DAY, (p) => list(p, member), display);

export async function newsDetail(id: string, display = false): Promise<ConnectResult<ConnectNewsDetail>> {
  if (/^https?:\/\//i.test(id)) {
    const result = await news(display);
    const item = result.data.find((row) => row.id === id);
    if (!item?.content) throw new Error("JKT48Connect news detail unavailable");
    return { ...result, data: { ...item, content: item.content } };
  }
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error("Invalid provider news identifier");
  return load(
    `news/${id}`,
    DAY,
    2 * DAY,
    (payload) => {
      const item = article({ ...record(payload), news_id: id });
      if (!item.content) throw new Error("Incomplete provider news detail");
      return { ...item, id, content: item.content };
    },
    display,
  );
}
