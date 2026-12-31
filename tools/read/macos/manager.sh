#!/bin/bash
# All writes are inside a per-user installation. Keep the editor profile separate.
set -euo pipefail
umask 077
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
unset CDPATH NODE_OPTIONS NODE_PATH NODE_COMPILE_CACHE ELECTRON_RUN_AS_NODE
unset COMATE_AGENT_HOME READ48_SDK IDEV_COMATE_AGENT_PATH
export READ64_BUNDLED_NODE=1
here="$(cd "$(dirname "$0")" && pwd -P)"
home="$(cd "${HOME:?缺少用户主目录}" && pwd -P)"
apps="$home/Applications"
target="$apps/Comate Read64"
profile="$home/Library/Application Support/iDev-Comate-Read64"
marker='oh-my-comate/read64/macos/1.0.0'
action="${1:-}"
option="${2:-}"

stop_read64() {
    echo "Read64  •  $*" >&2
    exit 1
}

check_read64_payload() {
    local source="$1"
    (cd "$source" && /usr/bin/shasum -a 256 --quiet -c files.sha256) ||
        stop_read64 '补丁包不完整，请重新获取并解压完整安装包。'
}

check_read64_app() {
    local root ext idev comate
    root="$IDEV_APP/Contents"
    ext="$root/Resources/app/extensions/baiducomate.comate"
    [[ -x "$root/MacOS/Electron" && -r "$ext/package.json" ]] ||
        stop_read64 "找不到带有内置 Comate 的 iDev。检查路径 $IDEV_APP"
    idev="$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$root/Info.plist")"
    comate="$(/usr/bin/plutil -extract version raw -o - "$ext/package.json")"
    echo "检测到 iDev ${idev}，Comate ${comate}。"
    # The supported revision is identified by the source hashes checked in build.sh --check,
    # so app updates that keep those files intact (iDev 4.6.2 and 4.6.3) stay compatible.
    [[ -d "$ext/dist/agent-daemon/comate-agent/node_modules/@comate/agent-sdk" ]] ||
        stop_read64 '未找到 Agent SDK，请检查 iDev 安装是否完整。'
}

check_read64_install() {
    [[ -d "$target" && ! -L "$target" && ! -L "$target/.read64" &&
        -f "$target/.read64/owner" && "$(<"$target/.read64/owner")" == "$marker" ]] ||
        stop_read64 "未识别安装目录，已保留全部文件。请检查 $target"
}

test_read64_engine() {
    local electron="$IDEV_APP/Contents/MacOS/Electron" out
    echo '正在用本地模拟回复检查 Read 权限、分页和续读…'
    ELECTRON_RUN_AS_NODE=1 "$electron" "$READ48_HOME/verify.mjs"
    out="$(ELECTRON_RUN_AS_NODE=1 "$electron" "$READ48_HOME/engine.mjs")"
    printf '%s\n' "$out" | /usr/bin/awk '
        /^\{"name":/ { count++ }
        /"name":"whole-file"/ && /"endLine":653,/ && /"offset":654/ && /"endLine":1000,/ { sample=1 }
        END { if (count != 8 || !sample) exit 1 }
    ' || stop_read64 '离线引擎未通过全部 8 个用例。'
    echo '验证通过  •  8 个场景。样例首屏读至第 653 行，第二页从第 654 行读至第 1000 行。'
}

write_read64_command() {
    local file="$1" operation="$2"
    cat > "$file" <<EOF
#!/bin/bash
set -eu
unset CDPATH
dir="\$(cd "\$(dirname "\$0")" && pwd -P)"
exec /bin/bash "\$dir/.read64/manager.sh" "$operation" "\$@"
EOF
    chmod 700 "$file"
}

install_read64() {
    local chosen="${IDEV_APP:-/Applications/iDev.app}"
    if [[ -z "${IDEV_APP:-}" && ! -d "$chosen" && -d "$apps/iDev.app" ]]; then
        chosen="$apps/iDev.app"
    fi
    [[ -d "$chosen" ]] || stop_read64 '找不到 iDev.app。请先安装 iDev，或按使用说明指定应用路径。'
    IDEV_APP="$(cd "$chosen" && pwd -P)"
    export IDEV_APP
    check_read64_payload "$here"
    check_read64_app
    /bin/bash "$here/build.sh" --check
    if [[ "$option" == --check ]]; then
        echo '兼容性检查通过，没有安装任何文件。'
        return
    fi
    [[ -z "$option" ]] || stop_read64 '安装命令只接受可选参数 --check。'
    if [[ -e "$target" || -L "$target" ]]; then
        check_read64_install
        [[ "$(<"$target/.read64/app-path")" == "$IDEV_APP" ]] ||
            stop_read64 '已有安装使用另一个 iDev 路径。请先卸载旧副本。'
        echo '已安装，正在复核现有副本，不会覆盖文件。'
        check_read64_payload "$target/.read64"
        export READ48_HOME="$target/.read64"
        /bin/bash "$READ48_HOME/build.sh" --check-runtime
        test_read64_engine
    else
        mkdir -p "$apps"
        stage="$(mktemp -d "$apps/.read64-stage.XXXXXXXX")"
        trap 'if [[ -n "${stage:-}" && -d "$stage" ]]; then rm -rf -- "$stage"; fi' EXIT
        export READ48_HOME="$stage/.read64"
        mkdir "$READ48_HOME"
        for asset in manager.sh build.sh read-file.patch read-page.js update-catalog.mjs \
            runtime-paths.mjs verify.mjs engine.mjs files.sha256; do
            [[ -f "$here/$asset" && ! -L "$here/$asset" ]] || stop_read64 "安装文件异常 $asset"
            cp "$here/$asset" "$READ48_HOME/"
        done
        check_read64_payload "$READ48_HOME"
        printf '%s\n' "$marker" > "$READ48_HOME/owner"
        printf '%s\n' "$IDEV_APP" > "$READ48_HOME/app-path"
        echo '正在用本机 iDev 创建运行副本…'
        /bin/bash "$READ48_HOME/build.sh"
        /bin/bash "$READ48_HOME/build.sh" --check-runtime
        test_read64_engine
        write_read64_command "$stage/启动 iDev Read64.command" launch
        write_read64_command "$stage/验证安装.command" verify
        write_read64_command "$stage/卸载.command" uninstall
        [[ ! -e "$target" && ! -L "$target" ]] || stop_read64 '安装目录已存在，已停止。'
        mv -n "$stage" "$target"
        stage=''
        trap - EXIT
    fi
    echo "安装完成。请双击 $target/启动 iDev Read64.command"
    echo '以后请从此入口打开分页版。原 iDev 图标仍启动原版。'
    if [[ -t 1 ]]; then
        /usr/bin/open "$target" || echo "请在 Finder 打开 $target"
    fi
}

uninstall_read64() {
    local confirm trash
    echo '请先退出分页版 iDev。卸载会把安装目录移到废纸篓，保留登录配置、项目和会话。'
    echo "$target"
    printf '输入 REMOVE 并回车确认卸载，直接回车取消  '
    IFS= read -r confirm || confirm=''
    if [[ "$confirm" != REMOVE ]]; then
        echo '已取消卸载。'
        return
    fi
    trash="$home/.Trash/Comate Read64-$(date +%Y%m%d-%H%M%S)-$$"
    [[ -d "$home/.Trash" && ! -L "$home/.Trash" && ! -e "$trash" && ! -L "$trash" ]] ||
        stop_read64 '无法访问废纸篓，请在 Finder 中手动将 Comate Read64 安装目录移至废纸篓。'
    cd "$home"
    mv -n "$target" "$trash" ||
        stop_read64 '请在 Finder 中将 Comate Read64 安装目录移至废纸篓。'
    echo "已卸载。保留分页版配置 $profile"
}

[[ "$(uname -s)" == Darwin ]] || stop_read64 '此包仅适用于 macOS。'
[[ "$home" != / && "$home" != *.app && "$home" != *.app/* && ! -L "$apps" ]] ||
    stop_read64 '需要常规的用户主目录及 Applications 文件夹。'
if [[ "$action" == install ]]; then
    install_read64
    exit 0
fi
check_read64_install
[[ "$here" == "$target/.read64" ]] || stop_read64 '请从安装目录运行。'
if [[ "$action" == uninstall ]]; then
    uninstall_read64
    exit 0
fi
export READ48_HOME="$here"
IDEV_APP="$(<"$here/app-path")"
export IDEV_APP
check_read64_payload "$here"
check_read64_app
/bin/bash "$here/build.sh" --check-runtime
if [[ "$action" == verify ]]; then
    test_read64_engine
elif [[ "$action" == launch ]]; then
    cli="$here/agent/dist/comate-agent-cli.js"
    idev_cli="$IDEV_APP/Contents/Resources/app/bin/idev"
    launch_env=(
        "IDEV_COMATE_AGENT_PATH=$cli"
        "IDEV_AGENT_DAEMON_HOME=$profile/daemon"
        IDEV_AGENT_DAEMON_INSTANCE=
        IDEV_AGENT_DAEMON_DB=
        IDEV_AGENT_DAEMON_URL=
    )
    launch_args=(--user-data-dir "$profile/profile" --new-window)
    if [[ "$option" == --dry-run ]]; then
        printf '%s\n' "${launch_env[@]}" "${launch_args[@]}"
        exit 0
    fi
    echo '正在打开 iDev Read64，首次使用可能需要登录。'
    # `open -n` is handed off to the running instance on current macOS, so use the CLI in the app.
    if [[ -x "$idev_cli" ]]; then
        exec /usr/bin/env "${launch_env[@]}" "$idev_cli" "${launch_args[@]}"
    fi
    open_args=(-n -a "$IDEV_APP")
    for entry in "${launch_env[@]}"; do
        open_args+=(--env "$entry")
    done
    open_args+=(--args "${launch_args[@]}")
    exec /usr/bin/open "${open_args[@]}"
else
    stop_read64 '无法识别操作。'
fi
