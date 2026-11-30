#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Oracle-mianban 独立面板（Flask 版）——完全脱离 Muse 运行。

界面仿 java_oci_manage（R-Bot / R-Cloud-SSH）：左侧导航 + 顶部云厂商标签，
登录页、创建实例分块表单、快捷开机预设。功能与仓库里的 Muse 面板一致，
数据与独立抢机执行器共用同一份 standalone/config.json：

  - 租户 / 开机任务：读写 standalone/config.json（执行器每分钟按它抢机）
  - 实例同步、镜像列表、检测连接、建网、换 IP：直接调 OCI API（oci SDK）
  - 抢机重试本身仍由 standalone/executor.mjs 负责（单一重试引擎），
    面板「立即抢一次」只是触发一次 executor --once，不另写一套抢机逻辑。

运行：
  python3 -m venv venv && ./venv/bin/pip install -r requirements.txt
  ./venv/bin/python app.py        # 默认 http://0.0.0.0:5887
首次打开会先让你设置面板登录密码（SHA256 存 panel.conf，权限 600）。
凭据只保存在服务端的 config.json（权限 600），绝不提交到仓库，
接口也绝不回传私钥明文和 SSH 密码。
"""
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone

from flask import (
    Flask, abort, flash, jsonify, redirect, render_template,
    request, session, url_for,
)

BASE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(BASE)
CONFIG_PATH = os.path.join(REPO, "standalone", "config.json")
STATE_PATH = os.path.join(REPO, "standalone", "state.json")
LOG_PATH = os.path.join(REPO, "standalone", "logs.jsonl")
SETTINGS_PATH = os.path.join(BASE, "settings.json")
CONF_PATH = os.path.join(BASE, "panel.conf")
INSTANCES_CACHE = os.path.join(BASE, "instances.json")
ONCE_LOG = os.path.join(BASE, "executor-once.log")

# 商业区域：优先用 oci SDK 自带列表，SDK 不可用时用下面这份
# （由 oci 2.187.2 的 REGIONS 过滤政府/专有云区域后验证得到）。
REGIONS_FALLBACK = [
    "af-casablanca-1", "af-johannesburg-1", "ap-batam-1", "ap-chiyoda-1",
    "ap-chuncheon-1", "ap-chuncheon-2", "ap-delhi-1", "ap-hyderabad-1",
    "ap-ibaraki-1", "ap-kulai-2", "ap-melbourne-1", "ap-mumbai-1",
    "ap-osaka-1", "ap-seoul-1", "ap-seoul-2", "ap-singapore-1",
    "ap-singapore-2", "ap-suwon-1", "ap-sydney-1", "ap-tokyo-1",
    "ca-montreal-1", "ca-toronto-1", "eu-amsterdam-1", "eu-budapest-1",
    "eu-crissier-1", "eu-frankfurt-1", "eu-frankfurt-2", "eu-jovanovac-1",
    "eu-madrid-1", "eu-madrid-2", "eu-madrid-3", "eu-marseille-1",
    "eu-milan-1", "eu-paris-1", "eu-stockholm-1", "eu-turin-1",
    "eu-zurich-1", "il-jerusalem-1", "me-abudhabi-1", "me-abudhabi-2",
    "me-abudhabi-3", "me-abudhabi-4", "me-alain-1", "me-alrayyan-1",
    "me-dubai-1", "me-ibri-1", "me-jeddah-1", "me-riyadh-1",
    "mx-monterrey-1", "mx-queretaro-1", "sa-bogota-1", "sa-riodejaneiro-1",
    "sa-santiago-1", "sa-saopaulo-1", "sa-valparaiso-1", "sa-vinhedo-1",
    "uk-cardiff-1", "uk-london-1", "us-ashburn-1", "us-ashburn-2",
    "us-chicago-1", "us-newark-1", "us-phoenix-1", "us-saltlake-2",
    "us-sanjose-1", "us-somerset-1", "us-thames-1",
]

# 快捷开机预设（仿 R-Bot 快捷开机卡片）
PRESETS = [
    {"name": "4CARM", "shape": "VM.Standard.A1.Flex", "ocpus": 4, "memoryGb": 24,
     "osImage": "Ubuntu 24.04", "bootVolumeGb": 50, "label": "ARM，4 OCPU，24 GB，Ubuntu"},
    {"name": "2cArm", "shape": "VM.Standard.A1.Flex", "ocpus": 2, "memoryGb": 12,
     "osImage": "Ubuntu 24.04", "bootVolumeGb": 50, "label": "ARM，2 OCPU，12 GB，Ubuntu"},
    {"name": "AMD", "shape": "VM.Standard.E4.Flex", "ocpus": 1, "memoryGb": 1,
     "osImage": "Ubuntu 24.04", "bootVolumeGb": 50, "label": "AMD，1 OCPU，1 GB，Ubuntu"},
    {"name": "2个AMD50", "shape": "VM.Standard.E4.Flex", "ocpus": 1, "memoryGb": 1,
     "osImage": "Ubuntu 24.04", "bootVolumeGb": 50, "label": "AMD，1 OCPU，1 GB，Ubuntu"},
    {"name": "E4 test", "shape": "VM.Standard.E4.Flex", "ocpus": 6, "memoryGb": 96,
     "osImage": "Ubuntu 24.04", "bootVolumeGb": 50, "label": "VM.Standard.E4.Flex，6 OCPU，96 GB，Ubuntu"},
    {"name": "e3 test", "shape": "VM.Standard.E3.Flex", "ocpus": 6, "memoryGb": 96,
     "osImage": "Ubuntu 24.04", "bootVolumeGb": 50, "label": "VM.Standard.E3.Flex，6 OCPU，96 GB，Ubuntu"},
    {"name": "2个ARM", "shape": "VM.Standard.A1.Flex", "ocpus": 2, "memoryGb": 12,
     "osImage": "Ubuntu 24.04", "bootVolumeGb": 50, "label": "ARM，2 OCPU，12 GB，Ubuntu"},
    {"name": "arm bug", "shape": "VM.Standard.A1.Flex", "ocpus": 16, "memoryGb": 96,
     "osImage": "Ubuntu 24.04", "bootVolumeGb": 50, "label": "ARM，16 OCPU，96 GB，Ubuntu"},
]

DEFAULT_SETTINGS = {
    "defaultRegion": "ap-singapore-1",
    "defaultShape": "VM.Standard.A1.Flex",
    "retryIntervalMin": 5,
    "autoSyncEnabled": True,
    "rotateAds": True,
    "port": 5887,
}

app = Flask(__name__)
app.secret_key = None  # 在 load_conf() 里从 panel.conf 读取/生成


# ---------------------------------------------------------------- 工具
def regions():
    try:
        from oci.regions import REGIONS
        out = sorted(r for r in REGIONS
                     if "-gov-" not in r and "-dcc-" not in r
                     and r not in ("us-langley-1", "us-luke-1"))
        return out or REGIONS_FALLBACK
    except Exception:
        return REGIONS_FALLBACK


def load_conf():
    conf = {}
    if os.path.exists(CONF_PATH):
        for line in open(CONF_PATH, encoding="utf-8"):
            line = line.strip()
            if line and "=" in line and not line.startswith("#"):
                k, v = line.split("=", 1)
                conf[k.strip()] = v.strip()
    if not conf.get("secret_key"):
        conf["secret_key"] = secrets.token_hex(32)
        save_conf(conf)
    app.secret_key = conf["secret_key"]
    return conf


def save_conf(conf):
    with open(CONF_PATH, "w", encoding="utf-8") as f:
        for k, v in conf.items():
            f.write(f"{k}={v}\n")
    try:
        os.chmod(CONF_PATH, 0o600)
    except OSError:
        pass


# 启动时立即加载密钥：Flask 在 before_request 之前就打开 session，
# 若密钥只在 before_request 里加载，进程启动后的首个登录/设置 POST
# 会因 session 打开时无密钥而 500（实测）。
load_conf()


# 面板登录用户名：存在 panel.conf 的 panel_username 里，未设置时默认 "Boss J"
# （老安装没有这个键，显示也自动变成 Boss J，不影响已设好的密码）。
DEFAULT_PANEL_USERNAME = "Boss J"


def panel_username(conf=None):
    conf = conf if conf is not None else load_conf()
    name = (conf.get("panel_username") or "").strip()
    return name or DEFAULT_PANEL_USERNAME


def load_config():
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {"tenancies": [], "tasks": []}
    data.setdefault("tenancies", [])
    data.setdefault("tasks", [])
    return data


def save_config(data):
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    try:
        os.chmod(CONFIG_PATH, 0o600)
    except OSError:
        pass


def load_state():
    try:
        with open(STATE_PATH, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {"tasks": {}}


def load_logs(limit=200):
    out = []
    try:
        with open(LOG_PATH, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    out.append(json.loads(line))
                except ValueError:
                    out.append({"time": "", "level": "info", "message": line})
    except OSError:
        pass
    for e in out:
        e["message"] = sanitize_log_message(e.get("message", ""))
    return out[-limit:][::-1]


# 日志里绝不能出现凭据：面板和执行器共用同一个 logs.jsonl，显示/下载前
# 一律脱敏（只改显示内容，不改磁盘上的原始日志文件）。
_OCID_RE = re.compile(r"ocid1\.[a-z0-9._-]+", re.IGNORECASE)
_PEM_RE = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----",
    re.DOTALL)
_SECRET_KV_RE = re.compile(
    r"(?i)(privateKeyPem|sshPassword|password)\s*[:=]\s*['\"]?[^'\",\s}]+['\"]?")


def sanitize_log_message(msg):
    if not isinstance(msg, str):
        msg = str(msg)
    msg = _PEM_RE.sub("[私钥已隐藏]", msg)
    msg = _OCID_RE.sub("ocid1.…（已隐藏）", msg)
    msg = _SECRET_KV_RE.sub(r"\1=***", msg)
    return msg


def load_once_log(limit=100):
    """「立即抢一次」的执行器原始输出（executor-once.log），最新在前。"""
    out = []
    try:
        with open(ONCE_LOG, encoding="utf-8", errors="replace") as f:
            for line in f:
                line = line.rstrip("\n")
                if line.strip():
                    out.append(sanitize_log_message(line))
    except OSError:
        pass
    return out[-limit:][::-1]


def filtered_logs(level="", query="", limit=200):
    entries = load_logs(500)
    if level:
        entries = [e for e in entries if e.get("level") == level]
    if query:
        q = query.lower()
        entries = [e for e in entries if q in str(e.get("message", "")).lower()]
    return entries[:limit]


def panel_log(level, message):
    line = {"time": datetime.now(timezone.utc).isoformat(),
            "level": level, "message": message}
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(json.dumps(line, ensure_ascii=False) + "\n")
    except OSError:
        pass
    print(f"[{line['time']}] {level.upper()} {message}", flush=True)


def load_settings():
    try:
        with open(SETTINGS_PATH, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {}
    out = dict(DEFAULT_SETTINGS)
    out.update({k: v for k, v in data.items() if k in DEFAULT_SETTINGS})
    return out


def save_settings(data):
    with open(SETTINGS_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def public_tenancy(t):
    """回传给页面/接口的租户：去掉私钥明文，只留是否已填。"""
    t = dict(t)
    t["hasPrivateKey"] = bool(t.get("privateKeyPem"))
    t.pop("privateKeyPem", None)
    return t


def public_task(t):
    t = dict(t)
    t["hasSshPassword"] = bool(t.get("sshPassword"))
    t.pop("sshPassword", None)
    return t


def find_tenancy(data, name):
    for t in data["tenancies"]:
        if t.get("name") == name:
            return t
    return None


def oci_clients(tenancy, region=None):
    """用 oci SDK 建客户端。SDK 未装或凭据不完整时抛错（调用方转成可读提示）。"""
    try:
        import oci
    except ImportError as e:
        raise RuntimeError("未安装 oci SDK，请先执行：./venv/bin/pip install -r requirements.txt") from e
    missing = [f for f in ("userOcid", "tenancyOcid", "fingerprint", "privateKeyPem")
               if not tenancy.get(f)]
    if missing:
        raise RuntimeError(f"租户「{tenancy.get('name', '')}」凭据不完整，缺少：{', '.join(missing)}")
    signer = oci.signer.Signer(
        tenancy["tenancyOcid"], tenancy["userOcid"], tenancy["fingerprint"],
        None, pass_phrase=None, private_key_content=tenancy["privateKeyPem"])
    cfg = {"region": region or tenancy.get("region") or "ap-singapore-1"}
    return {
        "identity": oci.identity.IdentityClient(cfg, signer=signer),
        "compute": oci.core.ComputeClient(cfg, signer=signer),
        "network": oci.core.VirtualNetworkClient(cfg, signer=signer),
    }


def oci_error(e):
    """把 OCI 异常转成一句可读中文，不伪造成功。"""
    msg = str(e)
    try:
        import oci
        if isinstance(e, oci.exceptions.ServiceError):
            return f"{e.code or 'OCI 错误'}：{e.message or msg}（HTTP {e.status}，request-id: {e.request_id or ''}）"
    except Exception:
        pass
    return msg[:300]


def login_required(fn):
    from functools import wraps

    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not session.get("logged_in"):
            return redirect(url_for("login"))
        return fn(*args, **kwargs)
    return wrapper


@app.before_request
def _ensure_secret():
    if app.secret_key is None:
        load_conf()


@app.context_processor
def _inject():
    return {"regions": regions(), "presets": PRESETS}


# ---------------------------------------------------------------- 登录 / 设置密码
@app.route("/setup", methods=["GET", "POST"])
def setup():
    conf = load_conf()
    if conf.get("panel_password_sha256"):
        return redirect(url_for("login"))
    if request.method == "POST":
        pw1 = request.form.get("password", "")
        pw2 = request.form.get("password2", "")
        if len(pw1) < 8:
            flash("密码至少 8 位", "error")
        elif pw1 != pw2:
            flash("两次输入的密码不一致", "error")
        else:
            conf["panel_password_sha256"] = hashlib.sha256(pw1.encode()).hexdigest()
            save_conf(conf)
            session["logged_in"] = True
            panel_log("info", "面板登录密码已设置")
            return redirect(url_for("dashboard"))
    return render_template("setup.html")


@app.route("/login", methods=["GET", "POST"])
def login():
    conf = load_conf()
    if not conf.get("panel_password_sha256"):
        return redirect(url_for("setup"))
    if request.method == "POST":
        pw = request.form.get("password", "")
        if hashlib.sha256(pw.encode()).hexdigest() == conf["panel_password_sha256"]:
            session["logged_in"] = True
            return redirect(url_for("dashboard"))
        flash("密码错误", "error")
    return render_template("login.html", username=panel_username(conf))


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))


# ---------------------------------------------------------------- 概览
@app.route("/")
def index():
    return redirect(url_for("dashboard"))


@app.route("/dashboard")
@login_required
def dashboard():
    data = load_config()
    state = load_state()
    logs = load_logs(200)
    instances = []
    try:
        with open(INSTANCES_CACHE, encoding="utf-8") as f:
            instances = json.load(f)
    except (OSError, ValueError):
        instances = []
    running_tasks = sum(
        1 for t in data["tasks"]
        if (state.get("tasks", {}).get(t.get("id") or t.get("name"), {}).get("status", "running")) == "running")
    success = sum(
        1 for v in state.get("tasks", {}).values() if v.get("status") == "success")
    # 近 30 分钟日志趋势：6 个 5 分钟桶
    now = time.time()
    buckets = [0] * 6
    for entry in logs:
        try:
            ts = datetime.fromisoformat(entry["time"].replace("Z", "+00:00")).timestamp()
        except Exception:
            continue
        age = now - ts
        if 0 <= age < 1800:
            buckets[int(age // 300)] += 1
    buckets = buckets[::-1]
    return render_template(
        "dashboard.html", tenancies=data["tenancies"], tasks=data["tasks"],
        instances=instances, running_tasks=running_tasks, success=success,
        logs=logs[:10], buckets=buckets)


# ---------------------------------------------------------------- 租户管理
@app.route("/tenancies", methods=["GET", "POST"])
@login_required
def tenancies():
    data = load_config()
    if request.method == "POST":
        action = request.form.get("action", "")
        name = request.form.get("name", "").strip()
        if action == "delete":
            data["tenancies"] = [t for t in data["tenancies"] if t.get("name") != name]
            data["tasks"] = [t for t in data["tasks"] if t.get("tenancyName") != name]
            save_config(data)
            panel_log("info", f"删除租户「{name}」")
            flash(f"已删除租户「{name}」", "ok")
            return redirect(url_for("tenancies"))
        tenancy = find_tenancy(data, name) or {}
        tenancy.update({
            "name": name,
            "region": request.form.get("region", "ap-singapore-1"),
            "userOcid": request.form.get("userOcid", "").strip(),
            "tenancyOcid": request.form.get("tenancyOcid", "").strip(),
            "fingerprint": request.form.get("fingerprint", "").strip(),
            "compartmentOcid": request.form.get("compartmentOcid", "").strip(),
            "availabilityDomain": request.form.get("availabilityDomain", "").strip(),
            "subnetOcid": request.form.get("subnetOcid", "").strip(),
            "sshPublicKey": request.form.get("sshPublicKey", "").strip(),
        })
        pem = request.form.get("privateKeyPem", "")
        if pem.strip():
            tenancy["privateKeyPem"] = pem.strip()
        if tenancy not in data["tenancies"]:
            data["tenancies"].append(tenancy)
        save_config(data)
        panel_log("info", f"保存租户「{name}」")
        flash(f"已保存租户「{name}」", "ok")
        return redirect(url_for("tenancies"))
    return render_template("tenancies.html",
                           tenancies=[public_tenancy(t) for t in data["tenancies"]])


@app.route("/tenancies/import", methods=["POST"])
@login_required
def import_tenancy():
    """粘贴 OCI 配置文件 + 私钥，自动解析成租户（仿 oracle-panel 的导入）。"""
    data = load_config()
    text = request.form.get("configText", "")
    pem = request.form.get("privateKeyPem", "").strip()
    vals = {}
    for line in text.splitlines():
        line = line.strip()
        if "=" in line and not line.startswith("["):
            k, v = line.split("=", 1)
            vals[k.strip()] = v.strip()
    name = request.form.get("name", "").strip() or vals.get("tenancy", "主账号")
    tenancy = find_tenancy(data, name) or {"name": name}
    tenancy.update({
        "userOcid": vals.get("user", tenancy.get("userOcid", "")),
        "tenancyOcid": vals.get("tenancy", tenancy.get("tenancyOcid", "")),
        "fingerprint": vals.get("fingerprint", tenancy.get("fingerprint", "")),
        "region": vals.get("region", tenancy.get("region", "ap-singapore-1")),
    })
    if pem:
        tenancy["privateKeyPem"] = pem
    if tenancy not in data["tenancies"]:
        data["tenancies"].append(tenancy)
    save_config(data)
    panel_log("info", f"导入租户「{name}」（粘贴 OCI 配置）")
    flash(f"已导入租户「{name}」", "ok")
    return redirect(url_for("tenancies"))


@app.route("/tenancies/<name>/check", methods=["POST"])
@login_required
def check_tenancy(name):
    data = load_config()
    tenancy = find_tenancy(data, name)
    if not tenancy:
        abort(404)
    try:
        clients = oci_clients(tenancy)
        user = clients["identity"].get_user(tenancy["userOcid"]).data
        msg = f"租户「{name}」连接正常，用户：{user.name or user.id}"
        panel_log("info", msg)
        flash(msg, "ok")
    except Exception as e:
        msg = f"租户「{name}」检测失败：{oci_error(e)}"
        panel_log("error", msg)
        flash(msg, "error")
    return redirect(url_for("tenancies"))


@app.route("/tenancies/<name>/scan", methods=["POST"])
@login_required
def scan_all_regions(name):
    """一键扫描该账号所有已订阅区域的实例（仿 oracle-panel 全区域扫描）。"""
    data = load_config()
    tenancy = find_tenancy(data, name)
    if not tenancy:
        abort(404)
    try:
        clients = oci_clients(tenancy)
        subs = clients["identity"].list_region_subscriptions(tenancy["tenancyOcid"]).data
        regions = [s.region_name for s in subs if s.is_home_region or s.status == "READY"]
        found, errors = sync_instances_for(tenancy, regions)
        msg = f"租户「{name}」扫描 {len(regions)} 个区域，同步到 {found} 台实例" + (
            f"，{len(errors)} 个区域失败" if errors else "")
        panel_log("info" if not errors else "warn", msg)
        flash(msg, "ok" if not errors else "error")
    except Exception as e:
        msg = f"租户「{name}」扫描失败：{oci_error(e)}"
        panel_log("error", msg)
        flash(msg, "error")
    return redirect(url_for("instances"))


def sync_instances_for(tenancy, regions):
    """从指定区域同步实例到缓存，返回 (台数, 错误列表)。"""
    import oci
    cache = []
    try:
        with open(INSTANCES_CACHE, encoding="utf-8") as f:
            cache = json.load(f)
    except (OSError, ValueError):
        cache = []
    cache = [i for i in cache if i.get("tenancyName") != tenancy.get("name")]
    found, errors = 0, []
    for region in regions:
        try:
            clients = oci_clients(tenancy, region=region)
            comp = tenancy.get("compartmentOcid") or tenancy["tenancyOcid"]
            insts = oci.pagination.list_call_get_all_results(
                clients["compute"].list_instances, comp).data
            for inst in insts:
                cache.append({
                    "id": inst.id, "name": inst.display_name,
                    "shape": inst.shape, "region": region,
                    "tenancyName": tenancy.get("name"),
                    "state": inst.lifecycle_state,
                    "publicIp": "", "privateIp": "",
                    "timeCreated": str(inst.time_created or ""),
                })
                found += 1
        except Exception as e:
            errors.append(f"{region}：{oci_error(e)}")
    with open(INSTANCES_CACHE, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, indent=2)
    return found, errors


# ---------------------------------------------------------------- 开机任务
@app.route("/tasks")
@login_required
def tasks():
    data = load_config()
    state = load_state().get("tasks", {})
    rows = []
    for t in data["tasks"]:
        key = t.get("id") or t.get("name")
        st = state.get(key, {})
        rows.append({"task": public_task(t), "state": st})
    return render_template("tasks.html", rows=rows,
                           tenancies=data["tenancies"])


@app.route("/tasks/new", methods=["GET", "POST"])
@login_required
def task_new():
    data = load_config()
    settings = load_settings()
    if request.method == "POST":
        name = request.form.get("name", "").strip()
        if not name:
            flash("任务名不能为空", "error")
            return redirect(url_for("task_new"))
        task = {
            "id": f"task-{int(time.time())}",
            "name": name,
            "tenancyName": request.form.get("tenancyName", ""),
            "region": request.form.get("region", settings["defaultRegion"]),
            "shape": request.form.get("shape", settings["defaultShape"]),
            "ocpus": int(request.form.get("ocpus") or 1),
            "memoryGb": int(request.form.get("memoryGb") or 1),
            "bootVolumeGb": int(request.form.get("bootVolumeGb") or 50),
            "osImage": request.form.get("osImage", "Ubuntu 24.04"),
            "imageOcid": request.form.get("imageOcid", "").strip(),
            "bootVolumeOcid": request.form.get("bootVolumeOcid", "").strip(),
            "availabilityDomain": request.form.get("availabilityDomain", "").strip(),
            "subnetOcid": request.form.get("subnetOcid", "").strip(),
            "compartmentOcid": request.form.get("compartmentOcid", "").strip(),
            "loginType": request.form.get("loginType", "key"),
            "assignPublicIp": request.form.get("assignPublicIp") == "on",
            "assignIpv6": request.form.get("assignIpv6") == "on",
            "encryptInTransit": request.form.get("encryptInTransit") == "on",
            "minDelaySec": int(request.form.get("minDelaySec") or 20),
            "maxDelaySec": int(request.form.get("maxDelaySec") or 50),
            "retryIntervalMin": int(request.form.get("retryIntervalMin") or settings["retryIntervalMin"]),
            "maxRetries": int(request.form.get("maxRetries") or 0),
        }
        pw = request.form.get("sshPassword", "")
        if pw:
            task["sshPassword"] = pw
        # 仿 java_oci_manage：SSH 公钥和 Root 密码至少选一个，两个都不给直接拦下。
        tenancy = find_tenancy(data, task["tenancyName"])
        has_key = bool(tenancy and tenancy.get("sshPublicKey"))
        if task["loginType"] == "key" and not has_key:
            flash("该租户没有 SSH 公钥：请先在租户管理里填 SSH 公钥，或改选密码登录", "error")
            return redirect(url_for("task_new"))
        if task["loginType"] == "password" and not pw:
            flash("选了密码登录就要填 SSH 密码", "error")
            return redirect(url_for("task_new"))
        data["tasks"].append(task)
        save_config(data)
        panel_log("info", f"新建开机任务「{name}」（{task['shape']} {task['ocpus']}C/{task['memoryGb']}G，{task['region']}）")
        flash(f"已新建任务「{name}」，执行器将按间隔自动抢机", "ok")
        return redirect(url_for("tasks"))
    return render_template("task_form.html", task=None,
                           tenancies=data["tenancies"], settings=settings)


@app.route("/tasks/<task_id>/delete", methods=["POST"])
@login_required
def task_delete(task_id):
    data = load_config()
    data["tasks"] = [t for t in data["tasks"] if t.get("id") != task_id]
    save_config(data)
    panel_log("info", f"删除开机任务 {task_id}")
    return redirect(url_for("tasks"))


@app.route("/tasks/<task_id>/run-once", methods=["POST"])
@login_required
def task_run_once(task_id):
    """立即抢一次：触发一次 executor --once（单一重试引擎，不另写抢机逻辑）。"""
    node = shutil.which("node")
    if not node:
        flash("服务器上没有 Node.js，无法立即抢一次；执行器仍会按间隔自动重试", "error")
        return redirect(url_for("tasks"))
    env = dict(os.environ, EXECUTOR_CONFIG=CONFIG_PATH)
    try:
        with open(ONCE_LOG, "ab") as lf:
            proc = subprocess.run(
                [node, os.path.join(REPO, "standalone", "executor.mjs"), "--once"],
                env=env, stdout=lf, stderr=subprocess.STDOUT, timeout=150)
        state = load_state().get("tasks", {})
        st = state.get(task_id, {})
        msg = st.get("lastMessage") or "执行器已跑完一次，请看运维日志"
        panel_log("info", f"任务 {task_id} 手动触发一次：{msg}")
        flash(f"已跑完一次：{msg}", "ok" if st.get("status") == "success" else "error")
    except subprocess.TimeoutExpired:
        flash("本次尝试超过 150 秒未返回，执行器仍在后台按间隔重试，请看日志", "error")
    except Exception as e:
        flash(f"触发失败：{e}", "error")
    return redirect(url_for("tasks"))


@app.route("/api/images")
@login_required
def api_images():
    """实时从 OCI 拉取某机型的镜像细分版本（供创建任务表单下拉）。"""
    data = load_config()
    tenancy = find_tenancy(data, request.args.get("tenancy", ""))
    shape = request.args.get("shape", "VM.Standard.A1.Flex")
    if not tenancy:
        return jsonify({"ok": False, "error": "请先选择租户"}), 400
    try:
        import oci
        clients = oci_clients(tenancy)
        comp = tenancy.get("compartmentOcid") or tenancy["tenancyOcid"]
        images = oci.pagination.list_call_get_all_results(
            clients["compute"].list_images, comp, shape=shape,
            sort_by="TIMECREATED", sort_order="DESC", limit=100).data
        out = [{"id": im.id, "name": im.display_name,
                "os": im.operating_system, "version": im.operating_system_version}
               for im in images[:50]]
        return jsonify({"ok": True, "images": out})
    except Exception as e:
        return jsonify({"ok": False, "error": oci_error(e)}), 502


# ---------------------------------------------------------------- 实例管理
@app.route("/instances", methods=["GET", "POST"])
@login_required
def instances():
    if request.method == "POST":
        data = load_config()
        tenancy = find_tenancy(data, request.form.get("tenancy", ""))
        if tenancy:
            try:
                found, errors = sync_instances_for(tenancy, [tenancy.get("region")])
                msg = f"已同步 {found} 台实例" + (f"，失败：{'; '.join(errors)}" if errors else "")
                panel_log("info" if not errors else "warn", msg)
                flash(msg, "ok" if not errors else "error")
            except Exception as e:
                flash(f"同步失败：{oci_error(e)}", "error")
        return redirect(url_for("instances"))
    try:
        with open(INSTANCES_CACHE, encoding="utf-8") as f:
            cache = json.load(f)
    except (OSError, ValueError):
        cache = []
    data = load_config()
    return render_template("instances.html", instances=cache,
                           tenancies=data["tenancies"])


@app.route("/instances/<path:instance_id>/action", methods=["POST"])
@login_required
def instance_action(instance_id):
    action = request.form.get("action", "").upper()
    tenancy_name = request.form.get("tenancy", "")
    region = request.form.get("region", "")
    data = load_config()
    tenancy = find_tenancy(data, tenancy_name)
    if not tenancy:
        flash("找不到对应租户", "error")
        return redirect(url_for("instances"))
    try:
        clients = oci_clients(tenancy, region=region or None)
        if action == "TERMINATE":
            clients["compute"].instance_action(instance_id, "TERMINATE")
            panel_log("info", f"实例 {instance_id} 已终止")
            flash("实例已终止", "ok")
        elif action in ("START", "STOP", "RESET", "SOFTRESET"):
            clients["compute"].instance_action(instance_id, action)
            panel_log("info", f"实例 {instance_id} 执行 {action}")
            flash(f"已发送 {action} 操作", "ok")
        elif action == "CHANGE_IP":
            _change_ip(clients, tenancy, instance_id)
            flash("已换 IP（实例未重启）", "ok")
        else:
            flash(f"未知操作 {action}", "error")
    except Exception as e:
        msg = f"实例操作失败：{oci_error(e)}"
        panel_log("error", msg)
        flash(msg, "error")
    return redirect(url_for("instances"))


def _change_ip(clients, tenancy, instance_id):
    """一键换 IP：删旧临时公网 IP → 分配新 IP，实例不重启。"""
    import oci
    comp = tenancy.get("compartmentOcid") or tenancy["tenancyOcid"]
    attachments = oci.pagination.list_call_get_all_results(
        clients["compute"].list_vnic_attachments, comp,
        instance_id=instance_id).data
    if not attachments:
        raise RuntimeError("该实例没有网卡，无法换 IP")
    vnic_id = attachments[0].vnic_id
    vnic = clients["network"].get_vnic(vnic_id).data
    pub_ips = oci.pagination.list_call_get_all_results(
        clients["network"].list_public_ips, "EPHEMERAL",
        compartment_id=comp, private_ip_id=vnic.private_ip_id).data
    for pub in pub_ips:
        clients["network"].delete_public_ip(pub.id)
    new_ip = clients["network"].create_public_ip(
        oci.core.models.CreatePublicIpDetails(
            compartment_id=comp, lifetime="EPHEMERAL",
            private_ip_id=vnic.private_ip_id)).data
    panel_log("info", f"实例 {instance_id} 已换公网 IP：{new_ip.ip_address}")


# ---------------------------------------------------------------- 网络管理
@app.route("/networks", methods=["GET", "POST"])
@login_required
def networks():
    data = load_config()
    if request.method == "POST":
        tenancy = find_tenancy(data, request.form.get("tenancy", ""))
        if not tenancy:
            flash("请先选择租户", "error")
            return redirect(url_for("networks"))
        try:
            subnet_id = ensure_network(tenancy)
            tenancy["subnetOcid"] = subnet_id
            save_config(data)
            panel_log("info", f"租户「{tenancy['name']}」网络已就绪，子网 {subnet_id}")
            flash(f"网络已就绪，子网 OCID 已回填到租户：{subnet_id}", "ok")
        except Exception as e:
            msg = f"建网失败：{oci_error(e)}"
            panel_log("error", msg)
            flash(msg, "error")
        return redirect(url_for("networks"))
    return render_template("networks.html", tenancies=data["tenancies"])


def ensure_network(tenancy):
    """一键自动建网：复用或创建 VCN、公网子网、NSG（放行 22/80/443）。"""
    import oci
    clients = oci_clients(tenancy)
    comp = tenancy.get("compartmentOcid") or tenancy["tenancyOcid"]
    region = tenancy.get("region") or "ap-singapore-1"
    vcns = oci.pagination.list_call_get_all_results(
        clients["network"].list_vcns, comp, display_name="oci-panel-vcn").data
    if vcns:
        vcn = vcns[0]
    else:
        vcn = clients["network"].create_vcn(oci.core.models.CreateVcnDetails(
            compartment_id=comp, display_name="oci-panel-vcn",
            cidr_block="10.0.0.0/16", dns_label="ocipanel",
            is_ipv6_enabled=True)).data
        # 互联网网关 + 默认路由（否则公网子网不通外网）
        igw = clients["network"].create_internet_gateway(
            oci.core.models.CreateInternetGatewayDetails(
                compartment_id=comp, vcn_id=vcn.id,
                display_name="oci-panel-igw", is_enabled=True)).data
        rt = clients["network"].get_route_table(
            clients["network"].list_route_tables(
                comp, vcn.id).data[0].id).data
        rules = list(rt.route_rules or []) + [oci.core.models.RouteRule(
            destination="0.0.0.0/0", network_entity_id=igw.id),
            oci.core.models.RouteRule(
            destination="::/0", network_entity_id=igw.id)]
        clients["network"].update_route_table(
            rt.id, oci.core.models.UpdateRouteTableDetails(route_rules=rules))
    subnets = oci.pagination.list_call_get_all_results(
        clients["network"].list_subnets, comp, vcn_id=vcn.id,
        display_name="oci-panel-subnet").data
    if subnets:
        subnet = subnets[0]
    else:
        # 新子网顺带开 IPv6：取 VCN 已分配的 IPv6 /56 里的第一个 /64。
        # VCN 没开 IPv6（老 VCN）时算不出就跳过，子网照常只建 IPv4，
        # 勾了 IPv6 的开机任务会在 OCI 那边报错、日志里明说，不会静默跳过。
        ipv6_cidr = None
        try:
            import ipaddress
            v6 = getattr(vcn, "ipv6_cidr_block", None)
            if v6:
                base = ipaddress.IPv6Network(v6, strict=False)
                ipv6_cidr = str(ipaddress.IPv6Network((int(base.network_address), 64)))
        except Exception:
            ipv6_cidr = None
        subnet_kwargs = dict(compartment_id=comp, vcn_id=vcn.id,
                             display_name="oci-panel-subnet", cidr_block="10.0.0.0/24",
                             dns_label="ocipanel", prohibit_public_ip_on_vnic=False)
        if ipv6_cidr:
            subnet_kwargs["ipv6_cidr_block"] = ipv6_cidr
        subnet = clients["network"].create_subnet(
            oci.core.models.CreateSubnetDetails(**subnet_kwargs)).data
    nsgs = oci.pagination.list_call_get_all_results(
        clients["network"].list_network_security_groups, comp,
        vcn_id=vcn.id, display_name="oci-panel-nsg").data
    if not nsgs:
        nsg = clients["network"].create_network_security_group(
            oci.core.models.CreateNetworkSecurityGroupDetails(
                compartment_id=comp, vcn_id=vcn.id,
                display_name="oci-panel-nsg")).data
        rules = []
        for port in (22, 80, 443):
            rules.append(oci.core.models.AddNetworkSecurityGroupSecurityRulesDetails(
                security_rules=[oci.core.models.AddSecurityRuleDetails(
                    direction="INGRESS", protocol="6", source="0.0.0.0/0",
                    tcp_options=oci.core.models.TcpOptions(
                        destination_port_range=oci.core.models.PortRange(
                            min=port, max=port)))]))
        clients["network"].add_network_security_group_security_rules(nsg.id, rules[0])
        # 80/443 两条规则与 22 分开加，避免一次调用的规则数限制
        for extra in rules[1:]:
            clients["network"].add_network_security_group_security_rules(nsg.id, extra)
    return subnet.id


# ---------------------------------------------------------------- 运维中心 / 系统设置
@app.route("/logs", methods=["GET", "POST"])
@login_required
def logs():
    if request.method == "POST" and request.form.get("action") == "clear":
        try:
            open(LOG_PATH, "w", encoding="utf-8").close()
        except OSError:
            pass
        flash("日志已清空", "ok")
        return redirect(url_for("logs"))
    level = request.args.get("level", "")
    query = request.args.get("q", "")
    entries = filtered_logs(level, query)
    return render_template("logs.html", logs=entries, level=level, q=query,
                           once_lines=load_once_log())


@app.route("/logs/data")
@login_required
def logs_data():
    """自动刷新用的 JSON：与页面同一份过滤逻辑，最新 200 条在前。"""
    level = request.args.get("level", "")
    query = request.args.get("q", "")
    return jsonify({"logs": filtered_logs(level, query)})


@app.route("/logs/download")
@login_required
def logs_download():
    """下载日志（txt，与页面同序、同样脱敏过）。"""
    level = request.args.get("level", "")
    query = request.args.get("q", "")
    lines = []
    for e in filtered_logs(level, query, limit=1000):
        lines.append(f"[{e.get('time', '')}] "
                     f"{str(e.get('level', 'info')).upper()} {e.get('message', '')}")
    body = "\n".join(lines) + ("\n" if lines else "")
    resp = app.response_class(body, mimetype="text/plain; charset=utf-8")
    resp.headers["Content-Disposition"] = (
        "attachment; filename=oracle-mianban-logs.txt")
    return resp


@app.route("/settings", methods=["GET", "POST"])
@login_required
def settings():
    settings = load_settings()
    if request.method == "POST":
        # 先校验登录账号：密码两项都留空 = 不改密码；只填一项或两次不一致 = 报错，什么都不保存
        conf = load_conf()
        new_name = (request.form.get("panelUsername") or "").strip()
        new_name = new_name.replace("=", "").replace("\n", "").replace("\r", "").strip()[:32]
        pw1 = request.form.get("newPassword", "")
        pw2 = request.form.get("newPassword2", "")
        change_password = bool(pw1 or pw2)
        if change_password and len(pw1) < 8:
            flash("新密码至少 8 位", "error")
            return redirect(url_for("settings"))
        if change_password and pw1 != pw2:
            flash("两次输入的新密码不一致", "error")
            return redirect(url_for("settings"))
        settings.update({
            "defaultRegion": request.form.get("defaultRegion", settings["defaultRegion"]),
            "defaultShape": request.form.get("defaultShape", settings["defaultShape"]),
            "retryIntervalMin": int(request.form.get("retryIntervalMin") or 5),
            "autoSyncEnabled": request.form.get("autoSyncEnabled") == "on",
            "rotateAds": request.form.get("rotateAds") == "on",
        })
        save_settings(settings)
        account_changed = False
        if new_name and new_name != panel_username(conf):
            conf["panel_username"] = new_name
            account_changed = True
        if change_password:
            # 只存 SHA256，密码明文不记日志、不回传
            conf["panel_password_sha256"] = hashlib.sha256(pw1.encode()).hexdigest()
            account_changed = True
        if account_changed:
            save_conf(conf)
            panel_log("info", "面板登录账号已更新")
        panel_log("info", "系统设置已保存")
        flash("设置已保存", "ok")
        return redirect(url_for("settings"))
    return render_template("settings.html", settings=settings,
                           panel_username=panel_username())


# ---------------------------------------------------------------- 后台自动同步（设置里可关）
def _auto_sync_loop():
    while True:
        time.sleep(60)
        try:
            if not load_settings().get("autoSyncEnabled"):
                continue
            for tenancy in load_config()["tenancies"]:
                sync_instances_for(tenancy, [tenancy.get("region") or "ap-singapore-1"])
        except Exception as e:
            print(f"[auto-sync] {e}", flush=True)


if __name__ == "__main__":
    conf = load_conf()
    port = int(os.environ.get("PORT", conf.get("port", DEFAULT_SETTINGS["port"])))
    threading.Thread(target=_auto_sync_loop, daemon=True).start()
    app.run(host="0.0.0.0", port=port, threaded=True)
