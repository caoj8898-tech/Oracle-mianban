// Drizzle schema for the Oracle account / instance manager.
//
// All rows are local records the user maintains by hand (the dashboard's own
// disclaimer in the reference UI: statistics come from local tasks and sync
// records, not from live cloud verification). Nothing here is seeded.

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const tenancies = sqliteTable("tenancies", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  region: text("region").notNull().default(""),
  email: text("email").notNull().default(""),
  userOcid: text("user_ocid").notNull().default(""),
  tenancyOcid: text("tenancy_ocid").notNull().default(""),
  fingerprint: text("fingerprint").notNull().default(""),
  privateKeyPem: text("private_key_pem").notNull().default(""),
  compartmentOcid: text("compartment_ocid").notNull().default(""),
  subnetOcid: text("subnet_ocid").notNull().default(""),
  sshPublicKey: text("ssh_public_key").notNull().default(""),
  availabilityDomain: text("availability_domain").notNull().default(""),
  status: text("status", { enum: ["active", "error", "unchecked"] })
    .notNull()
    .default("unchecked"),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const tasks = sqliteTable("tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tenancyId: integer("tenancy_id"),
  name: text("name").notNull(),
  region: text("region").notNull().default(""),
  shape: text("shape").notNull().default(""),
  ocpus: real("ocpus").notNull().default(1),
  memoryGb: real("memory_gb").notNull().default(1),
  bootVolumeGb: integer("boot_volume_gb").notNull().default(50),
  osImage: text("os_image").notNull().default(""),
  availabilityDomain: text("availability_domain").notNull().default(""),
  imageOcid: text("image_ocid").notNull().default(""),
  subnetOcid: text("subnet_ocid").notNull().default(""),
  compartmentOcid: text("compartment_ocid").notNull().default(""),
  loginType: text("login_type", { enum: ["key", "password"] })
    .notNull()
    .default("key"),
  sshPassword: text("ssh_password").notNull().default(""),
  retryIntervalMin: integer("retry_interval_min").notNull().default(5),
  maxRetries: integer("max_retries").notNull().default(0),
  status: text("status", {
    enum: ["running", "paused", "success", "failed", "stopped"],
  })
    .notNull()
    .default("running"),
  attempts: integer("attempts").notNull().default(0),
  lastMessage: text("last_message").notNull().default(""),
  nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }),
  lastAttemptAt: integer("last_attempt_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const instances = sqliteTable("instances", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tenancyId: integer("tenancy_id"),
  name: text("name").notNull(),
  region: text("region").notNull().default(""),
  shape: text("shape").notNull().default(""),
  state: text("state", {
    enum: ["RUNNING", "STOPPED", "TERMINATED", "PROVISIONING"],
  })
    .notNull()
    .default("RUNNING"),
  publicIp: text("public_ip").notNull().default(""),
  privateIp: text("private_ip").notNull().default(""),
  ocpus: real("ocpus").notNull().default(1),
  memoryGb: real("memory_gb").notNull().default(1),
  ociId: text("oci_id").notNull().default(""),
  source: text("source", { enum: ["task", "manual"] })
    .notNull()
    .default("manual"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const networks = sqliteTable("networks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tenancyId: integer("tenancy_id"),
  kind: text("kind", { enum: ["vcn", "subnet", "security", "nsg"] })
    .notNull()
    .default("vcn"),
  name: text("name").notNull(),
  cidr: text("cidr").notNull().default(""),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const logs = sqliteTable("logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  level: text("level", { enum: ["info", "success", "warn", "error"] })
    .notNull()
    .default("info"),
  message: text("message").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull().default(""),
});
