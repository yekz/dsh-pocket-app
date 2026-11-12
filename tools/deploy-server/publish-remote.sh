#!/bin/bash
# 在 ECS 上以 www 用户跑（macOS 端 tools/publish-update.mjs 会 scp 好文件再调它）
set -euo pipefail
ROOT=/www/wwwroot/dsh-pocket
sudo /usr/local/bin/dsh-pocket-deploy-nginx
echo "已 reload nginx；当前文件："
ls -lh "$ROOT/public"
