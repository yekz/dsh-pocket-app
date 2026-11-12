#!/usr/bin/env bash
# 从 Mac 一键把自建中转部署到服务器（传代码 + 远端执行 setup.sh）
#
# 用法：
#   ./tools/deploy-relay.sh                       # 默认 www@8.137.20.100
#   ./tools/deploy-relay.sh --key ~/chonghuo.pem  # 指定私钥
#   ./tools/deploy-relay.sh --host root@1.2.3.4 --run
#
# 不传 --run 时只上传并打印远端要执行的命令（有些服务器 www 用户没有 sudo，
# 需要在宝塔终端/root shell 里手动跑一次）。

set -euo pipefail

HOST="www@8.137.20.100"
KEY=""
REMOTE_DIR="~/dsh-pocket-deploy"
RUN=0

while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST="$2"; shift 2 ;;
    --key)  KEY="$2"; shift 2 ;;
    --dir)  REMOTE_DIR="$2"; shift 2 ;;
    --run)  RUN=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "未知参数 $1"; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SSH_OPTS=(-o StrictHostKeyChecking=accept-new)
[ -n "$KEY" ] && SSH_OPTS+=(-i "$KEY")

echo "== 上传 server/ 与 lib/relay-protocol.mjs → ${HOST}:${REMOTE_DIR}/"
rsync -av --relative \
  "${SSH_OPTS[@]}" \
  lib/relay-protocol.mjs server/ \
  "${HOST}:${REMOTE_DIR}/"

if [ "$RUN" = "1" ]; then
  echo "== 远端执行 setup.sh（需要 root）"
  ssh -t "${SSH_OPTS[@]}" "$HOST" "sudo bash ${REMOTE_DIR}/server/setup.sh"
else
  cat <<EOF

== 上传完成。接着在服务器上（root / 宝塔终端）执行：

   sudo bash ${REMOTE_DIR}/server/setup.sh

脚本会：装依赖 → 生成密钥（已存在则复用）→ 写 systemd 与 nginx →
重启并自检，最后把「中转地址 + 密钥」打印出来，粘到 dsh-pocket 设置页即可。
EOF
fi
