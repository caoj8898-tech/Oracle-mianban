#!/usr/bin/env bash
# 一键部署独立抢机执行器（在 VPS 上运行本脚本即可，不用手动配环境）
#
#   git clone https://github.com/caoj8898-tech/Oracle-mianban.git
#   cd Oracle-mianban
#   bash deploy/install.sh
#
# 脚本会自动：检查/安装 Docker → 准备配置文件 → 构建并启动服务。
# 唯一需要你做的事：按提示编辑 standalone/config.json，
# 填入你自己的 OCI 凭据（或先在面板里用着，之后再迁过来）。
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Oracle 抢机执行器一键部署"

# 1) Docker：没有就自动安装
if ! command -v docker >/dev/null 2>&1; then
  echo "==> 未检测到 Docker，正在自动安装…"
  curl -fsSL https://get.docker.com | sh
fi
if docker compose version >/dev/null 2>&1; then
  COMPOSE="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE="docker-compose"
else
  echo "错误：找不到 docker compose，请先安装 Docker Compose。" >&2
  exit 1
fi

# 2) 配置文件：不存在才从模板生成，绝不覆盖已有配置
if [ ! -f standalone/config.json ]; then
  cp standalone/config.example.json standalone/config.json
  chmod 600 standalone/config.json || true
  echo ""
  echo "==> 已生成 standalone/config.json（模板）"
  echo "    请先编辑它，填入你的 User OCID / Tenancy OCID / 指纹 /"
  echo "    API 私钥 / 子网 OCID / SSH 公钥，再重新运行本脚本。"
  echo "    （config.json 已被 .gitignore 排除，不会进仓库。）"
  exit 0
fi
if grep -q "替换为你的" standalone/config.json; then
  echo "==> 提醒：standalone/config.json 里还有未替换的占位符，"
  echo "    执行器会如实报错并记录日志；填好真实值后执行："
  echo "    $COMPOSE up -d --build"
fi
[ -f .env ] || cp .env.example .env

# 3) 构建并启动（开机自启、异常自动重启由 compose 的 restart 策略保证）
echo "==> 构建并启动执行器…"
$COMPOSE up -d --build

echo ""
echo "==> 部署完成。常用命令："
echo "    查看日志： $COMPOSE logs -f executor"
echo "    重启服务： $COMPOSE restart executor"
echo "    停止服务： $COMPOSE down"
echo "    抢机记录也会追加到 standalone/logs.jsonl"
