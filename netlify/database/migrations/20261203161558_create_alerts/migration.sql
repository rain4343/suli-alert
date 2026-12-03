CREATE TABLE "alerts" (
	"id" serial PRIMARY KEY,
	"title" text NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"category" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"neighborhood" text NOT NULL,
	"confirmations" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "alerts_created_at_idx" ON "alerts" ("created_at");--> statement-breakpoint
CREATE INDEX "alerts_category_idx" ON "alerts" ("category");