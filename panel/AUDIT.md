# 后门审计记录（2026-11-30）

用户授权：可以复用 java_oci_manage 的代码，前提是不要留后门。
本文件记录审计的依据、结论和实际复用情况。

## 1. java_oci_manage：仓库里根本没有源代码，无可复制

- 检查：`caoj8898-tech/java_oci_manage`（fork）与上游
  `semicons/java_oci_manage` 的 GitHub 文件树（2026-11-30 实测），
  两个仓库都只有 35 个文件：`README.md`、`md/` 下的十几篇中文/英文
  教程、`screenshots/` 下 5 张界面截图、两张图片。**没有任何 Java
  源码、前端代码或可执行文件**，程序本体只通过 Releases
  （最新 v10.8.1）以编译好的包分发。
- 结论：不存在可以“照抄”的面板/创建实例代码，也就不存在从它引入
  后门代码的途径。本独立面板**没有复制它的任何代码**。
- 实际复用的只有它公开文档和截图里写明的界面与行为（功能设计借鉴，
  代码全部是本仓库原创）：
  - 界面：左侧导航（概览 / 创建实例 / 开机任务 / 实例管理 /
    租户管理 / 网络管理 / 运维中心 / 系统设置）、登录页、
    创建实例分块表单（基础配置 / 系统配置 / 网络与安全 / 高级选项）、
    快捷开机预设、开始创建前的二次确认汇总。
  - 行为：重试间隔在延迟区间（默认 20–50 秒）内随机取；容量不足
    （Out of host capacity）自动换可用区重试；配额不足直接停并明说
    重试没用；SSH 公钥和 Root 密码至少选一个；支持用现有启动盘开机；
    公网 IP 可关（关了只有内网 IP）。
  - 刻意没有移植的：Telegram 机器人与通知、试用期强开 ARM
    （文档自标“高危功能，风险自担”）、多客户端并行开、多云
    （Azure / SolusVM）、DNS 管理、对象存储、Web SSH。
    这些要么不在本面板的 Oracle 目标内，要么有风险，全部不做。

## 2. oracle-panel：源码已通读审计，未发现后门

- 检查：`caoj8898-tech/oracle-panel` 的 `app.py`（1490 行）、
  `snipe.sh`（572 行）、`install.sh`（154 行）全文文本扫描
  （2026-11-30）。
- 结果：
  - 对外请求：只有它自己的安装地址
    （`raw.githubusercontent.com/chainfix/oracle-panel`，上游 fork
    留下的地址，非本仓库引用）和本地 `127.0.0.1` 面板地址；
    `snipe.sh` 里没有任何 curl / wget / http 请求，只调 `oci` CLI。
  - 无 Telegram / webhook / 上报 / 遥测相关代码；无硬编码令牌、
    密码、API 密钥；`subprocess` 只用来跑它自己的 `snipe.sh`
   （stdin 为 DEVNULL）。
  - 凭据处理：面板密码 SHA256 存 `panel.conf`（600）；任务凭据文件
    600；账号凭证主要放浏览器 localStorage，服务端只在内存中使用。
- 本面板借鉴了它的设计（Flask 单文件面板、44+ 区域下拉、实时镜像
  列表、密码登录走 cloud-init、一键换 IP、全区域扫描、首次设置密码），
  代码是按本仓库的 `standalone/config.json` 数据格式重写的，
  **没有复制它的代码**。

## 3. 本仓库自己的代码

- `panel/app.py`：Flask 面板，只对外调用 `*.oraclecloud.com`
  的 OCI API（通过官方 `oci` SDK）和本地的 `standalone/executor.mjs`；
  除此之外不向任何外部地址发请求，不收集、不上报任何数据。
- `standalone/executor.mjs`：零依赖 Node 脚本，只调用
  `*.oraclecloud.com` 的 OCI API；不执行 shell、不下载、不上报。
- 凭据只保存在服务端的 `standalone/config.json`（600）和面板的
  `panel.conf`（600），接口不回传私钥明文与 SSH 密码；
  `config.json`、`.env`、`*.pem`、`panel.conf`、`settings.json`、
  `instances.json` 均已被 `.gitignore` 排除。
- 仓库里没有任何真实 OCID、真实私钥、真实令牌；示例文件里只有
  中文占位符。

## 4. 使用者自己要守的底线

- 不要把 5887 端口直接暴露到公网，或在前面加防火墙/反代鉴权；
  面板登录密码不要与别处复用。
- `standalone/config.json` 只在你自己的服务器上填，永远不要发给
  别人、不要提交到仓库、不要贴到聊天记录里。
