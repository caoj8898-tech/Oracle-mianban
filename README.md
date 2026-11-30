# Oracle-mianban · Oracle 帐户实例管理 + 自动抢机

一个能直接连 Oracle Cloud（OCI）API 的管理面板：管多个 Oracle 账号（租户），
建好开机任务之后，剩下的事软件自己干——每分钟自动去 Oracle 抢机器、
容量不足自动换可用区、按间隔自动重试、抢到自动生成实例记录、
每一次尝试的结果自动写日志。人只负责录入参数，不用守着电脑，
手机关机也不影响，iOS / Windows 用浏览器打开面板就能用。

仓库地址：https://github.com/caoj8898-tech/Oracle-mianban

## 面板怎么用（就这几步）

1. **租户管理** → 添加租户：填 User OCID、Tenancy OCID、API 密钥指纹、
   API 私钥 PEM、SSH 公钥。也可以点「导入配置」，把 OCI 配置文件和私钥
   粘贴进来自动解析。一个面板可以加多个账号。
2. 点 **检测连接**，面板会真实调用一次 Oracle 接口验证凭据对不对。
3. **网络管理** → 一键自动建网：自动复用或创建 VCN、公网子网、
   NSG（放行 22/80/443），子网 OCID 自动回填到租户，不用手抄。
4. **开机任务** → 新建任务：区域从 Oracle 全部商业区域列表里选；
   规格有点预设一键填（ARM 免费 4C24G 等）；镜像点「获取镜像列表」
   从 Oracle 实时拉细分版本来选，留空就自动用最新 Ubuntu；
   登录方式选密钥登录或密码登录（密码由 cloud-init 开机时自动设置）。
5. 之后全自动：执行器每分钟推进到期任务，没容量自动重试、
   同一次尝试里自动换可用区，成功自动生成实例记录。
   想马上试一次，点任务上的「立即抢一次」。
6. **实例管理**：状态和公网 IP 每分钟自动同步；启动 / 停止 / 重启 /
   终止直接操作云端实例；「换 IP」一键换公网 IP（实例不重启）。
   租户里点「扫描全部区域」可一次同步该账号所有已订阅区域的实例。
   所有操作和创建结果在 **运维中心** 看日志，可按级别筛选。
   默认区域、机型、重试间隔、自动同步等在 **系统设置** 集中管理。

## 独立面板（Flask 版，不依赖 Muse）

仓库里除了 Muse 面板，还有一套**完全独立的面板**（`panel/`），界面仿
java_oci_manage（R-Bot）：左侧导航、登录页、创建实例分块表单、快捷开机
预设。装在自己服务器上，浏览器直接打开就能用，不用进 Muse。
Muse 里的旧面板已被本独立面板取代（VPS 上用）。

```bash
git clone https://github.com/caoj8898-tech/Oracle-mianban.git
cd Oracle-mianban
bash panel/install.sh        # 一键安装并启动，默认端口 5887
```

装完打开 `http://你的服务器IP:5887/`，首次设置一次面板登录密码，
再在「租户管理」里填 OCI 凭据即可。详细说明见 `panel/README.md`。
独立面板与抢机执行器共用同一份 `standalone/config.json`：
面板里建的任务，执行器自动接着抢。

## 部署：不用看长说明，一条命令

仓库里除了面板源码，还带了一个**脱离面板独立运行**的抢机执行器
（`standalone/`），就是给部署到自己服务器用的。在 VPS 上：

```bash
git clone https://github.com/caoj8898-tech/Oracle-mianban.git
cd Oracle-mianban
bash deploy/install.sh
```

脚本自动做完这些事：

- 没有 Docker 就自动安装 Docker；
- 第一次运行会生成 `standalone/config.json` 配置文件并停下来提示你填；
- 填好后再跑一次同一条命令，就会自动构建并启动服务，开机自启、异常自动重启。

**唯一需要你手动的一步**：编辑 `standalone/config.json`，填入你自己的
OCI 凭据（从 `standalone/config.example.json` 复制的模板，字段和面板里一一对应）。
这个文件已被 `.gitignore` 排除，不会进仓库，放心填。

常用命令：

```bash
docker compose logs -f executor   # 看抢机日志
docker compose restart executor   # 重启
docker compose down               # 停止
```

### 不用 Docker 的方式

装 Node.js 20+，填好 `standalone/config.json` 后直接运行：

```bash
node standalone/executor.mjs
```

长期运行可以用仓库里的 systemd 服务文件 `deploy/oracle-executor.service`
（先把里面的路径改成你克隆仓库的实际路径）。

### Cloudflare Workers 版

见 `standalone/worker/`：执行器逻辑一样，靠 Cron 每分钟唤醒。
配置不要写进代码，用 `wrangler secret put CONFIG_JSON` 存入
（内容和 `config.example.json` 同结构），再 `wrangler deploy` 发布。
步骤写在 `standalone/worker/wrangler.toml` 的注释里。

## 仓库结构

```
.
├── panel/             # 独立面板（Flask，不依赖 Muse，VPS 上用）
│   ├── app.py              # 面板后端（登录/租户/任务/实例/网络/日志/设置）
│   ├── templates/          # 页面（R-Bot 式左侧导航 + 创建实例分块表单）
│   ├── static/style.css
│   ├── requirements.txt    # Flask + OCI SDK
│   ├── install.sh          # 一键安装（venv + 依赖 + systemd）
│   └── oracle-panel.service
├── client/            # Muse 面板前端（React，仅 Muse 内运行，已被 panel/ 取代）
├── server/            # Muse 面板服务端（动作 + OCI 签名调用 + 执行器逻辑）
├── drizzle/           # 数据库迁移
├── standalone/        # 脱离面板独立运行的抢机执行器
│   ├── executor.mjs        # VPS 版（Node.js 20+，零依赖）
│   ├── config.example.json # 配置模板（占位符，无真实密钥）
│   └── worker/             # Cloudflare Workers 版（Cron 每分钟唤醒）
├── deploy/
│   ├── install.sh              # 一键部署脚本（自动装 Docker 并启动）
│   └── oracle-executor.service # systemd 服务文件（不用 Docker 时）
├── Dockerfile
├── docker-compose.yml      # 一键启动独立执行器
├── .env.example            # 环境变量模板（只有占位符）
└── space.json              # 面板运行配置
```

## 安全说明

- API 私钥只保存在服务端数据库 / 你自己的 `config.json`（权限 600），
  不会出现在页面列表、日志或仓库里。
- `config.json`、`.env`、`*.pem` 都已被 `.gitignore` 排除，
  **不要把真实密钥提交到仓库**。
- 每次 OCI 请求使用 HTTP Signature v1（RSA-SHA256）签名，
  keyId 为 `tenancyOcid/userOcid/fingerprint`。

## 功能参考来源（只借鉴功能设计，没有复制代码）

界面与功能借鉴了 oci-start（多区域 / 多账号管理）、oracle-panel
（镜像细分版本、密码登录、一键换 IP、全区域扫描）与 java_oci_manage
（自动化执行器）的长处，界面保持简洁：参数由人录入，其余全部自动。
