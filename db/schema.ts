import {
  pgTable, integer, serial, text, boolean, doublePrecision, timestamp, jsonb, index, primaryKey,
} from "drizzle-orm/pg-core";

// Schools monitored for flood risk. IDs are the official school codes.
export const schools = pgTable("schools", {
  id: integer().primaryKey(),
  name: text().notNull(),
  lat: doublePrecision().notNull(),
  lng: doublePrecision().notNull(),
  managerPhone: text("manager_phone").notNull().default(""),
  floodProne: boolean("flood_prone").notNull().default(false),
  active: boolean().notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Flood-prone areas. Schools inside these polygons use the lower danger threshold.
export const floodZones = pgTable("flood_zones", {
  id: serial().primaryKey(),
  name: text().notNull().default(""),
  geometry: jsonb().notNull(), // GeoJSON Polygon or MultiPolygon
  properties: jsonb().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// One row per successful Open-Meteo fetch covering all schools.
export const weatherSnapshots = pgTable("weather_snapshots", {
  id: serial().primaryKey(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  source: text().notNull().default("open-meteo"),
  schoolCount: integer("school_count").notNull(),
}, (t) => [index("weather_snapshots_fetched_at_idx").on(t.fetchedAt)]);

// Hourly forecast for each school within a snapshot.
export const weatherForecasts = pgTable("weather_forecasts", {
  snapshotId: integer("snapshot_id").notNull().references(() => weatherSnapshots.id, { onDelete: "cascade" }),
  schoolId: integer("school_id").notNull().references(() => schools.id, { onDelete: "cascade" }),
  hourly: jsonb().notNull(), // { time[], precipitation[], rain[], temperature_2m[], wind_speed_10m[] }
}, (t) => [
  primaryKey({ columns: [t.snapshotId, t.schoolId] }),
  index("weather_forecasts_school_idx").on(t.schoolId),
]);

// Alerts sent to school managers and risk reports copied by operators.
export const alertLogs = pgTable("alert_logs", {
  id: serial().primaryKey(),
  schoolId: integer("school_id").references(() => schools.id, { onDelete: "set null" }),
  channel: text().notNull(), // whatsapp | telegram | report
  level: text(), // safe | warning | danger (null for reports)
  rain24h: doublePrecision("rain_24h"),
  peakTime: text("peak_time"),
  peakMm: doublePrecision("peak_mm"),
  message: text().notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("alert_logs_school_created_idx").on(t.schoolId, t.createdAt),
  index("alert_logs_created_idx").on(t.createdAt),
]);
