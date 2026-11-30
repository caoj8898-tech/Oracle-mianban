ALTER TABLE `tasks` ADD COLUMN `login_type` text DEFAULT 'key' NOT NULL;
--> statement-breakpoint
ALTER TABLE `tasks` ADD COLUMN `ssh_password` text DEFAULT '' NOT NULL;
