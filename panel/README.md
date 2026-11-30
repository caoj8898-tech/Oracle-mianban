# Oracle-mianban 独立面板（Flask 版）

完全脱离 Muse 运行的 Oracle 帐户实例管理面板，界面仿 java_oci_manage
（R-Bot / R-Cloud-SSH）：左侧导航 + 顶部云厂商标签 + 登录页 +
创建实例分块表单 + 快捷开机预设。Muse 里的旧面板已被本独立面板取代
（VPS 上用），功能一样，数据共用同一份 `standalone/config.json`。

## 在 VPS 上一键安装

```bash
git clone https://github.com/caoj8898-tech/Oracle-mianban.git
cd Oracle-mianban
bash panel/install.sh
```

脚本自动做完：建 Python venv → 装依赖（Flask + OCI SDK）→
装 systemd 服务 `oracle-panel` 并启动。装完打开：

```
http://你的服务器IP:5887/
```

首次打开先设置面板登录密码（至少 8 位，SHA256 存 `panel/panel.conf`，
权限 600）。设完即登录。之后打开面板走正常登录。登录用户名默认
`Boss J`，在「系统设置 → 登录账号」里可改用户名和密码（新密码两项
都留空表示不改密码）。

## 手动运行（不用 systemd）

```bash
python3 -m venv panel/venv
./panel/venv/bin/pip install -r panel/requirements.txt
./panel/venv/bin/python panel/app.py   # 默认监听 0.0.0.0:5887
```

改端口：`PORT=5888 ./panel/venv/bin/python panel/app.py`，
或改 `panel/panel.conf` 里的 `port=`。

## 功能

- **概览**：租户 / 运行实例 / 运行任务 / 创建成功四张统计卡 +
  近 30 分钟日志趋势（来自本地任务与同步记录）。
- **创建实例**：快捷开机预设（ARM 免费 4C24G 等，一点自动填）；
  基础配置（机型 / OCPU / 内存）、系统配置（点「获取镜像列表」从 OCI
  实时拉细分版本，留空自动用最新 Ubuntu；也可填启动盘 OCID 用现有
  启动盘开机）、网络与安全（公网 IP 可关、IPv6 / 传输加密、SSH 公钥）、
  高级选项（重试间隔在最小～最大延迟之间随机取，默认 20–50 秒）；
  登录方式可选密钥登录或密码登录（cloud-init 自动设置 opc/ubuntu 密码）；
  SSH 公钥和密码至少选一个，两个都不给会被拦下；点「开始创建」前会
  弹窗核对规格再提交。
- **开机任务**：44+ 商业区域下拉（按 OCI SDK 列表）；提交后执行器
  每分钟自动抢机，容量不足自动换可用区、按间隔重试，**配额不足直接停**
  （重试也没用，会明说）；「立即抢一次」
  触发一次 `executor --once`；尝试次数、状态、最后结果实时可见。
- **租户管理**：多账号；粘贴 OCI 配置文件一键导入；检测连接真实调
  一次 OCI 接口；「扫描全部区域」一次同步该账号所有已订阅区域的实例。
- **实例管理**：状态每分钟自动同步（设置里可关）；启动 / 停止 /
  重启 / 终止直接操作云端实例；「换 IP」删旧临时公网 IP、分配新 IP，
  实例不重启。
- **网络管理**：一键自动建网（复用或创建 VCN、公网子网、NSG 放行
  22/80/443），子网 OCID 自动回填租户。
- **运维中心**：全部操作与每次创建结果自动记日志（面板与抢机执行器共用
  `standalone/logs.jsonl`），可按级别筛选、关键词搜索、每 10 秒自动刷新
  （可关）、一键下载日志；「立即抢一次」的执行器原始输出也直接显示在
  本页下方。日志显示与下载前会脱敏：OCID、私钥内容、密码键值一律隐藏，
  不用再上服务器跑 `journalctl` 看日志。
- **系统设置**：默认区域、机型、重试间隔、自动同步、换区重试开关。

## 数据与凭据

- 租户与任务存在 `standalone/config.json`，与独立抢机执行器
  （`standalone/executor.mjs`，每分钟抢机）共用同一份文件——
  面板里建的任务，执行器自动接着抢；执行器的尝试结果写
  `standalone/state.json` / `standalone/logs.jsonl`，面板直接读它们。
- API 私钥只保存在服务端 `config.json`（权限 600），接口不回传明文，
  `config.json`、`.env`、`*.pem`、面板的 `panel.conf` / `settings.json` /
  `instances.json` 都已被 `.gitignore` 排除，**不要提交到仓库**。
- 面板登录密码错误 5 次会怎样？本版不做锁定——请不要把 5887 端口
  直接暴露到公网，或在前面加一层防火墙 / 反代鉴权。

## 后门审计

见 `panel/AUDIT.md`：java_oci_manage 的仓库里只有文档和截图、没有
源代码可抄（程序本体只发编译包），本面板没有复制它的任何代码，只
按它公开文档里的界面与抢机行为重写；oracle-panel 的源码已全文通读，
无远程回调、无上报、无硬编码令牌、无后门账号。本仓库代码只调用
`*.oraclecloud.com` 的 OCI API，不向任何其他外部地址发请求。
