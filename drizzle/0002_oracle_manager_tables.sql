DROP TABLE IF EXISTS `entries`;
--> statement-breakpoint
CREATE TABLE `tenancies` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `name` text NOT NULL,
  `region` text DEFAULT '' NOT NULL,
  `email` text DEFAULT '' NOT NULL,
  `user_ocid` text DEFAULT '' NOT NULL,
  `tenancy_ocid` text DEFAULT '' NOT NULL,
  `fingerprint` text DEFAULT '' NOT NULL,
  `status` text DEFAULT 'unchecked' NOT NULL,
  `note` text DEFAULT '' NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tasks` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `tenancy_id` integer,
  `name` text NOT NULL,
  `region` text DEFAULT '' NOT NULL,
  `shape` text DEFAULT '' NOT NULL,
  `ocpus` real DEFAULT 1 NOT NULL,
  `memory_gb` real DEFAULT 1 NOT NULL,
  `boot_volume_gb` integer DEFAULT 50 NOT NULL,
  `os_image` text DEFAULT '' NOT NULL,
  `retry_interval_min` integer DEFAULT 5 NOT NULL,
  `max_retries` integer DEFAULT 0 NOT NULL,
  `status` text DEFAULT 'running' NOT NULL,
  `attempts` integer DEFAULT 0 NOT NULL,
  `last_message` text DEFAULT '' NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `instances` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `tenancy_id` integer,
  `name` text NOT NULL,
  `region` text DEFAULT '' NOT NULL,
  `shape` text DEFAULT '' NOT NULL,
  `state` text DEFAULT 'RUNNING' NOT NULL,
  `public_ip` text DEFAULT '' NOT NULL,
  `private_ip` text DEFAULT '' NOT NULL,
  `ocpus` real DEFAULT 1 NOT NULL,
  `memory_gb` real DEFAULT 1 NOT NULL,
  `source` text DEFAULT 'manual' NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `networks` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `tenancy_id` integer,
  `kind` text DEFAULT 'vcn' NOT NULL,
  `name` text NOT NULL,
  `cidr` text DEFAULT '' NOT NULL,
  `note` text DEFAULT '' NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `logs` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `level` text DEFAULT 'info' NOT NULL,
  `message` text NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
  `key` text PRIMARY KEY NOT NULL,
  `value` text DEFAULT '' NOT NULL
);
