ALTER TABLE `tenancies` ADD COLUMN `private_key_pem` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `tenancies` ADD COLUMN `compartment_ocid` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `tenancies` ADD COLUMN `subnet_ocid` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `tenancies` ADD COLUMN `ssh_public_key` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `tenancies` ADD COLUMN `availability_domain` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `tasks` ADD COLUMN `availability_domain` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `tasks` ADD COLUMN `image_ocid` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `tasks` ADD COLUMN `subnet_ocid` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `tasks` ADD COLUMN `compartment_ocid` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `tasks` ADD COLUMN `next_attempt_at` integer;
--> statement-breakpoint
ALTER TABLE `tasks` ADD COLUMN `last_attempt_at` integer;
--> statement-breakpoint
ALTER TABLE `instances` ADD COLUMN `oci_id` text DEFAULT '' NOT NULL;
