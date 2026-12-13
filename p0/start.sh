#!/usr/bin/env bash
# 班级呼叫器 P0 —— 服务器启动脚本(macOS / Linux)
cd "$(dirname "$0")" || exit 1

export PORT="${PORT:-8080}"
export BREAKS="${BREAKS:-09:30-09:40;10:30-10:40;14:20-14:30;15:20-15:30}"
export SHOW_TIMEOUT_MS="${SHOW_TIMEOUT_MS:-90000}"
export RETRY_GAP_MS="${RETRY_GAP_MS:-300000}"
export MAX_RETRY="${MAX_RETRY:-3}"

command -v node >/dev/null 2>&1 || {
  echo "未找到 node,请先安装 Node.js 18 或以上版本"
  exit 1
}

echo "课间时段: $BREAKS"
exec node server.js
