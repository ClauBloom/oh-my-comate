#!/bin/bash
# Open the bundled installer relative to this file, including paths with spaces.
set -euo pipefail
unset CDPATH
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
dir="$(cd "$(dirname "$0")" && pwd -P)"
[[ -f "$dir/payload/manager.sh" ]] || {
    echo '缺少 payload 目录，请先完整解压 ZIP 文件。' >&2
    exit 1
}
exec /bin/bash "$dir/payload/manager.sh" install "$@"
