import type { Config } from "@netlify/server";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../../db/index.ts";
import {
  ALERT_CATEGORIES,
  ALERT_SEVERITIES,
  alerts,
  type AlertCategory,
  type AlertSeverity,
} from "../../db/schema.ts";

const app = new Hono().basePath("/api");

const isCategory = (v: unknown): v is AlertCategory =>
  typeof v === "string" && (ALERT_CATEGORIES as readonly string[]).includes(v);
const isSeverity = (v: unknown): v is AlertSeverity =>
  typeof v === "string" && (ALERT_SEVERITIES as readonly string[]).includes(v);

const cleanText = (v: unknown, max: number) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

const parseId = (raw: string) => {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
};

app.get("/health", async (c) => {
  await db.execute(sql`select 1`);
  return c.json({ ok: true });
});

// List alerts. Query: ?status=active|resolved|all&category=<category>
app.get("/alerts", async (c) => {
  const status = c.req.query("status") ?? "active";
  const category = c.req.query("category");

  const filters = [];
  if (status === "active") filters.push(isNull(alerts.resolvedAt));
  else if (status === "resolved") filters.push(sql`${alerts.resolvedAt} is not null`);
  if (category && isCategory(category)) filters.push(eq(alerts.category, category));

  const rows = await db
    .select()
    .from(alerts)
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(desc(alerts.createdAt))
    .limit(100);

  return c.json(rows);
});

app.post("/alerts", async (c) => {
  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const title = cleanText(body.title, 120);
  const details = cleanText(body.details, 1000);
  const neighborhood = cleanText(body.neighborhood, 80);
  const { category, severity = "info" } = body;

  if (!title) return c.json({ error: "Title is required" }, 400);
  if (!neighborhood) return c.json({ error: "Neighborhood is required" }, 400);
  if (!isCategory(category)) return c.json({ error: "Invalid category" }, 400);
  if (!isSeverity(severity)) return c.json({ error: "Invalid severity" }, 400);

  const [created] = await db
    .insert(alerts)
    .values({ title, details, neighborhood, category, severity })
    .returning();

  return c.json(created, 201);
});

// "I'm affected too" — bumps the confirmation counter.
app.post("/alerts/:id/confirm", async (c) => {
  const id = parseId(c.req.param("id"));
  if (!id) return c.json({ error: "Invalid id" }, 400);

  const [updated] = await db
    .update(alerts)
    .set({ confirmations: sql`${alerts.confirmations} + 1` })
    .where(and(eq(alerts.id, id), isNull(alerts.resolvedAt)))
    .returning();

  return updated ? c.json(updated) : c.json({ error: "Alert not found or already resolved" }, 404);
});

app.post("/alerts/:id/resolve", async (c) => {
  const id = parseId(c.req.param("id"));
  if (!id) return c.json({ error: "Invalid id" }, 400);

  const [updated] = await db
    .update(alerts)
    .set({ resolvedAt: new Date() })
    .where(and(eq(alerts.id, id), isNull(alerts.resolvedAt)))
    .returning();

  return updated ? c.json(updated) : c.json({ error: "Alert not found or already resolved" }, 404);
});

app.notFound((c) => c.json({ error: "Not found" }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Internal server error" }, 500);
});

export default app;

export const config: Config = {
  path: "/api/*",
};
