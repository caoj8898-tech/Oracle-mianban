#!/usr/bin/env bash
# 独立面板一键安装（在 VPS 上运行本脚本即可）
#
#   git clone https://github.com/caoj8898-tech/Oracle-mianban.git
#   cd Oracle-mianban
#   bash panel/install.sh
#
# 脚本会自动：建 Python venv → 装依赖 → 装 systemd 服务并启动。
# 唯一需要你做的事：装完打开 http://服务器IP:5887/ 设置一次面板登录密码，
# 再在「租户管理」里填 OCI 凭据（或直接编辑 standalone/config.json）。
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Oracle 独立面板一键安装"

# 1) Python
if ! command -v python3 >/dev/null 2>&1; then
  echo "错误：找不到 python3，请先安装 Python 3.9+。" >&2
  exit 1
fi
python3 -c "import venv" 2>/dev/null || {
  echo "正在安装 python3-venv…"
  (apt-get update -qq && apt-get install -y -qq python3-venv) || \
  (dnf install -y -q python3-venv 2>/dev/null || yum install -y -q python3-venv)
}

# 2) venv + 依赖
if [ ! -d panel/venv ]; then
  python3 -m venv panel/venv
fi
./panel/venv/bin/pip install -q --upgrade pip
./panel/venv/bin/pip install -q -r panel/requirements.txt

# 3) 配置文件：不存在才从模板生成，绝不覆盖已有配置
if [ ! -f standalone/config.json ]; then
  cp standalone/config.example.json standalone/config.json
  chmod 600 standalone/config.json || true
  echo ""
  echo "==> 已生成 standalone/config.json（模板），稍后在面板里填凭据即可。"
fi

# 4) systemd 服务（开机自启、异常自动重启）
if command -v systemctl >/dev/null 2>&1; then
  sed "s|/opt/oracle-mianban|$(pwd)|g" panel/oracle-panel.service \
    > /etc/systemd/system/oracle-panel.service
  systemctl daemon-reload
  systemctl enable --now oracle-panel
  echo ""
  echo "==> 安装完成。打开 http://$(hostname -I 2>/dev/null | awk '{print $1}'):5887/ 设置面板密码。"
  echo "    查看日志： journalctl -u oracle-panel -f"
  echo "    重启服务： systemctl restart oracle-panel"
else
  echo ""
  echo "==> 依赖装好了（没有 systemd，手动启动）："
  echo "    ./panel/venv/bin/python panel/app.py"
fi
