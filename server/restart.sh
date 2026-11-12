#!/usr/bin/env bash
# 重启中转进程（服务器上直接执行，不需要 root）。
# 为什么要单独一个脚本：`ssh host 'pkill -f server/relay.mjs; start.sh &'` 会把自己也杀掉
# ——ssh 那条命令的 cmdline 里就含 `server/relay.mjs`，pkill -f 一并命中，后面的启动语句
# 从此不会执行（表现为「重启中转后隧道再也不回来」）。这里用锚定整行 + 独立起进程。
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1
pkill -f '^/usr/bin/node server/relay\.mjs$' 2>/dev/null
for _ in 1 2 3 4 5 6 7 8 9 10; do
  pgrep -f '^/usr/bin/node server/relay\.mjs$' >/dev/null 2>&1 || break
  sleep 0.3
done
setsid /bin/bash "$DIR/start.sh" >>"$DIR/relay.log" 2>&1 </dev/null &
sleep 1
pgrep -af '^/usr/bin/node server/relay\.mjs$' || echo "重启失败，看 relay.log" >&2
