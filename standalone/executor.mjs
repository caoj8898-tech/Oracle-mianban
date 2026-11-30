// Standalone OCI boot-task executor — zero dependencies, Node.js 20+.
//
// Runs without the panel: reads config.json (see config.example.json),
// and every minute attempts LaunchInstance for each due running task,
// retrying on "Out of host capacity" / rate limits, exactly like the
// panel's built-in executor. Every attempt is appended to logs.jsonl
// and progress is kept in state.json next to this file.
//
// 抢机行为仿 java_oci_manage 的公开文档：重试间隔在任务的延迟区间
// （秒）内随机取；容量不足自动换可用区；配额不足直接停（重试也没用）；
// 支持用现有启动盘开机、公网 IP 开关、IPv6、传输加密。试用期强开 ARM 等高危功能没有移植。
//
// Usage:
//   cp config.example.json config.json   # fill in YOUR values locally
//   node executor.mjs                    # or: docker compose up -d
//
// NEVER commit config.json — it contains your API private key.

import { createHash, createSign } from "node:crypto";
import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.EXECUTOR_DATA_DIR || DIR;
const CONFIG_PATH = process.env.EXECUTOR_CONFIG || join(DIR, "config.json");
const STATE_PATH = join(DATA_DIR, "state.json");
const LOG_PATH = join(DATA_DIR, "logs.jsonl");
const TICK_MS = 60_000;

function log(level, message) {
  const line = { time: new Date().toISOString(), level, message };
  console.log(`[${line.time}] ${level.toUpperCase()} ${message}`);
  appendFileSync(LOG_PATH, JSON.stringify(line) + "\n");
}

function loadJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

async function ociFetch(tenancy, method, service, path, bodyObj) {
  const host = `${service}.${tenancy.region}.oraclecloud.com`;
  const date = new Date().toUTCString();
  const bodyStr = bodyObj !== undefined ? JSON.stringify(bodyObj) : "";
  const headers = { date, host };
  let signingHeaders;
  if (method === "POST") {
    headers["x-content-sha256"] = createHash("sha256").update(bodyStr).digest("base64");
    headers["content-type"] = "application/json";
    headers["content-length"] = String(Buffer.byteLength(bodyStr));
    signingHeaders = ["(request-target)", "date", "host", "content-length", "content-type", "x-content-sha256"];
  } else {
    signingHeaders = ["(request-target)", "date", "host"];
  }
  const signingString = signingHeaders
    .map((h) => (h === "(request-target)" ? `(request-target): ${method.toLowerCase()} ${path}` : `${h}: ${headers[h] ?? ""}`))
    .join("\n");
  const signer = createSign("RSA-SHA256");
  signer.update(signingString);
  signer.end();
  const signature = signer.sign(tenancy.privateKeyPem, "base64");
  headers.authorization = `Signature version="1",keyId="${tenancy.tenancyOcid}/${tenancy.userOcid}/${tenancy.fingerprint}",algorithm="rsa-sha256",headers="${signingHeaders.join(" ")}",signature="${signature}"`;
  const res = await fetch(`https://${host}${path}`, {
    method,
    headers,
    body: method === "POST" ? bodyStr : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* keep null */ }
  return { status: res.status, json, text, requestId: res.headers.get("opc-request-id") ?? "" };
}

const isCapacity = (code, message, status) =>
  status === 429 || /out of host capacity|toomanyrequests|too many requests|capacity/i.test(`${code} ${message}`);

// 配额不足不是缺货：重试也没用，直接停掉并说清楚（仿 java_oci_manage 的区分）。
const isQuota = (code, message) =>
  /limitexceeded|limit exceeded|quota|超出限额|配额/i.test(`${code} ${message}`);

// 重试间隔：仿 java_oci_manage，取任务的延迟区间（秒）内随机值；
// 老任务只有 retryIntervalMin（分钟）时沿用它。
function nextDelayMs(task) {
  const min = Number(task.minDelaySec ?? 0);
  const max = Number(task.maxDelaySec ?? 0);
  if (min > 0 && max >= min) {
    return (min + Math.random() * (max - min)) * 1000;
  }
  return (task.retryIntervalMin ?? 5) * 60_000;
}

async function attempt(config, state, task) {
  const key = task.id ?? task.name;
  const st = (state.tasks[key] ??= { attempts: 0, status: "running", nextAttemptAt: 0 });
  const tenancy = config.tenancies.find((t) => t.name === task.tenancyName) ?? config.tenancies[0];
  st.attempts += 1;
  st.lastAttemptAt = Date.now();
  const done = (level, msg, status) => {
    st.lastMessage = msg;
    if (status) st.status = status;
    st.nextAttemptAt = st.status === "running" ? Date.now() + nextDelayMs(task) : 0;
    if (task.maxRetries > 0 && st.attempts >= task.maxRetries && st.status === "running") st.status = "failed";
    log(level, `任务「${task.name}」第 ${st.attempts} 次尝试：${msg}`);
  };
  if (!tenancy) return done("error", "找不到对应租户配置");
  const missing = ["region", "userOcid", "tenancyOcid", "fingerprint", "privateKeyPem"].filter((f) => !tenancy[f]);
  if (missing.length) return done("error", `租户凭据不完整，缺少：${missing.join(", ")}`);
  const compartmentId = task.compartmentOcid || tenancy.compartmentOcid || tenancy.tenancyOcid;
  const subnetId = task.subnetOcid || tenancy.subnetOcid;
  if (!subnetId) return done("error", "未指定子网 OCID（subnetOcid）");
  try {
    // Availability domains: configured AD first, then all others —
    // capacity in one AD automatically rotates to the next.
    let ads = [];
    {
      const r = await ociFetch(tenancy, "GET", "identity", `/20160918/availabilityDomains?compartmentId=${encodeURIComponent(tenancy.tenancyOcid)}`);
      if (r.status === 200 && Array.isArray(r.json)) ads = r.json.map((a) => a.name).filter(Boolean);
      const preferred = task.availabilityDomain || tenancy.availabilityDomain || "";
      if (preferred) ads = [preferred, ...ads.filter((a) => a !== preferred)];
      if (ads.length === 0) return done("error", `获取可用性域失败：HTTP ${r.status}（request-id: ${r.requestId}）`);
    }
    // 启动盘开机（仿 java_oci_manage）：填了 bootVolumeOcid 就用现有启动盘
    // 直接开机，不查镜像；数量固定 1 台，且实例只能开在盘所在的可用区。
    const bootVolumeId = (task.bootVolumeOcid ?? "").trim();
    let imageId = task.imageOcid || (task.osImage?.startsWith("ocid1.image.") ? task.osImage : "");
    if (!bootVolumeId && !imageId) {
      const qs = new URLSearchParams({ compartmentId, shape: task.shape, sortBy: "TIMECREATED", sortOrder: "DESC", limit: "100" });
      const r = await ociFetch(tenancy, "GET", "iaas", `/20160918/images?${qs.toString()}`);
      if (r.status !== 200 || !Array.isArray(r.json)) return done("error", `查询镜像失败：HTTP ${r.status}（request-id: ${r.requestId}）`);
      let match;
      if (task.osImage) {
        const needle = task.osImage.toLowerCase();
        match = r.json.find((im) => (im.displayName ?? "").toLowerCase().includes(needle));
        if (!match) return done("error", `镜像列表中找不到「${task.osImage}」，请改填 imageOcid`);
      } else {
        // Auto-select newest Ubuntu image for the shape.
        match = r.json.find((im) => `${im.operatingSystem ?? ""} ${im.displayName ?? ""}`.toLowerCase().includes("ubuntu")) ?? r.json[0];
        if (!match) return done("error", "该机型没有可用镜像，请改填 imageOcid");
      }
      imageId = match.id;
    }
    const callTenancy = { ...tenancy, region: task.region || tenancy.region };
    // Login: SSH key from the tenancy, and/or password login via a
    // cloud-init user_data (task.loginType === "password"), mirroring
    // the panel executor.
    const metadata = {};
    if (tenancy.sshPublicKey) metadata.ssh_authorized_keys = tenancy.sshPublicKey;
    if (task.loginType === "password" && task.sshPassword) {
      const script = [
        "#cloud-config",
        "ssh_pwauth: true",
        "chpasswd:",
        "  expire: false",
        "  users:",
        "    - name: opc",
        `      password: ${JSON.stringify(task.sshPassword)}`,
        "      type: text",
        "    - name: ubuntu",
        `      password: ${JSON.stringify(task.sshPassword)}`,
        "      type: text",
        "runcmd:",
        "  - sed -i 's/^#*PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config || true",
        "  - systemctl restart sshd || systemctl restart ssh || true",
        "",
      ].join("\n");
      metadata.user_data = Buffer.from(script, "utf8").toString("base64");
    }
    let lastMsg = "";
    for (const ad of ads) {
      const sourceDetails = bootVolumeId
        ? { sourceType: "bootVolume", bootVolumeId }
        : { sourceType: "image", imageId, bootVolumeSizeInGBs: task.bootVolumeGb ?? 50 };
      const payload = {
        availabilityDomain: ad,
        compartmentId,
        shape: task.shape,
        displayName: task.name,
        shapeConfig: { ocpus: task.ocpus ?? 1, memoryInGBs: task.memoryGb ?? 1 },
        sourceDetails,
        createVnicDetails: { subnetId, assignPublicIp: task.assignPublicIp !== false, assignIpv6Ip: task.assignIpv6 !== false },
        // 传输加密：OCI 字段是顶层 isPvEncryptionInTransitEnabled（launchOptions 里同名字段已废弃）。
        isPvEncryptionInTransitEnabled: task.encryptInTransit !== false,
        metadata,
      };
      const r = await ociFetch(callTenancy, "POST", "iaas", "/20160918/instances", payload);
      if (r.status >= 200 && r.status < 300 && r.json?.id) {
        st.instanceOcid = r.json.id;
        return done("success", `创建成功（可用区 ${ad}），实例 OCID：${r.json.id}（request-id: ${r.requestId}）`, "success");
      }
      const code = r.json?.code ?? `HTTP ${r.status}`;
      const message = r.json?.message ?? r.text.slice(0, 200);
      const msg = `${code}：${message}（HTTP ${r.status}，request-id: ${r.requestId}）`;
      if (isQuota(code, message)) {
        return done("error", `配额不足，重试也没用，请检查配额（ARM 核心/内存/硬盘）— ${msg}`, "failed");
      }
      if (isCapacity(code, message, r.status)) {
        lastMsg = msg;
        if (ads.length > 1) log("warn", `任务「${task.name}」可用区 ${ad} 容量不足，自动换区重试 — ${msg}`);
        continue;
      }
      // 4xx（除 429 限流外）是请求本身的问题：子网没开 IPv6、机型不支持
      // 传输加密、参数非法等——同样的请求再试多少次都一样，直接停掉，
      // 不要像缺货一样无限重试，只把可读报错留在日志里。
      if (r.status >= 400 && r.status < 500) {
        return done("error", `${msg}（参数/配置问题，重试也没用，请改任务配置后重建任务）`, "failed");
      }
      return done("error", msg);
    }
    return done("warn", `全部 ${ads.length} 个可用区容量不足/限流，等待重试 — ${lastMsg}`);
  } catch (e) {
    return done("error", `调用 OCI API 异常：${e instanceof Error ? e.message : String(e)}`);
  }
}

async function tick() {
  if (!existsSync(CONFIG_PATH)) {
    log("error", `找不到配置文件 ${CONFIG_PATH}，请复制 config.example.json 为 config.json 并填入你的值`);
    return;
  }
  const config = loadJson(CONFIG_PATH, { tenancies: [], tasks: [] });
  const state = loadJson(STATE_PATH, { tasks: {} });
  const now = Date.now();
  for (const task of config.tasks ?? []) {
    const key = task.id ?? task.name;
    const st = state.tasks[key];
    if (st?.status === "success" || st?.status === "failed") continue;
    if (st?.nextAttemptAt && st.nextAttemptAt > now) continue;
    await attempt(config, state, task);
    writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  }
}

log("info", "OCI 抢机执行器已启动，每分钟检查一次到期任务");
await tick();
if (process.argv.includes("--once")) {
  // 独立面板「立即抢一次」用：跑完一轮就退出，不常驻。
  process.exit(0);
}
setInterval(() => { void tick(); }, TICK_MS);
