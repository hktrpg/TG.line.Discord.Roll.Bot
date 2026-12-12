#!/usr/bin/env bash
set -euo pipefail
# Load functions only. Simulate historical application logs as well as fresh redacted events.
source <(sed '/^if \[ "\${1:-}" = "--show" \]; then/,$d' scripts/check-qrcode.sh)
TOPIC=fixture
curl() { printf 'notification %s\n' "$*"; }
output=$(handle_line '[Whatsapp] PAIRING CODE ABCD-EFGH'
    handle_line '[Whatsapp] PAIRING CODE IJKL-MNOP'
    handle_line '[WhatsApp] Client disconnected: LOGOUT'
    handle_line '[Whatsapp] PAIRING CODE available')
[[ "$output" == *'pairing code available'* ]]
[[ "$output" != *ABCD* && "$output" != *IJKL* ]]
echo "Pairing notifications contain status only"
