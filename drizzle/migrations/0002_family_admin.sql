ALTER TABLE "families" ADD COLUMN "admin_id" uuid;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "joined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "families" ADD CONSTRAINT "families_admin_id_profiles_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Best guess for people who joined before this was recorded. It keeps the
-- admin label on the person who has it now.
UPDATE "profiles" SET "joined_at" = "created_at"
WHERE "family_id" IS NOT NULL AND "joined_at" IS NULL;
