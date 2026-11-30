# 独立抢机执行器（standalone）

脱离面板也能独立运行的 Oracle 自动抢机执行器，和面板内置执行器是同一套逻辑：
每分钟检查一次到期任务 → 用租户的 API 私钥签名 → 直接调用 OCI Compute API
创建实例 → 容量不足/限流自动按间隔重试 → 每次结果写日志。

## VPS 版（Node.js，零依赖）

```bash
cp config.example.json config.json   # 填入你自己的值，勿提交到 GitHub
node executor.mjs                    # 需要 Node.js 20+
```

或用仓库根目录的一键脚本（自动装 Docker 并启动）：`bash deploy/install.sh`
或注册为 systemd 服务：`deploy/oracle-executor.service`。

- `state.json`：每个任务的尝试次数、下次尝试时间、状态（自动生成）
- `logs.jsonl`：每次尝试一行的结构化日志（自动生成）

## Cloudflare Workers 版

见 `worker/`：`wrangler secret put CONFIG_JSON` 存入配置（不要写进代码），
`wrangler deploy` 发布，Cron 每分钟唤醒执行。

## 配置字段

与面板「租户管理 / 开机任务」一一对应，见 `config.example.json` 里的占位符：
`userOcid`、`tenancyOcid`、`fingerprint`、`privateKeyPem`、`subnetOcid`、
`sshPublicKey`、`imageOcid`（或用 `osImage` 名称自动匹配）等。
