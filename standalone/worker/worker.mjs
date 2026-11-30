// Cloudflare Workers version of the OCI boot-task executor.
//
// Deploy:  wrangler secret put CONFIG_JSON   (paste config JSON, same
//          shape as ../config.example.json — never commit real keys)
//          wrangler deploy
// Cron (wrangler.toml) wakes this Worker every minute; each wake runs
// one LaunchInstance attempt per running task whose retry interval has
// elapsed. Attempt counters are kept in the optional STATE KV binding;
// without KV it still attempts on each wake. Results are in `wrangler tail`
// logs — the panel version additionally mirrors them into its log center.

function pemToDer(pem) {
  const b64 = pem.replace(/-----BEGIN [^-]+-----/, "").replace(/-----END [^-]+-----/, "").replace(/\s+/g, "");
  const bin = atob(b64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

async function sha256Base64(str) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  let bin = "";
  for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function ociFetch(tenancy, method, service, path, bodyObj) {
  const host = `${service}.${tenancy.region}.oraclecloud.com`;
  const date = new Date().toUTCString();
  const bodyStr = bodyObj !== undefined ? JSON.stringify(bodyObj) : "";
  const headers = { date, host };
  let signingHeaders;
  if (method === "POST") {
    headers["x-content-sha256"] = await sha256Base64(bodyStr);
    headers["content-type"] = "application/json";
    headers["content-length"] = String(new TextEncoder().encode(bodyStr).length);
    signingHeaders = ["(request-target)", "date", "host", "content-length", "content-type", "x-content-sha256"];
  } else {
    signingHeaders = ["(request-target)", "date", "host"];
  }
  const signingString = signingHeaders
    .map((h) => (h === "(request-target)" ? `(request-target): ${method.toLowerCase()} ${path}` : `${h}: ${headers[h] ?? ""}`))
    .join("\n");
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(tenancy.privateKeyPem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingString));
  let bin = "";
  for (const b of new Uint8Array(sigBuf)) bin += String.fromCharCode(b);
  headers.authorization = `Signature version="1",keyId="${tenancy.tenancyOcid}/${tenancy.userOcid}/${tenancy.fingerprint}",algorithm="rsa-sha256",headers="${signingHeaders.join(" ")}",signature="${btoa(bin)}"`;
  const res = await fetch(`https://${host}${path}`, { method, headers, body: method === "POST" ? bodyStr : undefined });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* keep null */ }
  return { status: res.status, json, text, requestId: res.headers.get("opc-request-id") ?? "" };
}

async function runAll(env) {
  const config = JSON.parse(env.CONFIG_JSON ?? '{"tenancies":[],"tasks":[]}');
  for (const task of config.tasks ?? []) {
    const tenancy = config.tenancies.find((t) => t.name === task.tenancyName) ?? config.tenancies[0];
    if (!tenancy) continue;
    const key = `task:${task.id ?? task.name}`;
    let st = { attempts: 0, status: "running", nextAttemptAt: 0 };
    if (env.STATE) {
      const saved = await env.STATE.get(key, "json");
      if (saved) st = saved;
    }
    if (st.status === "success" || st.status === "failed") continue;
    if (st.nextAttemptAt && st.nextAttemptAt > Date.now()) continue;
    st.attempts += 1;
    const finish = async (msg, status) => {
      st.lastMessage = msg;
      if (status) st.status = status;
      st.nextAttemptAt = st.status === "running" ? Date.now() + (task.retryIntervalMin ?? 5) * 60_000 : 0;
      if (task.maxRetries > 0 && st.attempts >= task.maxRetries && st.status === "running") st.status = "failed";
      console.log(`任务「${task.name}」第 ${st.attempts} 次尝试：${msg}`);
      if (env.STATE) await env.STATE.put(key, JSON.stringify(st));
    };
    try {
      const compartmentId = task.compartmentOcid || tenancy.compartmentOcid || tenancy.tenancyOcid;
      const subnetId = task.subnetOcid || tenancy.subnetOcid;
      if (!subnetId) { await finish("未指定子网 OCID（subnetOcid）"); continue; }
      let ad = task.availabilityDomain || tenancy.availabilityDomain || "";
      if (!ad) {
        const r = await ociFetch(tenancy, "GET", "identity", `/20160918/availabilityDomains?compartmentId=${encodeURIComponent(tenancy.tenancyOcid)}`);
        if (r.status !== 200 || !r.json?.[0]?.name) { await finish(`获取可用性域失败：HTTP ${r.status}（request-id: ${r.requestId}）`); continue; }
        ad = r.json[0].name;
      }
      let imageId = task.imageOcid || (task.osImage?.startsWith("ocid1.image.") ? task.osImage : "");
      if (!imageId) {
        if (!task.osImage) { await finish("未指定镜像：请填写 imageOcid 或 osImage"); continue; }
        const qs = new URLSearchParams({ compartmentId, shape: task.shape, sortBy: "TIMECREATED", sortOrder: "DESC", limit: "100" });
        const r = await ociFetch(tenancy, "GET", "iaas", `/20160918/images?${qs.toString()}`);
        const match = Array.isArray(r.json) ? r.json.find((im) => (im.displayName ?? "").toLowerCase().includes(task.osImage.toLowerCase())) : null;
        if (!match) { await finish(`找不到镜像「${task.osImage}」，请改填 imageOcid`); continue; }
        imageId = match.id;
      }
      // Password login via cloud-init user_data when the task asks
      // for it (task.loginType === "password"), same as the panel.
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
        metadata.user_data = btoa(String.fromCharCode(...new TextEncoder().encode(script)));
      }
      const payload = {
        availabilityDomain: ad,
        compartmentId,
        shape: task.shape,
        displayName: task.name,
        shapeConfig: { ocpus: task.ocpus ?? 1, memoryInGBs: task.memoryGb ?? 1 },
        sourceDetails: { sourceType: "image", imageId, bootVolumeSizeInGBs: task.bootVolumeGb ?? 50 },
        createVnicDetails: { subnetId, assignPublicIp: true },
        metadata,
      };
      const r = await ociFetch({ ...tenancy, region: task.region || tenancy.region }, "POST", "iaas", "/20160918/instances", payload);
      if (r.status >= 200 && r.status < 300 && r.json?.id) {
        await finish(`创建成功，实例 OCID：${r.json.id}（request-id: ${r.requestId}）`, "success");
      } else {
        const code = r.json?.code ?? `HTTP ${r.status}`;
        const message = r.json?.message ?? r.text.slice(0, 200);
        await finish(`${code}：${message}（HTTP ${r.status}，request-id: ${r.requestId}）`);
      }
    } catch (e) {
      await finish(`调用 OCI API 异常：${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runAll(env));
  },
  async fetch(_req, env, ctx) {
    ctx.waitUntil(runAll(env));
    return new Response("OCI executor tick started; see `wrangler tail` for results.\n", {
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },
};
