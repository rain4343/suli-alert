import { index, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

export const ALERT_CATEGORIES = ["power", "water", "traffic", "weather", "safety", "other"] as const;
export const ALERT_SEVERITIES = ["info", "warning", "critical"] as const;

export type AlertCategory = (typeof ALERT_CATEGORIES)[number];
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export const alerts = pgTable(
  "alerts",
  {
    id: serial().primaryKey(),
    title: text().notNull(),
    details: text().notNull().default(""),
    category: text().$type<AlertCategory>().notNull(),
    severity: text().$type<AlertSeverity>().notNull().default("info"),
    neighborhood: text().notNull(),
    confirmations: integer().notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    index("alerts_created_at_idx").on(table.createdAt),
    index("alerts_category_idx").on(table.category),
  ],
);

export type Alert = typeof alerts.$inferSelect;
