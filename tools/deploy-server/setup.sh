#!/bin/bash
# 在 ECS 上以 root 跑一次：给 dsh-pocket 建独立项目目录 + 独立 vhost + 一个免密部署钩子。
# 之后日常发布只用 www 用户执行 `sudo dsh-pocket-deploy-nginx`，不需要 root。
#
#   sudo bash setup.sh
set -euo pipefail

ROOT=/www/wwwroot/dsh-pocket
HOOK=/usr/local/bin/dsh-pocket-deploy-nginx

install -d -o www -g www -m 755 "$ROOT" "$ROOT/public" "$ROOT/deploy"
cp "$(dirname "$0")/nginx.conf" "$ROOT/deploy/nginx.conf"
chown www:www "$ROOT/deploy/nginx.conf"
cp "$(dirname "$0")/public-index.html" "$ROOT/public/index.html"
chown www:www "$ROOT/public/index.html"

# 部署钩子：只允许把本项目的 conf 拷过去并 reload，不接受任何参数
cat > "$HOOK" <<'HOOKEOF'
#!/bin/bash
set -euo pipefail
cp /www/wwwroot/dsh-pocket/deploy/nginx.conf /etc/nginx/conf.d/dsh-pocket.conf
nginx -t
systemctl reload nginx
HOOKEOF
chmod 755 "$HOOK"
chown root:root "$HOOK"

# 给 www 免密执行这一个脚本
cat > /etc/sudoers.d/dsh-pocket <<'SUDOEOF'
www ALL=(root) NOPASSWD: /usr/local/bin/dsh-pocket-deploy-nginx
SUDOEOF
chmod 440 /etc/sudoers.d/dsh-pocket

"$HOOK"
echo "完成：https://dsh-pocket.chonghuo.vip/ 已指向 $ROOT/public"
