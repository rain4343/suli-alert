CREATE TABLE "alert_logs" (
	"id" serial PRIMARY KEY,
	"school_id" integer,
	"channel" text NOT NULL,
	"level" text,
	"rain_24h" double precision,
	"peak_time" text,
	"peak_mm" double precision,
	"message" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flood_zones" (
	"id" serial PRIMARY KEY,
	"name" text DEFAULT '' NOT NULL,
	"geometry" jsonb NOT NULL,
	"properties" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "schools" (
	"id" integer PRIMARY KEY,
	"name" text NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"manager_phone" text DEFAULT '' NOT NULL,
	"flood_prone" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "weather_forecasts" (
	"snapshot_id" integer,
	"school_id" integer,
	"hourly" jsonb NOT NULL,
	CONSTRAINT "weather_forecasts_pkey" PRIMARY KEY("snapshot_id","school_id")
);
--> statement-breakpoint
CREATE TABLE "weather_snapshots" (
	"id" serial PRIMARY KEY,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text DEFAULT 'open-meteo' NOT NULL,
	"school_count" integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX "alert_logs_school_created_idx" ON "alert_logs" ("school_id","created_at");--> statement-breakpoint
CREATE INDEX "alert_logs_created_idx" ON "alert_logs" ("created_at");--> statement-breakpoint
CREATE INDEX "weather_forecasts_school_idx" ON "weather_forecasts" ("school_id");--> statement-breakpoint
CREATE INDEX "weather_snapshots_fetched_at_idx" ON "weather_snapshots" ("fetched_at");--> statement-breakpoint
ALTER TABLE "alert_logs" ADD CONSTRAINT "alert_logs_school_id_schools_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "weather_forecasts" ADD CONSTRAINT "weather_forecasts_snapshot_id_weather_snapshots_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "weather_snapshots"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "weather_forecasts" ADD CONSTRAINT "weather_forecasts_school_id_schools_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE CASCADE;