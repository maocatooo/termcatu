#!/bin/sh
# TERMCATU Agent macOS 安装脚本：注册为用户级 launchd 服务（登录后自动启动、崩溃自动重启）。
#
# 用法:
#   sh install-macos.sh <Worker地址> [显示名称] [固定连接码]
#
# 例:
#   sh install-macos.sh
#   sh install-macos.sh https://term.catu.cc 我的Mac
#
# 说明:
#   - 不传连接码时，每次启动都会生成新连接码，用 `cat ~/.termcatu/code` 查看。
#   - 日志: ~/Library/Logs/agent.log
#   - 卸载: launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/agent.plist && rm -f ~/Library/LaunchAgents/agent.plist
set -eu

SERVER="${1:-${TERMCATU_SERVER:-https://term.catu.cc}}"
NAME="${2:-${TERMCATU_NAME:-$(hostname -s)}}"
CODE="${3:-${TERMCATU_CODE:-}}"

if [ -z "$SERVER" ]; then
  echo "用法: sh install-macos.sh [Worker地址，默认 https://term.catu.cc] [显示名称] [固定连接码]" >&2
  exit 1
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
AGENT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
NODE_BIN=$(command -v node || true)
if [ -z "$NODE_BIN" ]; then
  echo "找不到 node，请先安装 Node.js 18+。" >&2
  exit 1
fi

if [ ! -d "$AGENT_DIR/node_modules/ws" ]; then
  echo "正在安装 agent 依赖 (npm install --omit=dev)…"
  (cd "$AGENT_DIR" && npm install --omit=dev --no-audit --no-fund)
fi

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'
}

LABEL="agent"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
CODE_FILE="$HOME/.termcatu/code"
LOG_FILE="$HOME/Library/Logs/agent.log"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/.termcatu" "$HOME/Library/Logs"

{
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$NODE_BIN")</string>
    <string>$(xml_escape "$AGENT_DIR/agent.js")</string>
    <string>--server</string>
    <string>$(xml_escape "$SERVER")</string>
    <string>--name</string>
    <string>$(xml_escape "$NAME")</string>
EOF
  if [ -n "$CODE" ]; then
    printf '    <string>--code</string>\n    <string>%s</string>\n' "$(xml_escape "$CODE")"
  fi
  cat <<EOF
    <string>--code-file</string>
    <string>$(xml_escape "$CODE_FILE")</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$(xml_escape "$AGENT_DIR")</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$LOG_FILE")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$LOG_FILE")</string>
</dict>
</plist>
EOF
} > "$PLIST"

chmod 600 "$PLIST"
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl enable "gui/$(id -u)/$LABEL" 2>/dev/null || true

i=0
while [ $i -lt 20 ] && [ ! -s "$CODE_FILE" ]; do
  sleep 0.3
  i=$((i + 1))
done

echo
if [ -s "$CODE_FILE" ]; then
  echo "安装完成，连接码: $(cat "$CODE_FILE")"
else
  echo "服务已启动，但还没读到连接码，请查看日志: tail -n 50 $LOG_FILE"
fi
echo "查看日志: tail -f $LOG_FILE"
echo "查看连接码: cat $CODE_FILE"
