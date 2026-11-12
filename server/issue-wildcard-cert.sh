#!/bin/bash
# 给设备子域签一张通配证书：*.dsh-pocket.chonghuo.vip
#
# 为什么要 root：证书签发工具 acme.sh 装在 /root/.acme.sh（www 用户无权执行，
# 也没有 sudo 权限），签完要写 /etc/nginx/ssl（root 600）。
#
# 用法（在服务器上，root）：
#   bash /www/wwwroot/dsh-pocket/relay/issue-wildcard-cert.sh
#
# 前提：/root/.acme.sh 里已经有阿里云 DNS API 凭据（现有 *.chonghuo.vip 就是
# 用它自动续期的）。签完 cert 落在 /etc/nginx/ssl/dsh-pocket.chonghuo.vip/。
set -euo pipefail

DOMAIN="${DOMAIN:-dsh-pocket.chonghuo.vip}"
ACME="${ACME:-/root/.acme.sh/acme.sh}"
OUT_DIR="/etc/nginx/ssl/${DOMAIN}"

[ -x "$ACME" ] || { echo "找不到 acme.sh：$ACME"; exit 1; }

echo "[1/3] 签发 *.${DOMAIN}（DNS-01，泛域名必须用 dns_ali）"
"$ACME" --issue --dns dns_ali -d "*.${DOMAIN}" -d "${DOMAIN}" --keylength ec-256

echo "[2/3] 安装到 ${OUT_DIR}"
install -d -m 700 "$OUT_DIR"
"$ACME" --install-cert -d "*.${DOMAIN}" --ecc \
  --key-file "${OUT_DIR}/key.pem" \
  --fullchain-file "${OUT_DIR}/fullchain.pem" \
  --reloadcmd "systemctl reload nginx"
chmod 600 "${OUT_DIR}"/*.pem

echo "[3/3] 完成"
openssl x509 -in "${OUT_DIR}/fullchain.pem" -noout -subject -enddate -ext subjectAltName
echo
echo "接下来（不需要 root）："
echo "  1) nginx 站点改用这张证书 + server_name 加 *.${DOMAIN}"
echo "  2) relay.env 里 RELAY_DEVICE_DOMAIN=${DOMAIN}"
echo "  3) bash /www/wwwroot/dsh-pocket/relay/restart.sh"
