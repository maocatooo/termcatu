#!/bin/sh
# TERMCATU Agent Linux 安装脚本：把 agent 注册为 systemd 服务（开机自启、崩溃自动重启）。
#
# 用法:
#   sudo sh install-linux.sh <Worker地址> [显示名称] [固定连接码] [运行用户]
#
# 例:
#   sudo sh install-linux.sh
#   sudo sh install-linux.sh https://term.catu.cc 我的服务器
#   sudo sh install-linux.sh https://term.catu.cc 我的服务器 ABCD-EFGH-JKLM
#   sudo sh install-linux.sh https://term.catu.cc 我的服务器 "" agentuser
#
# 说明:
#   - 不传连接码时，每次启动都会生成新连接码，用下面命令查看：
#       cat /run/agent/code        （或 journalctl -u agent -n 30）
#   - 传入固定连接码时，该码会写入 /etc/agent.env（仅 root 可读），重启后不变。
#   - 卸载: systemctl disable --now agent && rm -f /etc/systemd/system/agent.service /etc/agent.env && systemctl daemon-reload
set -eu

SERVER="${1:-${TERMCATU_SERVER:-https://term.catu.cc}}"
NAME="${2:-${TERMCATU_NAME:-$(hostname)}}"
CODE="${3:-${TERMCATU_CODE:-}}"
RUN_USER="${4:-${TERMCATU_USER:-}}"

if [ -z "$SERVER" ]; then
  echo "用法: sudo sh install-linux.sh [Worker地址，默认 https://term.catu.cc] [显示名称] [固定连接码] [运行用户]" >&2
  exit 1
fi

if [ "$(id -u)" != "0" ]; then
  echo "请用 root 运行：sudo sh $0 $*" >&2
  exit 1
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
AGENT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

NODE_BIN=$(command -v node || true)
if [ -z "$NODE_BIN" ]; then
  echo "找不到 node，请先安装 Node.js 18+，并确保 node 在 root 的 PATH 中。" >&2
  exit 1
fi
NODE_BIN=$(CDPATH= cd -- "$(dirname -- "$NODE_BIN")" && pwd)/$(basename -- "$NODE_BIN")

if [ ! -f "$AGENT_DIR/agent.js" ]; then
  echo "找不到 $AGENT_DIR/agent.js，请确认脚本位于 agent/deploy 目录内。" >&2
  exit 1
fi

if [ ! -d "$AGENT_DIR/node_modules/ws" ]; then
  echo "正在安装 agent 依赖 (npm install --omit=dev)…"
  (cd "$AGENT_DIR" && npm install --omit=dev --no-audit --no-fund) || {
    echo "依赖安装失败，请手动在 $AGENT_DIR 执行: npm install --omit=dev" >&2
    exit 1
  }
fi

if [ -n "$RUN_USER" ] && ! id "$RUN_USER" >/dev/null 2>&1; then
  echo "运行用户 $RUN_USER 不存在" >&2
  exit 1
fi

# 环境变量文件仅 root 可读（其中可能含固定连接码）
{
  printf 'TERMCATU_SERVER=%s\n' "$SERVER"
  printf 'TERMCATU_NAME=%s\n' "$NAME"
  if [ -n "$CODE" ]; then printf 'TERMCATU_CODE=%s\n' "$CODE"; fi
} > /etc/agent.env
chmod 600 /etc/agent.env

UNIT=/etc/systemd/system/agent.service
{
  cat <<EOF
[Unit]
Description=TERMCATU Agent (Web 终端)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$AGENT_DIR
EnvironmentFile=/etc/agent.env
ExecStart=$NODE_BIN agent.js --code-file /run/agent/code
Restart=on-failure
RestartSec=3
RuntimeDirectory=agent
RuntimeDirectoryMode=0755
EOF
  if [ -n "$RUN_USER" ]; then
    printf 'User=%s\nGroup=%s\n' "$RUN_USER" "$(id -gn "$RUN_USER")"
  fi
  cat <<'EOF'

[Install]
WantedBy=multi-user.target
EOF
} > "$UNIT"
chmod 644 "$UNIT"

systemctl daemon-reload
systemctl enable agent.service >/dev/null 2>&1 || systemctl enable agent.service
systemctl restart agent.service

echo
echo "== systemd 状态 =="
systemctl --no-pager --lines=14 status agent.service || true

i=0
while [ $i -lt 20 ] && [ ! -s /run/agent/code ]; do
  sleep 0.3
  i=$((i + 1))
done

echo
if [ -s /run/agent/code ]; then
  echo "安装完成，连接码: $(cat /run/agent/code)"
else
  echo "服务已启动，但还没读到连接码，请查看日志: journalctl -u agent -n 50"
fi
echo "查看日志: journalctl -u agent -f"
echo "查看连接码: cat /run/agent/code"
