// Actions for the Oracle account / instance manager.
//
// Tenancies store real OCI API credentials (user OCID, tenancy OCID,
// fingerprint and the API private key PEM) so this panel can call the
// Oracle Cloud Infrastructure API directly. Boot tasks are executed
// against the real OCI Compute API: runTaskOnce performs a single
// LaunchInstance attempt, tickExecutor (invoked every minute by a
// scheduled job) advances every due running task, and every outcome
// is written to the operation log. Private keys are never returned
// to the client and never written to logs.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import { privileged } from "@space/privileged";
import * as schema from "./schema";

type Db = ReturnType<Ctx["db"]>;

async function writeLog(
  db: Db,
  level: "info" | "success" | "warn" | "error",
  message: string,
) {
  await db.insert(schema.logs).values({ level, message });
}

/* ---------------- OCI API client (HTTP Signature v1, RSA-SHA256) ---------------- */

type TenancyRow = typeof schema.tenancies.$inferSelect;
type TaskRow = typeof schema.tasks.$inferSelect;

interface OciResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  text: string;
  requestId: string;
}

function missingCredFields(t: TenancyRow): string[] {
  const missing: string[] = [];
  if (!t.region) missing.push("主区域");
  if (!t.userOcid) missing.push("User OCID");
  if (!t.tenancyOcid) missing.push("Tenancy OCID");
  if (!t.fingerprint) missing.push("API 密钥指纹");
  if (!t.privateKeyPem) missing.push("API 私钥 PEM");
  return missing;
}

function pemToPkcs8(pem: string): ArrayBuffer {
  const isPkcs1 = pem.includes("BEGIN RSA PRIVATE KEY");
  const b64 = pem
    .replace(/-----BEGIN [^-]+-----/, "")
    .replace(/-----END [^-]+-----/, "")
    .replace(/\s+/g, "");
  const bin = atob(b64);
  const der = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) der[i] = bin.charCodeAt(i);
  if (!isPkcs1) return der.buffer as ArrayBuffer;
  // Wrap PKCS#1 DER into a PKCS#8 envelope so WebCrypto can import it.
  const algId = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01,
    0x01, 0x05, 0x00,
  ]);
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const octetHeader = new Uint8Array([
    0x04, 0x82, (der.length >> 8) & 0xff, der.length & 0xff,
  ]);
  const innerLen = version.length + algId.length + octetHeader.length + der.length;
  const out = new Uint8Array(4 + innerLen);
  let o = 0;
  out[o++] = 0x30;
  out[o++] = 0x82;
  out[o++] = (innerLen >> 8) & 0xff;
  out[o++] = innerLen & 0xff;
  out.set(version, o); o += version.length;
  out.set(algId, o); o += algId.length;
  out.set(octetHeader, o); o += octetHeader.length;
  out.set(der, o);
  return out.buffer as ArrayBuffer;
}

function bytesToBase64(buf: ArrayBuffer): string {
  let bin = "";
  for (const b of new Uint8Array(buf)) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function sha256Base64(str: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(str),
  );
  return bytesToBase64(digest);
}

async function ociFetch(
  tenancy: TenancyRow,
  method: "GET" | "POST" | "DELETE",
  service: "identity" | "iaas",
  path: string,
  bodyObj?: unknown,
): Promise<OciResult> {
  const region = tenancy.region;
  const host = `${service}.${region}.oraclecloud.com`;
  const url = `https://${host}${path}`;
  const date = new Date().toUTCString();
  const bodyStr = bodyObj !== undefined ? JSON.stringify(bodyObj) : "";
  const headers: Record<string, string> = { date, host };
  let signingHeaders: string[];
  if (method === "POST") {
    headers["x-content-sha256"] = await sha256Base64(bodyStr);
    headers["content-type"] = "application/json";
    headers["content-length"] = String(new TextEncoder().encode(bodyStr).length);
    signingHeaders = [
      "(request-target)",
      "date",
      "host",
      "content-length",
      "content-type",
      "x-content-sha256",
    ];
  } else {
    signingHeaders = ["(request-target)", "date", "host"];
  }
  const requestTarget = `${method.toLowerCase()} ${path}`;
  const signingString = signingHeaders
    .map((h) =>
      h === "(request-target)"
        ? `(request-target): ${requestTarget}`
        : `${h}: ${headers[h] ?? ""}`,
    )
    .join("\n");
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(tenancy.privateKeyPem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingString),
  );
  const signature = bytesToBase64(sigBuf);
  const keyId = `${tenancy.tenancyOcid}/${tenancy.userOcid}/${tenancy.fingerprint}`;
  headers["authorization"] =
    `Signature version="1",keyId="${keyId}",algorithm="rsa-sha256",headers="${signingHeaders.join(" ")}",signature="${signature}"`;
  const res = await fetch(url, {
    method,
    headers,
    body: method === "POST" ? bodyStr : undefined,
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return {
    status: res.status,
    json,
    text,
    requestId: res.headers.get("opc-request-id") ?? "",
  };
}

function ociErrorInfo(r: OciResult): { code: string; message: string } {
  const j = r.json as { code?: string; message?: string } | null;
  return {
    code: j?.code ?? `HTTP ${r.status}`,
    message: j?.message ?? r.text.slice(0, 200) ?? `HTTP ${r.status}`,
  };
}

/**
 * Builds the LaunchInstance metadata for a task: the tenancy's SSH
 * public key (key login) and/or a base64 cloud-init user_data that
 * enables SSH password login with the task's password (password
 * login, the same approach oracle-panel uses). Password login also
 * unlocks the default opc/ubuntu users so the password works over SSH.
 */
function buildLaunchMetadata(
  tenancy: TenancyRow,
  task: TaskRow,
): Record<string, string> {
  const metadata: Record<string, string> = {};
  if (tenancy.sshPublicKey) {
    metadata.ssh_authorized_keys = tenancy.sshPublicKey;
  }
  if (task.loginType === "password" && task.sshPassword) {
    const script = [
      "#cloud-config",
      "ssh_pwauth: true",
      "chpasswd:",
      "  expire: false",
      "  users:",
      `    - name: opc`,
      `      password: ${JSON.stringify(task.sshPassword)}`,
      `      type: text`,
      `    - name: ubuntu`,
      `      password: ${JSON.stringify(task.sshPassword)}`,
      `      type: text`,
      "runcmd:",
      "  - sed -i 's/^#*PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config || true",
      "  - systemctl restart sshd || systemctl restart ssh || true",
      "",
    ].join("\n");
    metadata.user_data = btoa(
      String.fromCharCode(...new TextEncoder().encode(script)),
    );
  }
  return metadata;
}

function isCapacityError(code: string, message: string, status: number): boolean {
  const s = `${code} ${message}`.toLowerCase();
  return (
    status === 429 ||
    s.includes("out of host capacity") ||
    s.includes("outofcapacity") ||
    s.includes("too many requests") ||
    s.includes("toomanyrequests") ||
    s.includes("limit exceeded") ||
    s.includes("limitexceeded") ||
    s.includes("capacity")
  );
}

async function getSettingValue(db: Db, key: string): Promise<string> {
  const rows = await db
    .select()
    .from(schema.settings)
    .where(eq(schema.settings.key, key));
  return rows[0]?.value ?? "";
}

/**
 * Returns the ordered list of availability domains to try for a task:
 * the explicitly configured AD first (if any), then every AD in the
 * region, so a capacity error in one AD automatically rotates to the
 * next within the same attempt (unless the rotateAds setting is off,
 * in which case only the first AD is used).
 */
async function resolveAdList(
  db: Db,
  tenancy: TenancyRow,
  task: TaskRow,
): Promise<{ ads: string[] } | { error: string; requestId?: string }> {
  const rotate = (await getSettingValue(db, "rotateAds")) !== "0";
  const r = await ociFetch(
    tenancy,
    "GET",
    "identity",
    `/20160918/availabilityDomains?compartmentId=${encodeURIComponent(tenancy.tenancyOcid)}`,
  );
  if (r.status !== 200 || !Array.isArray(r.json) || r.json.length === 0) {
    const direct = task.availabilityDomain || tenancy.availabilityDomain;
    if (direct) return { ads: [direct] };
    const info = ociErrorInfo(r);
    return {
      error: `获取可用性域失败：${info.code} ${info.message}`,
      requestId: r.requestId,
    };
  }
  const all = (r.json as { name?: string }[])
    .map((a) => a.name ?? "")
    .filter(Boolean);
  const preferred = task.availabilityDomain || tenancy.availabilityDomain;
  const ordered = preferred
    ? [preferred, ...all.filter((a) => a !== preferred)]
    : all;
  return { ads: rotate ? ordered : ordered.slice(0, 1) };
}

async function resolveImageId(
  tenancy: TenancyRow,
  task: TaskRow,
  compartmentId: string,
): Promise<{ imageId: string } | { error: string; requestId?: string }> {
  if (task.imageOcid) return { imageId: task.imageOcid };
  if (task.osImage.startsWith("ocid1.image.")) return { imageId: task.osImage };
  const qs = new URLSearchParams({
    compartmentId,
    shape: task.shape,
    sortBy: "TIMECREATED",
    sortOrder: "DESC",
    limit: "100",
  });
  const r = await ociFetch(tenancy, "GET", "iaas", `/20160918/images?${qs.toString()}`);
  if (r.status !== 200 || !Array.isArray(r.json)) {
    const info = ociErrorInfo(r);
    return {
      error: `查询镜像列表失败：${info.code} ${info.message}`,
      requestId: r.requestId,
    };
  }
  const images = r.json as { id: string; displayName?: string; operatingSystem?: string }[];
  if (!task.osImage) {
    // Auto-select: newest Canonical Ubuntu image for this shape,
    // falling back to the newest image available for the shape.
    const auto =
      images.find((im) =>
        `${im.operatingSystem ?? ""} ${im.displayName ?? ""}`
          .toLowerCase()
          .includes("ubuntu"),
      ) ?? images[0];
    if (!auto) return { error: "该机型没有可用镜像，请改填镜像 OCID" };
    return { imageId: auto.id };
  }
  const needle = task.osImage.toLowerCase();
  const match =
    images.find((im) => (im.displayName ?? "").toLowerCase().includes(needle)) ??
    images.find((im) => (im.operatingSystem ?? "").toLowerCase().includes(needle)) ??
    images.find((im) => needle.includes((im.operatingSystem ?? "___").toLowerCase()));
  if (!match) {
    return {
      error: `在镜像列表中找不到与「${task.osImage}」匹配的镜像，请改填镜像 OCID`,
    };
  }
  return { imageId: match.id };
}

/**
 * Performs ONE real LaunchInstance attempt for a task. Shared by
 * runTaskOnce (manual) and tickExecutor (scheduled). Always writes a
 * log entry and updates attempts / lastMessage / nextAttemptAt.
 */
async function performTaskAttempt(
  db: Db,
  task: TaskRow,
): Promise<{ outcome: string; message: string }> {
  const now = new Date();
  const attempts = task.attempts + 1;
  const nextAt = new Date(now.getTime() + task.retryIntervalMin * 60_000);
  const fail = async (
    level: "warn" | "error",
    outcome: string,
    message: string,
  ) => {
    const hitLimit = task.maxRetries > 0 && attempts >= task.maxRetries;
    await db
      .update(schema.tasks)
      .set({
        status: hitLimit ? "failed" : task.status,
        attempts,
        lastMessage: hitLimit ? `${message}（已达到最大重试次数）` : message,
        lastAttemptAt: now,
        nextAttemptAt: hitLimit ? null : nextAt,
        updatedAt: now,
      })
      .where(eq(schema.tasks.id, task.id));
    await writeLog(db, level, `开机任务「${task.name}」第 ${attempts} 次尝试：${message}`);
    return { outcome, message };
  };

  if (!task.tenancyId) {
    return fail("error", "config_error", "任务未指定所属租户，无法调用 OCI API");
  }
  const tRows = await db
    .select()
    .from(schema.tenancies)
    .where(eq(schema.tenancies.id, task.tenancyId));
  const tenancy = tRows[0];
  if (!tenancy) {
    return fail("error", "config_error", "所属租户不存在，无法调用 OCI API");
  }
  const missing = missingCredFields(tenancy);
  if (missing.length > 0) {
    return fail(
      "error",
      "config_error",
      `租户「${tenancy.name}」API 凭据不完整，缺少：${missing.join("、")}`,
    );
  }
  const compartmentId =
    task.compartmentOcid || tenancy.compartmentOcid || tenancy.tenancyOcid;
  const subnetId = task.subnetOcid || tenancy.subnetOcid;
  if (!subnetId) {
    return fail(
      "error",
      "config_error",
      "未指定子网 OCID：请在任务或租户里填写 subnetOcid",
    );
  }
  const adRes = await resolveAdList(db, tenancy, task);
  if ("error" in adRes) {
    return fail("error", "api_error", adRes.error + (adRes.requestId ? `（request-id: ${adRes.requestId}）` : ""));
  }
  const imgRes = await resolveImageId(tenancy, task, compartmentId);
  if ("error" in imgRes) {
    return fail("error", "config_error", imgRes.error + (imgRes.requestId ? `（request-id: ${imgRes.requestId}）` : ""));
  }
  const region = task.region || tenancy.region;
  const tenancyForCall: TenancyRow = { ...tenancy, region };
  // Try each availability domain in order; a capacity error in one AD
  // automatically rotates to the next AD within this same attempt.
  let lastMsg = "";
  for (const ad of adRes.ads) {
    const payload: Record<string, unknown> = {
      availabilityDomain: ad,
      compartmentId,
      shape: task.shape,
      displayName: task.name,
      shapeConfig: { ocpus: task.ocpus, memoryInGBs: task.memoryGb },
      sourceDetails: {
        sourceType: "image",
        imageId: imgRes.imageId,
        bootVolumeSizeInGBs: task.bootVolumeGb,
      },
      createVnicDetails: { subnetId, assignPublicIp: true },
      metadata: buildLaunchMetadata(tenancy, task),
    };
    let r: OciResult;
    try {
      r = await ociFetch(tenancyForCall, "POST", "iaas", "/20160918/instances", payload);
    } catch (e) {
      return fail("error", "network_error", `调用 OCI API 网络失败：${e instanceof Error ? e.message : String(e)}`);
    }
    if (r.status >= 200 && r.status < 300 && r.json) {
      const inst = r.json as {
        id?: string;
        displayName?: string;
        lifecycleState?: string;
        shape?: string;
        shapeConfig?: { ocpus?: number; memoryInGBs?: number };
      };
      const ociId = inst.id ?? "";
      await db
        .update(schema.tasks)
        .set({
          status: "success",
          attempts,
          lastMessage: `创建成功（可用区 ${ad}）${ociId ? `：${ociId}` : ""}`,
          lastAttemptAt: now,
          nextAttemptAt: null,
          updatedAt: now,
        })
        .where(eq(schema.tasks.id, task.id));
      await db.insert(schema.instances).values({
        tenancyId: task.tenancyId,
        name: inst.displayName || task.name,
        region,
        shape: inst.shape || task.shape,
        state:
          inst.lifecycleState === "RUNNING"
            ? "RUNNING"
            : inst.lifecycleState === "TERMINATED"
              ? "TERMINATED"
              : inst.lifecycleState === "STOPPED"
                ? "STOPPED"
                : "PROVISIONING",
        ocpus: inst.shapeConfig?.ocpus ?? task.ocpus,
        memoryGb: inst.shapeConfig?.memoryInGBs ?? task.memoryGb,
        ociId,
        source: "task",
      });
      await writeLog(
        db,
        "success",
        `开机任务「${task.name}」第 ${attempts} 次尝试创建成功（可用区 ${ad}），实例 OCID：${ociId || "未知"}（request-id: ${r.requestId || "无"}）`,
      );
      return { outcome: "success", message: `创建成功：${ociId}` };
    }
    const info = ociErrorInfo(r);
    const msg = `${info.code}：${info.message}（HTTP ${r.status}，request-id: ${r.requestId || "无"}）`;
    if (isCapacityError(info.code, info.message, r.status)) {
      lastMsg = msg;
      if (adRes.ads.length > 1) {
        await writeLog(
          db,
          "warn",
          `开机任务「${task.name}」第 ${attempts} 次尝试：可用区 ${ad} 容量不足，自动换区重试 — ${msg}`,
        );
      }
      continue;
    }
    return fail("error", "api_error", msg);
  }
  return fail(
    "warn",
    "capacity",
    `全部 ${adRes.ads.length} 个可用区容量不足/限流，等待下一次重试 — ${lastMsg}`,
  );
}

/**
 * Returns the primary VNIC id of an instance, or "" when it cannot be
 * determined (best effort).
 */
async function fetchPrimaryVnicId(
  tenancy: TenancyRow,
  compartmentId: string,
  instanceId: string,
): Promise<string> {
  try {
    const qs = new URLSearchParams({ compartmentId, instanceId });
    const r = await ociFetch(tenancy, "GET", "iaas", `/20160918/vnicAttachments?${qs.toString()}`);
    if (r.status !== 200 || !Array.isArray(r.json) || r.json.length === 0) {
      return "";
    }
    return String((r.json[0] as { vnicId?: string }).vnicId ?? "");
  } catch {
    return "";
  }
}

/**
 * Fetches the primary VNIC IPs for one instance (best effort: any
 * failure leaves the IPs blank rather than failing the whole sync).
 */
async function fetchInstanceIps(
  tenancy: TenancyRow,
  compartmentId: string,
  instanceId: string,
): Promise<{ publicIp: string; privateIp: string }> {
  try {
    const qs = new URLSearchParams({ compartmentId, instanceId });
    const r = await ociFetch(tenancy, "GET", "iaas", `/20160918/vnicAttachments?${qs.toString()}`);
    if (r.status !== 200 || !Array.isArray(r.json) || r.json.length === 0) {
      return { publicIp: "", privateIp: "" };
    }
    const vnicId = (r.json[0] as { vnicId?: string }).vnicId;
    if (!vnicId) return { publicIp: "", privateIp: "" };
    const v = await ociFetch(tenancy, "GET", "iaas", `/20160918/vnics/${encodeURIComponent(vnicId)}`);
    if (v.status !== 200 || !v.json) return { publicIp: "", privateIp: "" };
    const vnic = v.json as { publicIp?: string; privateIp?: string };
    return { publicIp: vnic.publicIp ?? "", privateIp: vnic.privateIp ?? "" };
  } catch {
    return { publicIp: "", privateIp: "" };
  }
}

/**
 * Lists real instances for a tenancy from OCI and upserts them locally
 * (including public/private IPs from the primary VNIC). Returns the
 * number synced and how many rows changed state, so the scheduled
 * auto-sync can log only meaningful changes.
 */
async function syncTenancyInstances(
  db: Db,
  tenancy: TenancyRow,
  regionOverride?: string,
): Promise<{ ok: boolean; message: string; synced: number; changed: number }> {
  const effTenancy: TenancyRow = regionOverride
    ? { ...tenancy, region: regionOverride }
    : tenancy;
  const compartmentId = tenancy.compartmentOcid || tenancy.tenancyOcid;
  const qs = new URLSearchParams({ compartmentId, limit: "100" });
  const r = await ociFetch(effTenancy, "GET", "iaas", `/20160918/instances?${qs.toString()}`);
  if (r.status !== 200 || !Array.isArray(r.json)) {
    const info = ociErrorInfo(r);
    return {
      ok: false,
      message: `${info.code}：${info.message}（HTTP ${r.status}，request-id: ${r.requestId || "无"}）`,
      synced: 0,
      changed: 0,
    };
  }
  let synced = 0;
  let changed = 0;
  for (const raw of r.json as Record<string, unknown>[]) {
    const ociId = String(raw.id ?? "");
    if (!ociId) continue;
    const stateRaw = String(raw.lifecycleState ?? "PROVISIONING");
    const state =
      stateRaw === "RUNNING"
        ? "RUNNING"
        : stateRaw === "TERMINATED" || stateRaw === "TERMINATING"
          ? "TERMINATED"
          : stateRaw === "STOPPED" || stateRaw === "STOPPING"
            ? "STOPPED"
            : "PROVISIONING";
    const shapeConfig = (raw.shapeConfig ?? {}) as { ocpus?: number; memoryInGBs?: number };
    const ips = await fetchInstanceIps(effTenancy, compartmentId, ociId);
    const existing = await db
      .select()
      .from(schema.instances)
      .where(eq(schema.instances.ociId, ociId));
    const values = {
      tenancyId: tenancy.id,
      name: String(raw.displayName ?? "OCI 实例"),
      region: effTenancy.region,
      shape: String(raw.shape ?? ""),
      state: state as "RUNNING" | "STOPPED" | "TERMINATED" | "PROVISIONING",
      publicIp: ips.publicIp,
      privateIp: ips.privateIp,
      ocpus: Number(shapeConfig.ocpus ?? 1),
      memoryGb: Number(shapeConfig.memoryInGBs ?? 1),
    };
    if (existing[0]) {
      if (existing[0].state !== state) changed++;
      await db
        .update(schema.instances)
        .set(values)
        .where(eq(schema.instances.id, existing[0].id));
    } else {
      changed++;
      await db.insert(schema.instances).values({ ...values, ociId, source: "manual" });
    }
    synced++;
  }
  return { ok: true, message: `同步完成：${synced} 条实例`, synced, changed };
}

/**
 * One-click public IP change (the oracle-panel approach): find the
 * instance's primary private IP, delete its current ephemeral public
 * IP, then reserve a fresh ephemeral public IP on the same private IP.
 * The instance itself is never restarted. Returns the new public IP.
 */
async function changeInstancePublicIp(
  tenancy: TenancyRow,
  instance: typeof schema.instances.$inferSelect,
): Promise<{ ok: boolean; message: string; newIp?: string }> {
  const compartmentId = tenancy.compartmentOcid || tenancy.tenancyOcid;
  const vnicId = await fetchPrimaryVnicId(tenancy, compartmentId, instance.ociId);
  if (!vnicId) {
    return { ok: false, message: "找不到实例的主网卡（VNIC），无法换 IP" };
  }
  const lp = await ociFetch(
    tenancy,
    "GET",
    "iaas",
    `/20160918/privateIps?vnicId=${encodeURIComponent(vnicId)}`,
  );
  if (lp.status !== 200 || !Array.isArray(lp.json) || lp.json.length === 0) {
    const info = ociErrorInfo(lp);
    return {
      ok: false,
      message: `查询内网 IP 失败：${info.code} ${info.message}（request-id: ${lp.requestId || "无"}）`,
    };
  }
  const privates = lp.json as { id: string; isPrimary?: boolean }[];
  const primary = privates.find((p) => p.isPrimary) ?? privates[0];
  if (!primary) return { ok: false, message: "找不到实例的主内网 IP" };
  // The VNIC carries the availability domain, which the public-IP list
  // call needs when scoped to an AD.
  const vd = await ociFetch(
    tenancy,
    "GET",
    "iaas",
    `/20160918/vnics/${encodeURIComponent(vnicId)}`,
  );
  const ad = String(
    (vd.json as { availabilityDomain?: string } | null)?.availabilityDomain ?? "",
  );
  // Delete the current ephemeral public IP bound to this private IP.
  const lpub = await ociFetch(
    tenancy,
    "GET",
    "iaas",
    `/20160918/publicIps?compartmentId=${encodeURIComponent(compartmentId)}&scope=AVAILABILITY_DOMAIN&availabilityDomain=${encodeURIComponent(ad)}&privateIpId=${encodeURIComponent(primary.id)}`,
  );
  if (lpub.status === 200 && Array.isArray(lpub.json)) {
    for (const pub of lpub.json as { id: string }[]) {
      await ociFetch(
        tenancy,
        "DELETE",
        "iaas",
        `/20160918/publicIps/${encodeURIComponent(pub.id)}`,
      );
    }
  }
  const cr = await ociFetch(tenancy, "POST", "iaas", "/20160918/publicIps", {
    compartmentId,
    displayName: `${instance.name}-ip`,
    lifetime: "EPHEMERAL",
    privateIpId: primary.id,
  });
  if (cr.status < 200 || cr.status >= 300 || !cr.json) {
    const info = ociErrorInfo(cr);
    return {
      ok: false,
      message: `分配新公网 IP 失败：${info.code} ${info.message}（request-id: ${cr.requestId || "无"}）`,
    };
  }
  const newIp = String((cr.json as { ipAddress?: string }).ipAddress ?? "");
  return {
    ok: true,
    message: newIp ? `已换新公网 IP：${newIp}` : "已换 IP，稍后同步可看到新地址",
    newIp,
  };
}

const tenancyStatus = z.enum(["active", "error", "unchecked"]);
const taskStatus = z.enum(["running", "paused", "success", "failed", "stopped"]);
const instanceState = z.enum(["RUNNING", "STOPPED", "TERMINATED", "PROVISIONING"]);
const networkKind = z.enum(["vcn", "subnet", "security", "nsg"]);
const logLevel = z.enum(["info", "success", "warn", "error"]);

const tenancyOut = z.object({
  id: z.number(),
  name: z.string(),
  region: z.string(),
  email: z.string(),
  userOcid: z.string(),
  tenancyOcid: z.string(),
  fingerprint: z.string(),
  hasPrivateKey: z.boolean(),
  compartmentOcid: z.string(),
  subnetOcid: z.string(),
  sshPublicKey: z.string(),
  availabilityDomain: z.string(),
  status: tenancyStatus,
  note: z.string(),
  createdAt: z.string(),
});

const taskOut = z.object({
  id: z.number(),
  tenancyId: z.number().nullable(),
  tenancyName: z.string(),
  name: z.string(),
  region: z.string(),
  shape: z.string(),
  ocpus: z.number(),
  memoryGb: z.number(),
  bootVolumeGb: z.number(),
  osImage: z.string(),
  availabilityDomain: z.string(),
  imageOcid: z.string(),
  subnetOcid: z.string(),
  compartmentOcid: z.string(),
  loginType: z.enum(["key", "password"]),
  hasSshPassword: z.boolean(),
  retryIntervalMin: z.number(),
  maxRetries: z.number(),
  status: taskStatus,
  attempts: z.number(),
  lastMessage: z.string(),
  nextAttemptAt: z.string().nullable(),
  lastAttemptAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const instanceOut = z.object({
  id: z.number(),
  tenancyId: z.number().nullable(),
  tenancyName: z.string(),
  name: z.string(),
  region: z.string(),
  shape: z.string(),
  state: instanceState,
  publicIp: z.string(),
  privateIp: z.string(),
  ocpus: z.number(),
  memoryGb: z.number(),
  ociId: z.string(),
  source: z.enum(["task", "manual"]),
  createdAt: z.string(),
});

const networkOut = z.object({
  id: z.number(),
  tenancyId: z.number().nullable(),
  tenancyName: z.string(),
  kind: networkKind,
  name: z.string(),
  cidr: z.string(),
  note: z.string(),
  createdAt: z.string(),
});

const logOut = z.object({
  id: z.number(),
  level: logLevel,
  message: z.string(),
  createdAt: z.string(),
});

const okResponse = z.object({ ok: z.literal(true) });

const sourcePackageResponse = z.object({
  filename: z.string(),
  contentBase64: z.string(),
  fileCount: z.number(),
  totalBytes: z.number(),
});

const DEFAULT_SETTINGS: Record<string, string> = {
  defaultRegion: "",
  defaultShape: "VM.Standard.A1.Flex",
  retryIntervalMin: "5",
  notifyEnabled: "1",
  runMode: "cloud",
  autoSyncEnabled: "1",
  rotateAds: "1",
};

export const Actions = {
  getDashboard: defineAction({
    description:
      "Returns dashboard counts (tenancies, running instances, running tasks, successful creations), the last-30-minute log trend in six 5-minute buckets, and the latest log entries — all computed from local records.",
    request: z.object({}),
    response: z.object({
      tenancyCount: z.number(),
      runningInstanceCount: z.number(),
      runningTaskCount: z.number(),
      successCount: z.number(),
      trend: z.array(z.object({ label: z.string(), count: z.number() })),
      recentLogs: z.array(logOut),
      updatedAt: z.string(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [tenancyRows, instanceRows, taskRows, recentLogRows] =
        await Promise.all([
          db.select().from(schema.tenancies),
          db.select().from(schema.instances),
          db.select().from(schema.tasks),
          db
            .select()
            .from(schema.logs)
            .orderBy(desc(schema.logs.id))
            .limit(200),
        ]);
      const now = Date.now();
      const buckets: { label: string; count: number }[] = [];
      for (let i = 5; i >= 0; i--) {
        const start = new Date(now - (i + 1) * 5 * 60_000);
        const hh = String(start.getHours()).padStart(2, "0");
        const mm = String(start.getMinutes()).padStart(2, "0");
        buckets.push({ label: `${hh}:${mm}`, count: 0 });
      }
      for (const row of recentLogRows) {
        const age = now - row.createdAt.getTime();
        if (age < 0 || age >= 30 * 60_000) continue;
        const idx = 5 - Math.floor(age / (5 * 60_000));
        const bucket = buckets[idx];
        if (bucket) bucket.count += 1;
      }
      return {
        tenancyCount: tenancyRows.length,
        runningInstanceCount: instanceRows.filter(
          (r) => r.state === "RUNNING",
        ).length,
        runningTaskCount: taskRows.filter((r) => r.status === "running")
          .length,
        successCount: taskRows.filter((r) => r.status === "success").length,
        trend: buckets,
        recentLogs: recentLogRows.slice(0, 5).map((r) => ({
          id: r.id,
          level: r.level,
          message: r.message,
          createdAt: r.createdAt.toISOString(),
        })),
        updatedAt: new Date(now).toISOString(),
      };
    },
  }),

  listTenancies: defineAction({
    description: "Lists all locally recorded Oracle tenancies (accounts).",
    request: z.object({}),
    response: z.object({ tenancies: z.array(tenancyOut) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tenancies)
        .orderBy(asc(schema.tenancies.id));
      return {
        tenancies: rows.map((r) => ({
          id: r.id,
          name: r.name,
          region: r.region,
          email: r.email,
          userOcid: r.userOcid,
          tenancyOcid: r.tenancyOcid,
          fingerprint: r.fingerprint,
          hasPrivateKey: Boolean(r.privateKeyPem),
          compartmentOcid: r.compartmentOcid,
          subnetOcid: r.subnetOcid,
          sshPublicKey: r.sshPublicKey,
          availabilityDomain: r.availabilityDomain,
          status: r.status,
          note: r.note,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  addTenancy: defineAction({
    description: "Adds a tenancy (Oracle account) record with its OCI API credentials for direct API access.",
    request: z.object({
      name: z.string().trim().min(1).max(60),
      region: z.string().max(60).default(""),
      email: z.string().max(120).default(""),
      userOcid: z.string().max(300).default(""),
      tenancyOcid: z.string().max(300).default(""),
      fingerprint: z.string().max(120).default(""),
      privateKeyPem: z.string().max(8000).default(""),
      compartmentOcid: z.string().max(300).default(""),
      subnetOcid: z.string().max(300).default(""),
      sshPublicKey: z.string().max(2000).default(""),
      availabilityDomain: z.string().max(200).default(""),
      note: z.string().max(300).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.tenancies)
        .values({
          name: args.name,
          region: args.region,
          email: args.email,
          userOcid: args.userOcid,
          tenancyOcid: args.tenancyOcid,
          fingerprint: args.fingerprint,
          privateKeyPem: args.privateKeyPem,
          compartmentOcid: args.compartmentOcid,
          subnetOcid: args.subnetOcid,
          sshPublicKey: args.sshPublicKey,
          availabilityDomain: args.availabilityDomain,
          note: args.note,
        })
        .returning({ id: schema.tenancies.id });
      const row = inserted[0];
      if (!row) throw new Error("addTenancy: insert returned no rows");
      await writeLog(db, "info", `新增租户「${args.name}」`);
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateTenancy: defineAction({
    description: "Edits a tenancy record and its OCI API credentials; an empty privateKeyPem keeps the stored key.",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1).max(60),
      region: z.string().max(60).default(""),
      email: z.string().max(120).default(""),
      userOcid: z.string().max(300).default(""),
      tenancyOcid: z.string().max(300).default(""),
      fingerprint: z.string().max(120).default(""),
      privateKeyPem: z.string().max(8000).default(""),
      compartmentOcid: z.string().max(300).default(""),
      subnetOcid: z.string().max(300).default(""),
      sshPublicKey: z.string().max(2000).default(""),
      availabilityDomain: z.string().max(200).default(""),
      status: tenancyStatus,
      note: z.string().max(300).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.tenancies)
        .where(eq(schema.tenancies.id, args.id));
      const prev = existing[0];
      await db
        .update(schema.tenancies)
        .set({
          name: args.name,
          region: args.region,
          email: args.email,
          userOcid: args.userOcid,
          tenancyOcid: args.tenancyOcid,
          fingerprint: args.fingerprint,
          privateKeyPem: args.privateKeyPem ? args.privateKeyPem : (prev?.privateKeyPem ?? ""),
          compartmentOcid: args.compartmentOcid,
          subnetOcid: args.subnetOcid,
          sshPublicKey: args.sshPublicKey,
          availabilityDomain: args.availabilityDomain,
          status: args.status,
          note: args.note,
        })
        .where(eq(schema.tenancies.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  checkTenancy: defineAction({
    description: "Validates a tenancy's OCI API credentials with a real signed Identity GetUser call and records the result in the log and tenancy status.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      requestId: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tenancies)
        .where(eq(schema.tenancies.id, args.id));
      const tenancy = rows[0];
      if (!tenancy) throw new Error("租户不存在");
      const missing = missingCredFields(tenancy);
      if (missing.length > 0) {
        const msg = `凭据不完整，缺少：${missing.join("、")}`;
        await db
          .update(schema.tenancies)
          .set({ status: "error" })
          .where(eq(schema.tenancies.id, args.id));
        await writeLog(db, "error", `租户「${tenancy.name}」连接检测失败：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg, requestId: "" };
      }
      try {
        const r = await ociFetch(
          tenancy,
          "GET",
          "identity",
          `/20160918/users/${encodeURIComponent(tenancy.userOcid)}`,
        );
        if (r.status === 200) {
          await db
            .update(schema.tenancies)
            .set({ status: "active" })
            .where(eq(schema.tenancies.id, args.id));
          await writeLog(
            db,
            "success",
            `租户「${tenancy.name}」OCI API 连接检测成功（request-id: ${r.requestId || "无"}）`,
          );
          ctx.invalidateQueries();
          return { ok: true, message: "连接成功，API 凭据有效", requestId: r.requestId };
        }
        const info = ociErrorInfo(r);
        const msg = `${info.code}：${info.message}（HTTP ${r.status}）`;
        await db
          .update(schema.tenancies)
          .set({ status: "error" })
          .where(eq(schema.tenancies.id, args.id));
        await writeLog(
          db,
          "error",
          `租户「${tenancy.name}」连接检测失败：${msg}（request-id: ${r.requestId || "无"}）`,
        );
        ctx.invalidateQueries();
        return { ok: false, message: msg, requestId: r.requestId };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await db
          .update(schema.tenancies)
          .set({ status: "error" })
          .where(eq(schema.tenancies.id, args.id));
        await writeLog(db, "error", `租户「${tenancy.name}」连接检测异常：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg, requestId: "" };
      }
    },
  }),

  syncInstances: defineAction({
    description: "Lists real instances from the OCI Compute API for a tenancy and upserts them into local instance records, logging the sync result.",
    request: z.object({ tenancyId: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      synced: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tenancies)
        .where(eq(schema.tenancies.id, args.tenancyId));
      const tenancy = rows[0];
      if (!tenancy) throw new Error("租户不存在");
      const missing = missingCredFields(tenancy);
      if (missing.length > 0) {
        const msg = `凭据不完整，缺少：${missing.join("、")}`;
        await writeLog(db, "error", `租户「${tenancy.name}」同步实例失败：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg, synced: 0 };
      }
      try {
        const res = await syncTenancyInstances(db, tenancy);
        if (!res.ok) {
          await writeLog(db, "error", `租户「${tenancy.name}」同步实例失败：${res.message}`);
          ctx.invalidateQueries();
          return { ok: false, message: res.message, synced: 0 };
        }
        await writeLog(db, "success", `租户「${tenancy.name}」从 OCI 同步实例完成：共 ${res.synced} 条（含公网/内网 IP）`);
        ctx.invalidateQueries();
        return { ok: true, message: res.message, synced: res.synced };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await writeLog(db, "error", `租户「${tenancy.name}」同步实例异常：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg, synced: 0 };
      }
    },
  }),

  syncAllRegions: defineAction({
    description: "Scans every region the tenancy is subscribed to (via the OCI region-subscriptions API) and syncs instances from all of them in one click, logging a per-region summary.",
    request: z.object({ tenancyId: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      regions: z.array(
        z.object({ region: z.string(), synced: z.number(), ok: z.boolean() }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tenancies)
        .where(eq(schema.tenancies.id, args.tenancyId));
      const tenancy = rows[0];
      if (!tenancy) throw new Error("租户不存在");
      const missing = missingCredFields(tenancy);
      if (missing.length > 0) {
        const msg = `凭据不完整，缺少：${missing.join("、")}`;
        await writeLog(db, "error", `租户「${tenancy.name}」全区域扫描失败：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg, regions: [] };
      }
      let rs: OciResult;
      try {
        rs = await ociFetch(
          tenancy,
          "GET",
          "identity",
          `/20160918/tenancies/${encodeURIComponent(tenancy.tenancyOcid)}/regionSubscriptions`,
        );
      } catch (e) {
        const msg = `获取区域订阅异常：${e instanceof Error ? e.message : String(e)}`;
        await writeLog(db, "error", `租户「${tenancy.name}」全区域扫描失败：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg, regions: [] };
      }
      if (rs.status !== 200 || !Array.isArray(rs.json)) {
        const info = ociErrorInfo(rs);
        const msg = `获取区域订阅失败：${info.code} ${info.message}（request-id: ${rs.requestId || "无"}）`;
        await writeLog(db, "error", `租户「${tenancy.name}」全区域扫描失败：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg, regions: [] };
      }
      const regionNames = (rs.json as { regionName?: string }[])
        .map((x) => x.regionName ?? "")
        .filter(Boolean);
      const results: { region: string; synced: number; ok: boolean }[] = [];
      let total = 0;
      for (const region of regionNames) {
        try {
          const res = await syncTenancyInstances(db, tenancy, region);
          results.push({ region, synced: res.synced, ok: res.ok });
          total += res.synced;
        } catch {
          results.push({ region, synced: 0, ok: false });
        }
      }
      const summary = results
        .map((r) => `${r.region}：${r.ok ? `${r.synced} 条` : "失败"}`)
        .join("；");
      await writeLog(
        db,
        "success",
        `租户「${tenancy.name}」全区域扫描完成：共 ${regionNames.length} 个区域、${total} 条实例 — ${summary}`,
      );
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `已扫描 ${regionNames.length} 个区域，共同步 ${total} 条实例`,
        regions: results,
      };
    },
  }),

  listImages: defineAction({
    description: "Lists the real OS images OCI offers for a shape in a tenancy's region (newest first), so a boot task can pick an exact image version instead of typing a name or OCID.",
    request: z.object({
      tenancyId: z.number().int().positive(),
      shape: z.string().max(80).default("VM.Standard.A1.Flex"),
      region: z.string().max(60).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      images: z.array(
        z.object({
          id: z.string(),
          displayName: z.string(),
          operatingSystem: z.string(),
          osVersion: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tenancies)
        .where(eq(schema.tenancies.id, args.tenancyId));
      const tenancy = rows[0];
      if (!tenancy) throw new Error("租户不存在");
      const missing = missingCredFields(tenancy);
      if (missing.length > 0) {
        return {
          ok: false,
          message: `凭据不完整，缺少：${missing.join("、")}`,
          images: [],
        };
      }
      const effTenancy: TenancyRow = args.region
        ? { ...tenancy, region: args.region }
        : tenancy;
      const compartmentId = tenancy.compartmentOcid || tenancy.tenancyOcid;
      const qs = new URLSearchParams({
        compartmentId,
        shape: args.shape,
        sortBy: "TIMECREATED",
        sortOrder: "DESC",
        limit: "100",
      });
      try {
        const r = await ociFetch(effTenancy, "GET", "iaas", `/20160918/images?${qs.toString()}`);
        if (r.status !== 200 || !Array.isArray(r.json)) {
          const info = ociErrorInfo(r);
          return {
            ok: false,
            message: `${info.code}：${info.message}（HTTP ${r.status}）`,
            images: [],
          };
        }
        const images = (
          r.json as {
            id: string;
            displayName?: string;
            operatingSystem?: string;
            operatingSystemVersion?: string;
          }[]
        ).map((im) => ({
          id: im.id,
          displayName: im.displayName ?? "",
          operatingSystem: im.operatingSystem ?? "",
          osVersion: im.operatingSystemVersion ?? "",
        }));
        return {
          ok: true,
          message: `已从 OCI 获取 ${images.length} 个镜像`,
          images,
        };
      } catch (e) {
        return {
          ok: false,
          message: e instanceof Error ? e.message : String(e),
          images: [],
        };
      }
    },
  }),

  importTenancyConfig: defineAction({
    description: "Imports a tenancy from pasted OCI CLI config text (user/fingerprint/tenancy/region) plus the API private key PEM, creating the tenancy record in one step.",
    request: z.object({
      name: z.string().trim().min(1).max(60),
      configText: z.string().max(8000),
      privateKeyPem: z.string().max(8000),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const grab = (key: string): string => {
        const m = args.configText.match(new RegExp(`^\\s*${key}\\s*=\\s*(.+)$`, "m"));
        return (m?.[1] ?? "").trim();
      };
      const userOcid = grab("user");
      const tenancyOcid = grab("tenancy");
      const fingerprint = grab("fingerprint");
      const region = grab("region");
      if (!userOcid || !tenancyOcid || !fingerprint || !args.privateKeyPem.trim()) {
        throw new Error("配置不完整：需要 user、tenancy、fingerprint 和 API 私钥 PEM");
      }
      const inserted = await db
        .insert(schema.tenancies)
        .values({
          name: args.name,
          region,
          userOcid,
          tenancyOcid,
          fingerprint,
          privateKeyPem: args.privateKeyPem.trim(),
        })
        .returning({ id: schema.tenancies.id });
      const row = inserted[0];
      if (!row) throw new Error("importTenancyConfig: insert returned no rows");
      await writeLog(db, "info", `通过 OCI 配置导入租户「${args.name}」（${region || "未指定区域"}）`);
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  ensureNetwork: defineAction({
    description: "Automatically ensures a tenancy has a working network on OCI: reuses or creates the panel VCN, a public subnet, and an NSG with SSH/HTTP/HTTPS ingress rules; records everything locally, saves the subnet OCID back to the tenancy, and logs each step.",
    request: z.object({ tenancyId: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      steps: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tenancies)
        .where(eq(schema.tenancies.id, args.tenancyId));
      const tenancy = rows[0];
      if (!tenancy) throw new Error("租户不存在");
      const missing = missingCredFields(tenancy);
      if (missing.length > 0) {
        const msg = `凭据不完整，缺少：${missing.join("、")}`;
        await writeLog(db, "error", `租户「${tenancy.name}」自动建网失败：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg, steps: [] };
      }
      const compartmentId = tenancy.compartmentOcid || tenancy.tenancyOcid;
      const steps: string[] = [];
      const recordNet = async (
        kind: "vcn" | "subnet" | "security" | "nsg",
        name: string,
        cidr: string,
        note: string,
      ) => {
        const existing = await db
          .select()
          .from(schema.networks)
          .where(eq(schema.networks.name, name));
        if (!existing[0]) {
          await db.insert(schema.networks).values({
            tenancyId: tenancy.id,
            kind,
            name,
            cidr,
            note,
          });
        }
      };
      try {
        // 1) VCN: reuse by display name, else create.
        let vcnId = "";
        let vcnName = "oracle-panel-vcn";
        const lv = await ociFetch(tenancy, "GET", "iaas", `/20160918/vcns?compartmentId=${encodeURIComponent(compartmentId)}`);
        if (lv.status === 200 && Array.isArray(lv.json)) {
          const found = (lv.json as { id: string; displayName?: string }[]).find((v) => v.displayName === vcnName) ?? (lv.json as { id: string; displayName?: string }[])[0];
          if (found) {
            vcnId = found.id;
            vcnName = found.displayName ?? vcnName;
            steps.push(`已复用 VCN「${vcnName}」`);
          }
        }
        if (!vcnId) {
          const cv = await ociFetch(tenancy, "POST", "iaas", "/20160918/vcns", {
            compartmentId,
            cidrBlock: "10.0.0.0/16",
            displayName: vcnName,
            dnsLabel: "panelvcn",
          });
          if (cv.status < 200 || cv.status >= 300 || !cv.json) {
            const info = ociErrorInfo(cv);
            throw new Error(`创建 VCN 失败：${info.code} ${info.message}（request-id: ${cv.requestId}）`);
          }
          vcnId = String((cv.json as { id: string }).id);
          steps.push("已创建 VCN「oracle-panel-vcn」（10.0.0.0/16）");
        }
        await recordNet("vcn", vcnName, "10.0.0.0/16", `OCI ID：${vcnId}`);
        // Default security list of the VCN (auto-created by OCI).
        const vcnDetail = await ociFetch(tenancy, "GET", "iaas", `/20160918/vcns/${encodeURIComponent(vcnId)}`);
        const defaultSl = (vcnDetail.json as { defaultSecurityListId?: string } | null)?.defaultSecurityListId;
        if (defaultSl) {
          await recordNet("security", `${vcnName} 默认安全列表`, "", `OCI ID：${defaultSl}（放行规则在 OCI 控制台/NSG 中管理）`);
          steps.push("已记录 VCN 默认安全列表");
        }
        // 2) Subnet: reuse, else create in the first AD.
        let subnetId = "";
        const ls = await ociFetch(tenancy, "GET", "iaas", `/20160918/subnets?compartmentId=${encodeURIComponent(compartmentId)}&vcnId=${encodeURIComponent(vcnId)}`);
        if (ls.status === 200 && Array.isArray(ls.json) && ls.json.length > 0) {
          subnetId = String((ls.json[0] as { id: string }).id);
          steps.push("已复用现有子网");
        }
        if (!subnetId) {
          const lad = await ociFetch(tenancy, "GET", "identity", `/20160918/availabilityDomains?compartmentId=${encodeURIComponent(tenancy.tenancyOcid)}`);
          const ad = Array.isArray(lad.json) ? String((lad.json[0] as { name?: string }).name ?? "") : "";
          const cs = await ociFetch(tenancy, "POST", "iaas", "/20160918/subnets", {
            compartmentId,
            vcnId,
            cidrBlock: "10.0.0.0/24",
            displayName: "oracle-panel-subnet",
            availabilityDomain: ad || undefined,
            prohibitPublicIpOnVnic: false,
          });
          if (cs.status < 200 || cs.status >= 300 || !cs.json) {
            const info = ociErrorInfo(cs);
            throw new Error(`创建子网失败：${info.code} ${info.message}（request-id: ${cs.requestId}）`);
          }
          subnetId = String((cs.json as { id: string }).id);
          steps.push("已创建子网「oracle-panel-subnet」（10.0.0.0/24，公网）");
        }
        await recordNet("subnet", "oracle-panel-subnet", "10.0.0.0/24", `OCI ID：${subnetId}`);
        if (!tenancy.subnetOcid) {
          await db
            .update(schema.tenancies)
            .set({ subnetOcid: subnetId })
            .where(eq(schema.tenancies.id, tenancy.id));
          steps.push("已把子网 OCID 自动回填到租户，抢机任务可直接使用");
        }
        // 3) NSG: reuse or create, then ensure SSH/HTTP/HTTPS ingress rules.
        let nsgId = "";
        const ln = await ociFetch(tenancy, "GET", "iaas", `/20160918/networkSecurityGroups?compartmentId=${encodeURIComponent(compartmentId)}&vcnId=${encodeURIComponent(vcnId)}`);
        if (ln.status === 200 && Array.isArray(ln.json)) {
          const found = (ln.json as { id: string; displayName?: string }[]).find((n) => n.displayName === "oracle-panel-nsg");
          if (found) {
            nsgId = found.id;
            steps.push("已复用 NSG「oracle-panel-nsg」");
          }
        }
        if (!nsgId) {
          const cn = await ociFetch(tenancy, "POST", "iaas", "/20160918/networkSecurityGroups", {
            compartmentId,
            vcnId,
            displayName: "oracle-panel-nsg",
          });
          if (cn.status < 200 || cn.status >= 300 || !cn.json) {
            const info = ociErrorInfo(cn);
            throw new Error(`创建 NSG 失败：${info.code} ${info.message}（request-id: ${cn.requestId}）`);
          }
          nsgId = String((cn.json as { id: string }).id);
          steps.push("已创建 NSG「oracle-panel-nsg」");
          const rule = (port: number) => ({
            direction: "INGRESS",
            protocol: "6",
            source: "0.0.0.0/0",
            sourceType: "CIDR_BLOCK",
            tcpOptions: {
              destinationPortRange: { min: port, max: port },
            },
            isStateless: false,
          });
          const cr = await ociFetch(
            tenancy,
            "POST",
            "iaas",
            `/20160918/networkSecurityGroups/${encodeURIComponent(nsgId)}/actions/addNetworkSecurityGroupSecurityRules`,
            { securityRules: [rule(22), rule(80), rule(443)] },
          );
          if (cr.status >= 200 && cr.status < 300) {
            steps.push("已为 NSG 添加入站规则：22 / 80 / 443");
          } else {
            steps.push("NSG 规则添加未成功，可在日志中查看原因后重试");
            const info = ociErrorInfo(cr);
            await writeLog(db, "warn", `租户「${tenancy.name}」NSG 规则添加失败：${info.code} ${info.message}（request-id: ${cr.requestId}）`);
          }
        }
        await recordNet("nsg", "oracle-panel-nsg", "0.0.0.0/0 → 22/80/443", `OCI ID：${nsgId}`);
        const summary = steps.join("；");
        await writeLog(db, "success", `租户「${tenancy.name}」自动建网完成：${summary}`);
        ctx.invalidateQueries();
        return { ok: true, message: summary, steps };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await writeLog(db, "error", `租户「${tenancy.name}」自动建网失败：${msg}（已完成步骤：${steps.join("；") || "无"}）`);
        ctx.invalidateQueries();
        return { ok: false, message: msg, steps };
      }
    },
  }),

  instanceAction: defineAction({
    description: "Runs a real lifecycle action on an OCI instance (START, STOP, RESET reboot, TERMINATE) via the Compute API, or CHANGE_IP to swap its ephemeral public IP for a fresh one without restarting; every result is logged.",
    request: z.object({
      id: z.number().int().positive(),
      action: z.enum(["START", "STOP", "RESET", "TERMINATE", "CHANGE_IP"]),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.instances)
        .where(eq(schema.instances.id, args.id));
      const inst = rows[0];
      if (!inst) throw new Error("实例不存在");
      const labels: Record<string, string> = {
        START: "启动",
        STOP: "停止",
        RESET: "重启",
        TERMINATE: "终止",
        CHANGE_IP: "换 IP",
      };
      const label = labels[args.action] ?? args.action;
      if (!inst.ociId || !inst.tenancyId) {
        const msg = "该记录没有 OCI ID 或所属租户，只能改本地状态；请先同步实例";
        await writeLog(db, "warn", `实例「${inst.name}」${label}未执行：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg };
      }
      const tRows = await db
        .select()
        .from(schema.tenancies)
        .where(eq(schema.tenancies.id, inst.tenancyId));
      const tenancy = tRows[0];
      if (!tenancy || missingCredFields(tenancy).length > 0) {
        const msg = "所属租户不存在或 API 凭据不完整";
        await writeLog(db, "error", `实例「${inst.name}」${label}失败：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg };
      }
      if (args.action === "CHANGE_IP") {
        try {
          const res = await changeInstancePublicIp(tenancy, inst);
          if (res.ok) {
            if (res.newIp) {
              await db
                .update(schema.instances)
                .set({ publicIp: res.newIp })
                .where(eq(schema.instances.id, inst.id));
            }
            await writeLog(db, "success", `实例「${inst.name}」一键换 IP 成功：${res.message}（旧 IP：${inst.publicIp || "无"}）`);
          } else {
            await writeLog(db, "error", `实例「${inst.name}」一键换 IP 失败：${res.message}`);
          }
          ctx.invalidateQueries();
          return { ok: res.ok, message: res.message };
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          await writeLog(db, "error", `实例「${inst.name}」一键换 IP 异常：${msg}`);
          ctx.invalidateQueries();
          return { ok: false, message: msg };
        }
      }
      try {
        const r = await ociFetch(
          tenancy,
          "POST",
          "iaas",
          `/20160918/instances/${encodeURIComponent(inst.ociId)}?action=${args.action}`,
        );
        if (r.status >= 200 && r.status < 300) {
          const newState =
            args.action === "START" || args.action === "RESET"
              ? "RUNNING"
              : args.action === "STOP"
                ? "STOPPED"
                : "TERMINATED";
          await db
            .update(schema.instances)
            .set({ state: newState as "RUNNING" | "STOPPED" | "TERMINATED" })
            .where(eq(schema.instances.id, inst.id));
          await writeLog(db, "success", `实例「${inst.name}」已向 OCI 发送${label}指令（request-id: ${r.requestId || "无"}），状态将自动同步`);
          ctx.invalidateQueries();
          return { ok: true, message: `已发送${label}指令` };
        }
        const info = ociErrorInfo(r);
        const msg = `${info.code}：${info.message}（HTTP ${r.status}，request-id: ${r.requestId || "无"}）`;
        await writeLog(db, "error", `实例「${inst.name}」${label}失败：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await writeLog(db, "error", `实例「${inst.name}」${label}异常：${msg}`);
        ctx.invalidateQueries();
        return { ok: false, message: msg };
      }
    },
  }),

  deleteTenancy: defineAction({
    description: "Deletes a local tenancy record.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tenancies)
        .where(eq(schema.tenancies.id, args.id));
      const name = rows[0]?.name ?? `#${args.id}`;
      await db
        .delete(schema.tenancies)
        .where(eq(schema.tenancies.id, args.id));
      await writeLog(db, "warn", `删除租户「${name}」`);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listTasks: defineAction({
    description: "Lists all local boot (instance-creation retry) tasks.",
    request: z.object({}),
    response: z.object({ tasks: z.array(taskOut) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [rows, tenancies] = await Promise.all([
        db.select().from(schema.tasks).orderBy(desc(schema.tasks.id)),
        db.select().from(schema.tenancies),
      ]);
      const nameOf = (id: number | null) =>
        tenancies.find((t) => t.id === id)?.name ?? "";
      return {
        tasks: rows.map((r) => ({
          id: r.id,
          tenancyId: r.tenancyId,
          tenancyName: nameOf(r.tenancyId),
          name: r.name,
          region: r.region,
          shape: r.shape,
          ocpus: r.ocpus,
          memoryGb: r.memoryGb,
          bootVolumeGb: r.bootVolumeGb,
          osImage: r.osImage,
          availabilityDomain: r.availabilityDomain,
          imageOcid: r.imageOcid,
          subnetOcid: r.subnetOcid,
          compartmentOcid: r.compartmentOcid,
          loginType: r.loginType,
          hasSshPassword: Boolean(r.sshPassword),
          retryIntervalMin: r.retryIntervalMin,
          maxRetries: r.maxRetries,
          status: r.status,
          attempts: r.attempts,
          lastMessage: r.lastMessage,
          nextAttemptAt: r.nextAttemptAt ? r.nextAttemptAt.toISOString() : null,
          lastAttemptAt: r.lastAttemptAt ? r.lastAttemptAt.toISOString() : null,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        })),
      };
    },
  }),

  addTask: defineAction({
    description:
      "Creates a boot task that the executor runs against the real OCI Compute API until the instance is created or retries are exhausted.",
    request: z.object({
      tenancyId: z.number().int().positive().nullable().default(null),
      name: z.string().trim().min(1).max(60),
      region: z.string().max(60).default(""),
      shape: z.string().max(80).default("VM.Standard.A1.Flex"),
      ocpus: z.number().min(0.25).max(64).default(1),
      memoryGb: z.number().min(0.5).max(512).default(1),
      bootVolumeGb: z.number().int().min(10).max(2000).default(50),
      osImage: z.string().max(300).default(""),
      availabilityDomain: z.string().max(200).default(""),
      imageOcid: z.string().max(300).default(""),
      subnetOcid: z.string().max(300).default(""),
      compartmentOcid: z.string().max(300).default(""),
      loginType: z.enum(["key", "password"]).default("key"),
      sshPassword: z.string().max(200).default(""),
      retryIntervalMin: z.number().int().min(1).max(1440).default(5),
      maxRetries: z.number().int().min(0).max(100000).default(0),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.tasks)
        .values({
          tenancyId: args.tenancyId,
          name: args.name,
          region: args.region,
          shape: args.shape,
          ocpus: args.ocpus,
          memoryGb: args.memoryGb,
          bootVolumeGb: args.bootVolumeGb,
          osImage: args.osImage,
          availabilityDomain: args.availabilityDomain,
          imageOcid: args.imageOcid,
          subnetOcid: args.subnetOcid,
          compartmentOcid: args.compartmentOcid,
          loginType: args.loginType,
          sshPassword: args.loginType === "password" ? args.sshPassword : "",
          retryIntervalMin: args.retryIntervalMin,
          maxRetries: args.maxRetries,
          status: "running",
          lastMessage: "任务已创建，等待执行器自动抢机",
          nextAttemptAt: new Date(),
        })
        .returning({ id: schema.tasks.id });
      const row = inserted[0];
      if (!row) throw new Error("addTask: insert returned no rows");
      await writeLog(
        db,
        "info",
        `新建开机任务「${args.name}」（${args.shape} · ${args.region || "未指定区域"} · ${args.loginType === "password" ? "密码登录" : "密钥登录"}），执行器将按每 ${args.retryIntervalMin} 分钟自动尝试`,
      );
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  runTaskOnce: defineAction({
    description: "Runs one real OCI LaunchInstance attempt for a boot task now, logging the outcome (success creates an instance record; capacity errors keep the task running).",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(),
      outcome: z.string(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tasks)
        .where(eq(schema.tasks.id, args.id));
      const task = rows[0];
      if (!task) throw new Error("任务不存在");
      const result = await performTaskAttempt(db, task);
      ctx.invalidateQueries();
      return {
        ok: result.outcome === "success",
        outcome: result.outcome,
        message: result.message,
      };
    },
  }),

  tickExecutor: defineAction({
    description: "Executor tick invoked every minute by the scheduled job: runs one real OCI attempt for each due running boot task (with AD rotation on capacity), and auto-syncs instance states from OCI when the autoSync setting is on, logging every outcome and any state change.",
    request: z.object({}),
    response: z.object({
      processed: z.number(),
      results: z.array(
        z.object({
          taskId: z.number(),
          outcome: z.string(),
          message: z.string(),
        }),
      ),
      syncedTenancies: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const rows = await db
        .select()
        .from(schema.tasks)
        .where(eq(schema.tasks.status, "running"));
      const due = rows.filter(
        (t) => !t.nextAttemptAt || t.nextAttemptAt.getTime() <= now.getTime(),
      );
      const results: { taskId: number; outcome: string; message: string }[] = [];
      for (const task of due) {
        const r = await performTaskAttempt(db, task);
        results.push({ taskId: task.id, outcome: r.outcome, message: r.message });
      }
      // Automatic instance sync: keep local states/IPs aligned with OCI.
      let syncedTenancies = 0;
      if ((await getSettingValue(db, "autoSyncEnabled")) !== "0") {
        const tenancies = await db.select().from(schema.tenancies);
        for (const tenancy of tenancies) {
          if (missingCredFields(tenancy).length > 0) continue;
          try {
            const res = await syncTenancyInstances(db, tenancy);
            if (res.ok) {
              syncedTenancies++;
              if (res.changed > 0) {
                await writeLog(
                  db,
                  "info",
                  `自动同步：租户「${tenancy.name}」有 ${res.changed} 条实例状态变化，已更新（共 ${res.synced} 条）`,
                );
              }
            }
          } catch {
            // Auto-sync failures stay silent here; manual sync reports them.
          }
        }
      }
      if (results.length > 0 || syncedTenancies > 0) ctx.invalidateQueries();
      return { processed: results.length, results, syncedTenancies };
    },
  }),

  updateTaskStatus: defineAction({
    description:
      "Changes a boot task's status (pause, resume, stop, mark failed). Marking success also writes a success log entry.",
    request: z.object({
      id: z.number().int().positive(),
      status: taskStatus,
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tasks)
        .where(eq(schema.tasks.id, args.id));
      const task = rows[0];
      if (!task) throw new Error("任务不存在");
      const message =
        args.status === "paused"
          ? "任务已暂停"
          : args.status === "running"
            ? "任务继续运行"
            : args.status === "stopped"
              ? "任务已停止"
              : args.status === "failed"
                ? "任务标记为失败"
                : task.lastMessage;
      await db
        .update(schema.tasks)
        .set({
          status: args.status,
          lastMessage: message,
          nextAttemptAt: args.status === "running" ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(eq(schema.tasks.id, args.id));
      await writeLog(
        db,
        args.status === "failed" ? "error" : "info",
        `开机任务「${task.name}」${message}`,
      );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  recordAttempt: defineAction({
    description:
      "Records one creation attempt on a boot task: increments the attempt counter and stores the result message; a success result completes the task and creates a running instance record.",
    request: z.object({
      id: z.number().int().positive(),
      result: z.enum(["retry", "success"]),
      message: z.string().max(300).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tasks)
        .where(eq(schema.tasks.id, args.id));
      const task = rows[0];
      if (!task) throw new Error("任务不存在");
      const attempts = task.attempts + 1;
      if (args.result === "success") {
        const msg = args.message || "创建成功";
        await db
          .update(schema.tasks)
          .set({
            status: "success",
            attempts,
            lastMessage: msg,
            updatedAt: new Date(),
          })
          .where(eq(schema.tasks.id, args.id));
        await db.insert(schema.instances).values({
          tenancyId: task.tenancyId,
          name: task.name,
          region: task.region,
          shape: task.shape,
          state: "RUNNING",
          ocpus: task.ocpus,
          memoryGb: task.memoryGb,
          source: "task",
        });
        await writeLog(
          db,
          "success",
          `开机任务「${task.name}」第 ${attempts} 次尝试创建成功`,
        );
      } else {
        const hitLimit =
          task.maxRetries > 0 && attempts >= task.maxRetries;
        const msg =
          args.message ||
          (hitLimit ? "已达到最大重试次数" : "容量不足，等待下一次重试");
        await db
          .update(schema.tasks)
          .set({
            status: hitLimit ? "failed" : task.status,
            attempts,
            lastMessage: msg,
            updatedAt: new Date(),
          })
          .where(eq(schema.tasks.id, args.id));
        await writeLog(
          db,
          hitLimit ? "error" : "warn",
          `开机任务「${task.name}」第 ${attempts} 次尝试：${msg}`,
        );
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteTask: defineAction({
    description: "Deletes a local boot task record.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tasks)
        .where(eq(schema.tasks.id, args.id));
      const name = rows[0]?.name ?? `#${args.id}`;
      await db.delete(schema.tasks).where(eq(schema.tasks.id, args.id));
      await writeLog(db, "warn", `删除开机任务「${name}」`);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listInstances: defineAction({
    description: "Lists all locally recorded instances.",
    request: z.object({}),
    response: z.object({ instances: z.array(instanceOut) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [rows, tenancies] = await Promise.all([
        db.select().from(schema.instances).orderBy(desc(schema.instances.id)),
        db.select().from(schema.tenancies),
      ]);
      const nameOf = (id: number | null) =>
        tenancies.find((t) => t.id === id)?.name ?? "";
      return {
        instances: rows.map((r) => ({
          id: r.id,
          tenancyId: r.tenancyId,
          tenancyName: nameOf(r.tenancyId),
          name: r.name,
          region: r.region,
          shape: r.shape,
          state: r.state,
          publicIp: r.publicIp,
          privateIp: r.privateIp,
          ocpus: r.ocpus,
          memoryGb: r.memoryGb,
          ociId: r.ociId,
          source: r.source,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  addInstance: defineAction({
    description: "Adds a local instance record by hand.",
    request: z.object({
      tenancyId: z.number().int().positive().nullable().default(null),
      name: z.string().trim().min(1).max(60),
      region: z.string().max(60).default(""),
      shape: z.string().max(80).default(""),
      state: instanceState.default("RUNNING"),
      publicIp: z.string().max(60).default(""),
      privateIp: z.string().max(60).default(""),
      ocpus: z.number().min(0).max(512).default(1),
      memoryGb: z.number().min(0).max(4096).default(1),
      ociId: z.string().max(300).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.instances)
        .values({
          tenancyId: args.tenancyId,
          name: args.name,
          region: args.region,
          shape: args.shape,
          state: args.state,
          publicIp: args.publicIp,
          privateIp: args.privateIp,
          ocpus: args.ocpus,
          memoryGb: args.memoryGb,
          ociId: args.ociId,
          source: "manual",
        })
        .returning({ id: schema.instances.id });
      const row = inserted[0];
      if (!row) throw new Error("addInstance: insert returned no rows");
      await writeLog(db, "info", `新增实例记录「${args.name}」`);
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateInstanceState: defineAction({
    description:
      "Changes a local instance record's state (start, stop, terminate, provisioning).",
    request: z.object({
      id: z.number().int().positive(),
      state: instanceState,
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.instances)
        .where(eq(schema.instances.id, args.id));
      const inst = rows[0];
      if (!inst) throw new Error("实例不存在");
      await db
        .update(schema.instances)
        .set({ state: args.state })
        .where(eq(schema.instances.id, args.id));
      const label =
        args.state === "RUNNING"
          ? "运行中"
          : args.state === "STOPPED"
            ? "已停止"
            : args.state === "TERMINATED"
              ? "已终止"
              : "创建中";
      await writeLog(db, "info", `实例「${inst.name}」状态改为${label}`);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteInstance: defineAction({
    description: "Deletes a local instance record.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.instances)
        .where(eq(schema.instances.id, args.id));
      const name = rows[0]?.name ?? `#${args.id}`;
      await db
        .delete(schema.instances)
        .where(eq(schema.instances.id, args.id));
      await writeLog(db, "warn", `删除实例记录「${name}」`);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listNetworks: defineAction({
    description:
      "Lists all locally recorded network resources (VCN, subnet, security list, NSG).",
    request: z.object({}),
    response: z.object({ networks: z.array(networkOut) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [rows, tenancies] = await Promise.all([
        db.select().from(schema.networks).orderBy(desc(schema.networks.id)),
        db.select().from(schema.tenancies),
      ]);
      const nameOf = (id: number | null) =>
        tenancies.find((t) => t.id === id)?.name ?? "";
      return {
        networks: rows.map((r) => ({
          id: r.id,
          tenancyId: r.tenancyId,
          tenancyName: nameOf(r.tenancyId),
          kind: r.kind,
          name: r.name,
          cidr: r.cidr,
          note: r.note,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  addNetwork: defineAction({
    description: "Adds a local network resource record.",
    request: z.object({
      tenancyId: z.number().int().positive().nullable().default(null),
      kind: networkKind.default("vcn"),
      name: z.string().trim().min(1).max(60),
      cidr: z.string().max(60).default(""),
      note: z.string().max(300).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.networks)
        .values({
          tenancyId: args.tenancyId,
          kind: args.kind,
          name: args.name,
          cidr: args.cidr,
          note: args.note,
        })
        .returning({ id: schema.networks.id });
      const row = inserted[0];
      if (!row) throw new Error("addNetwork: insert returned no rows");
      await writeLog(db, "info", `新增网络记录「${args.name}」`);
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  deleteNetwork: defineAction({
    description: "Deletes a local network resource record.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.networks)
        .where(eq(schema.networks.id, args.id));
      const name = rows[0]?.name ?? `#${args.id}`;
      await db
        .delete(schema.networks)
        .where(eq(schema.networks.id, args.id));
      await writeLog(db, "warn", `删除网络记录「${name}」`);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listLogs: defineAction({
    description: "Lists operation log entries, newest first.",
    request: z.object({
      limit: z.number().int().positive().max(200).default(100),
    }),
    response: z.object({ logs: z.array(logOut) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.logs)
        .orderBy(desc(schema.logs.id))
        .limit(args.limit);
      return {
        logs: rows.map((r) => ({
          id: r.id,
          level: r.level,
          message: r.message,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  clearLogs: defineAction({
    description: "Clears all operation log entries.",
    request: z.object({}),
    response: okResponse,
    async handler(ctx): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.logs);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getSettings: defineAction({
    description:
      "Returns the saved settings (default region, default shape, retry interval, notification switch, executor run mode), with defaults filled in.",
    request: z.object({}),
    response: z.object({
      settings: z.object({
        defaultRegion: z.string(),
        defaultShape: z.string(),
        retryIntervalMin: z.string(),
        notifyEnabled: z.string(),
        runMode: z.string(),
        autoSyncEnabled: z.string(),
        rotateAds: z.string(),
      }),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.settings);
      const map: Record<string, string> = { ...DEFAULT_SETTINGS };
      for (const r of rows) map[r.key] = r.value;
      return {
        settings: {
          defaultRegion: map.defaultRegion ?? "",
          defaultShape: map.defaultShape ?? "VM.Standard.A1.Flex",
          retryIntervalMin: map.retryIntervalMin ?? "5",
          notifyEnabled: map.notifyEnabled ?? "1",
          runMode: map.runMode ?? "cloud",
          autoSyncEnabled: map.autoSyncEnabled ?? "1",
          rotateAds: map.rotateAds ?? "1",
        },
      };
    },
  }),

  updateSettings: defineAction({
    description:
      "Saves centralized settings: default region/shape, retry interval, notification switch, automatic instance sync, and capacity AD rotation.",
    request: z.object({
      defaultRegion: z.string().max(60).default(""),
      defaultShape: z.string().max(80).default("VM.Standard.A1.Flex"),
      retryIntervalMin: z.number().int().min(1).max(1440).default(5),
      notifyEnabled: z.boolean().default(true),
      runMode: z.enum(["cloud", "vps", "cloudflare"]).default("cloud"),
      autoSyncEnabled: z.boolean().default(true),
      rotateAds: z.boolean().default(true),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const entries: [string, string][] = [
        ["defaultRegion", args.defaultRegion],
        ["defaultShape", args.defaultShape],
        ["retryIntervalMin", String(args.retryIntervalMin)],
        ["notifyEnabled", args.notifyEnabled ? "1" : "0"],
        ["runMode", args.runMode],
        ["autoSyncEnabled", args.autoSyncEnabled ? "1" : "0"],
        ["rotateAds", args.rotateAds ? "1" : "0"],
      ];
      for (const [key, value] of entries) {
        await db
          .insert(schema.settings)
          .values({ key, value })
          .onConflictDoUpdate({
            target: schema.settings.key,
            set: { value },
          });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  downloadSourcePackage: defineAction({
    description:
      "Packs this panel's own repo-ready source tree (README, Docker, one-click deploy script, standalone executor; no database, no credentials, no real config) into a zip for the user's Oracle-mianban GitHub repo and returns it as base64 for download.",
    request: z.object({}),
    response: sourcePackageResponse,
    privileged: [privileged.buildSourcePackage],
    async handler(ctx): Promise<z.infer<typeof sourcePackageResponse>> {
      return await ctx.executePrivileged(privileged.buildSourcePackage, {});
    },
  }),
} satisfies ActionsModule;
