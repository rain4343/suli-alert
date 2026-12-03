import { Hono } from "hono";
import type { Config } from "@netlify/server";
import { and, asc, desc, eq, inArray, lt, ne } from "drizzle-orm";
import { db, schools, floodZones, weatherSnapshots, weatherForecasts, alertLogs } from "../../db/index.ts";

// ---------- Weather settings (mirrors the old client-side cache rules) ----------
const WEATHER = {
  CHUNK: 50, // Open-Meteo accepts many coordinates per request
  TTL_MS: 30 * 60 * 1000, // a snapshot younger than this is served as fresh
  MAX_STALE_MS: 6 * 60 * 60 * 1000, // older data is never shown as current risk
  MIN_FORCED_REFRESH_MS: 2 * 60 * 1000, // protects Open-Meteo from repeated manual refreshes
  KEEP_HISTORY_MS: 3 * 24 * 60 * 60 * 1000, // snapshots kept for history
  TIMEOUT_MS: 12_000,
};

const CHANNELS = new Set(["whatsapp", "telegram", "report"]);
const LEVELS = new Set(["safe", "warning", "danger"]);

type Hourly = Record<string, unknown[]>;
type SchoolRow = typeof schools.$inferSelect;

const app = new Hono().basePath("/api");

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Internal server error" }, 500);
});

// ---------- Schools ----------
async function activeSchools(): Promise<SchoolRow[]> {
  return db.select().from(schools).where(eq(schools.active, true)).orderBy(asc(schools.id));
}

app.get("/schools", async (c) => {
  const rows = await activeSchools();
  return c.json(rows.map((s) => ({
    id: s.id,
    name: s.name,
    lat: s.lat,
    lng: s.lng,
    manager_phone: s.managerPhone,
    flood_prone: s.floodProne,
  })));
});

// ---------- Flood zones (GeoJSON FeatureCollection) ----------
app.get("/flood-zones", async (c) => {
  const rows = await db.select().from(floodZones).orderBy(asc(floodZones.id));
  return c.json({
    type: "FeatureCollection",
    features: rows.map((z) => ({
      type: "Feature",
      id: z.id,
      properties: { ...(z.properties as object), name: z.name },
      geometry: z.geometry,
    })),
  });
});

// ---------- Weather ----------
async function latestSnapshot() {
  const [snap] = await db.select().from(weatherSnapshots).orderBy(desc(weatherSnapshots.fetchedAt)).limit(1);
  return snap ?? null;
}

async function snapshotData(snapshotId: number): Promise<Record<number, Hourly>> {
  const rows = await db.select({ schoolId: weatherForecasts.schoolId, hourly: weatherForecasts.hourly })
    .from(weatherForecasts).where(eq(weatherForecasts.snapshotId, snapshotId));
  return Object.fromEntries(rows.map((r) => [r.schoolId, r.hourly as Hourly]));
}

async function fetchOpenMeteo(list: SchoolRow[]): Promise<Record<number, Hourly>> {
  const data: Record<number, Hourly> = {};
  for (let i = 0; i < list.length; i += WEATHER.CHUNK) {
    const part = list.slice(i, i + WEATHER.CHUNK);
    const params = new URLSearchParams({
      latitude: part.map((s) => s.lat).join(","),
      longitude: part.map((s) => s.lng).join(","),
      hourly: "precipitation,rain,temperature_2m,wind_speed_10m",
      forecast_days: "2",
      timezone: "auto",
    });
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, {
      signal: AbortSignal.timeout(WEATHER.TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    let json = await res.json();
    if (!Array.isArray(json)) json = [json];
    if (json.length !== part.length) throw new Error("Open-Meteo returned an unexpected count");
    part.forEach((s, j) => { if (json[j]?.hourly) data[s.id] = json[j].hourly; });
  }
  return data;
}

async function storeSnapshot(data: Record<number, Hourly>) {
  const entries = Object.entries(data);
  if (!entries.length) throw new Error("Open-Meteo returned no forecasts");
  const snap = await db.transaction(async (tx) => {
    const [row] = await tx.insert(weatherSnapshots).values({ schoolCount: entries.length }).returning();
    await tx.insert(weatherForecasts).values(
      entries.map(([schoolId, hourly]) => ({ snapshotId: row.id, schoolId: Number(schoolId), hourly })),
    );
    return row;
  });
  // Keep a short history; the snapshot just written is always kept
  const cutoff = new Date(Date.now() - WEATHER.KEEP_HISTORY_MS);
  await db.delete(weatherSnapshots)
    .where(and(lt(weatherSnapshots.fetchedAt, cutoff), ne(weatherSnapshots.id, snap.id)))
    .catch((err) => console.warn("Snapshot pruning failed:", err));
  return snap;
}

// One refresh at a time per instance, so concurrent visitors share a single Open-Meteo call
let inflight: Promise<{ t: number; data: Record<number, Hourly> }> | null = null;
function refreshWeather(list: SchoolRow[]) {
  inflight ??= (async () => {
    try {
      const data = await fetchOpenMeteo(list);
      const snap = await storeSnapshot(data);
      return { t: snap.fetchedAt.getTime(), data };
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

app.get("/weather", async (c) => {
  const force = c.req.query("refresh") === "1";
  const [list, snap] = await Promise.all([activeSchools(), latestSnapshot()]);
  const age = snap ? Date.now() - snap.fetchedAt.getTime() : Infinity;

  let cached: Record<number, Hourly> | null = null;
  if (snap) {
    cached = await snapshotData(snap.id);
    const complete = list.every((s) => cached![s.id]);
    const fresh = age < WEATHER.TTL_MS && complete;
    const tooSoon = age < WEATHER.MIN_FORCED_REFRESH_MS && complete;
    if ((fresh && !force) || (force && tooSoon)) {
      return c.json({ t: snap.fetchedAt.getTime(), stale: false, data: cached });
    }
  }

  try {
    const result = await refreshWeather(list);
    return c.json({ ...result, stale: false });
  } catch (err) {
    console.error("Weather fetch failed:", err);
    // Use the last good snapshot only while it is recent enough to be trusted
    if (snap && cached && age <= WEATHER.MAX_STALE_MS) {
      return c.json({ t: snap.fetchedAt.getTime(), stale: true, data: cached });
    }
    return c.json({ error: "Weather data unavailable" }, 503);
  }
});

// ---------- Alert log ----------
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

app.get("/alerts", async (c) => {
  const schoolId = Number(c.req.query("school_id"));
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 20, 1), 100);
  const where = Number.isInteger(schoolId) && schoolId > 0 ? eq(alertLogs.schoolId, schoolId) : undefined;
  const rows = await db.select().from(alertLogs).where(where).orderBy(desc(alertLogs.createdAt)).limit(limit);
  return c.json(rows);
});

app.post("/alerts", async (c) => {
  let body: Record<string, unknown>;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON" }, 400); }

  const channel = String(body.channel ?? "");
  if (!CHANNELS.has(channel)) return c.json({ error: "Invalid channel" }, 400);

  let schoolId: number | null = null;
  if (channel !== "report") {
    schoolId = Number(body.school_id);
    if (!Number.isInteger(schoolId)) return c.json({ error: "school_id is required" }, 400);
    const [exists] = await db.select({ id: schools.id }).from(schools).where(eq(schools.id, schoolId)).limit(1);
    if (!exists) return c.json({ error: "Unknown school" }, 404);
  }

  const level = body.level == null ? null : String(body.level);
  if (level !== null && !LEVELS.has(level)) return c.json({ error: "Invalid level" }, 400);

  const [row] = await db.insert(alertLogs).values({
    schoolId,
    channel,
    level,
    rain24h: num(body.rain_24h),
    peakTime: typeof body.peak_time === "string" ? body.peak_time.slice(0, 40) : null,
    peakMm: num(body.peak_mm),
    message: String(body.message ?? "").slice(0, 8000),
  }).returning();
  return c.json(row, 201);
});

// Latest alert per school, so the list and modal can show when a manager was last notified
app.get("/alerts/latest", async (c) => {
  const rows = await db.selectDistinctOn([alertLogs.schoolId], {
    school_id: alertLogs.schoolId, channel: alertLogs.channel, created_at: alertLogs.createdAt,
  }).from(alertLogs)
    .where(inArray(alertLogs.channel, ["whatsapp", "telegram"]))
    .orderBy(alertLogs.schoolId, desc(alertLogs.createdAt), desc(alertLogs.id));
  return c.json(rows);
});

app.notFound((c) => c.json({ error: "Not found" }, 404));

export default app;

export const config: Config = {
  path: "/api/*",
};
