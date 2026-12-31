#!/bin/bash
# Build a pinned, private Comate runtime. Nothing is installed into the signed application.
set -euo pipefail
umask 077
export PATH="${PATH:-/usr/bin:/bin}:/opt/homebrew/bin:/usr/local/bin"
repo="$(cd "$(dirname "$0")/.." && pwd -P)"
app="${IDEV_APP:-/Applications/iDev.app}"
base="${COMATE_AGENT_HOME:-$app/Contents/Resources/app/extensions/baiducomate.comate/dist/agent-daemon/comate-agent}"
home="${OMC_HOME:-$repo/.local/omc}"
sdk="node_modules/@comate/agent-sdk/dist"
read_build="$repo/tools/read/build.sh"
bash_tools="$repo/tools/bash"
atomic_tools="$repo/tools/atomic-write"
skill="$repo/skill-invocation"
action="${1:-launch}"

case "$action" in
    check|build|verify|verify-events|launch) ;;
    *) echo 'Usage: scripts/omc.command [check|build|verify|verify-events|launch]' >&2; exit 2 ;;
esac
export COMATE_AGENT_HOME="$base"
/bin/bash "$read_build" --check
(cd "$base/$sdk" && /usr/bin/shasum -a 256 --quiet -c "$repo/scripts/original.sha256") || {
    echo 'Read、Skill、Bash 与原子写源文件与已验证的 Comate 版本不同，已停止构建。' >&2
    exit 1
}
if [[ "$action" == check ]]; then
    echo 'PASS Read, Bash, atomic write and Skill source checks'
    exit 0
fi
# Resolve existing parents first, so an OMC_HOME symlink cannot create files in the source.
base="$(cd "$base" && pwd -P)"
home="$(node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const dest = path.resolve(process.argv[1]);
    let parent = dest;
    while (!fs.existsSync(parent)) parent = path.dirname(parent);
    console.log(path.resolve(fs.realpathSync(parent), path.relative(parent, dest)));
' -- "$home")"
if [[ "$home" == *.app/* || "$home" == *.app || "$home" == "$base" || "$home" == "$base/"* ]]; then
    echo '请通过 OMC_HOME 指定应用包和原始 Agent 以外的目录。' >&2
    exit 1
fi
mkdir -p "$home"
home="$(cd "$home" && pwd -P)"
if [[ "$home" == *.app/* || "$home" == *.app || -L "$home/agent" ]]; then
    echo '请通过 OMC_HOME 指定独立的构建目录。' >&2
    exit 1
fi

function verify_omc_runtime() {
    local runtime="$1"
    (cd "$runtime/$sdk" && /usr/bin/shasum -a 256 --quiet -c "$repo/scripts/runtime.sha256") || {
        echo '运行副本校验失败。请使用新的 OMC_HOME 构建。' >&2
        exit 1
    }
}

if [[ ! -e "$home/agent" ]]; then
    stage="$(mktemp -d "$home/stage.XXXXXXXX")"
    trap 'rm -rf -- "$stage"' EXIT
    READ48_HOME="$stage" /bin/bash "$read_build"
    node "$skill/install.mjs" "$stage/agent/$sdk"
    node "$bash_tools/install.mjs" "$stage/agent"
    node "$atomic_tools/install.mjs" "$stage/agent"
    verify_omc_runtime "$stage/agent"
    mv -n "$stage/agent" "$home/agent"
    rmdir "$stage"
fi
verify_omc_runtime "$home/agent"
cli="$home/agent/dist/comate-agent-cli.js"
target="$home/agent/$sdk"
case "$action" in
    build)
        echo "已校验本地 Agent $home/agent"
        ;;
    verify)
        node "$cli" --version
        READ48_HOME="$home" READ48_SDK="$target" node "$repo/tools/read/verify.mjs"
        READ48_HOME="$home" READ48_SDK="$target" node "$repo/tools/read/engine.mjs"
        READ48_HOME="$home" READ48_SDK="$target" node "$repo/tools/bash/verify.mjs"
        READ48_HOME="$home" READ48_SDK="$target" node "$repo/tools/atomic-write/verify.mjs"
        node "$skill/engine.mjs" "$target" >/dev/null
        node "$skill/verify-watch.mjs" "$target"
        node "$skill/verify-cache.mjs" "$base/$sdk" "$target"
        echo 'PASS Read pagination, Bash controls, atomic write and Skill invocation'
        ;;
    verify-events)
        node "$skill/verify-events.mjs" "$target"
        ;;
    launch)
        profile="$HOME/Library/Application Support/iDev-OhMyComate"
        # `open -n` is handed off to the running instance on current macOS and silently
        # keeps the original Agent, so go through the CLI shipped inside the app.
        idev_cli="$app/Contents/Resources/app/bin/idev"
        launch_env=(
            "IDEV_COMATE_AGENT_PATH=$cli"
            "IDEV_AGENT_DAEMON_HOME=$profile/daemon"
            IDEV_AGENT_DAEMON_INSTANCE=
            IDEV_AGENT_DAEMON_DB=
            IDEV_AGENT_DAEMON_URL=
        )
        if [[ -x "$idev_cli" ]]; then
            exec /usr/bin/env "${launch_env[@]}" "$idev_cli" \
                --user-data-dir "$profile/profile" --new-window
        fi
        exec /usr/bin/open -n -a "$app" \
            --env "${launch_env[0]}" --env "${launch_env[1]}" \
            --env "${launch_env[2]}" --env "${launch_env[3]}" --env "${launch_env[4]}" \
            --args --user-data-dir "$profile/profile" --new-window
        ;;
esac
