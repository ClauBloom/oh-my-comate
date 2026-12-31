#!/bin/bash
# End-to-end distribution checks. Never run the GUI or modify the caller's profile.
set -euo pipefail
unset CDPATH
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
src="$(cd "$(dirname "$0")" && pwd -P)"
temp="$(mktemp -d "${TMPDIR:-/tmp}/read64-release.XXXXXXXX")"
trap 'rm -rf -- "$temp"' EXIT
root="$(cd "$temp" && pwd -P)"
export HOME="$root/测试用户 Test"
mkdir -p "$HOME/.Trash" "$root/下载 Downloads"
pkg="${1:-}"
if [[ -z "$pkg" ]]; then
    pkg="$(/bin/bash "$src/package.sh" "$root")"
fi
dir="$(cd "$(dirname "$pkg")" && pwd -P)"
name="$(basename "$pkg" .zip)"
(cd "$dir" && shasum -a 256 -c "$name.zip.sha256")
ditto -x -k "$dir/$name.zip" "$root/下载 Downloads"
release="$root/下载 Downloads/$name"
cd "$release"
[[ -x "./安装.command" && -e "./使用说明.txt" && -s "./示例/Read64-sample.txt" ]]
[[ "$(wc -c < "./示例/Read64-sample.txt")" -eq 90999 ]]
[[ "$(find . -type f | wc -l)" -eq 12 ]]
[[ -z "$(find . -type l)" ]]
target="$HOME/Applications/Comate Read64"
profile="$HOME/Library/Application Support/iDev-Comate-Read64"
agent="$target/.read64/agent"
launcher="$target/启动 iDev Read64.command"
cli="$agent/dist/comate-agent-cli.js"
# Check for stale runtime settings inherited from other launchers.
export READ48_SDK="$temp/bogus" READ48_HOME="$temp/bogus" COMATE_AGENT_HOME="$temp/bogus"
./安装.command --check
[[ ! -e "$target" ]]
fake="$root/old/iDev.app/Contents"
ext="$fake/Resources/app/extensions/baiducomate.comate"
sdk="$ext/dist/agent-daemon/comate-agent/node_modules/@comate/agent-sdk/dist"
mkdir -p "$fake/MacOS" "$sdk/tools/builtin/files" "$sdk/tools/builtin/catalog/generated"
ln -s /usr/bin/false "$fake/MacOS/Electron"
echo '{"CFBundleShortVersionString":"4.6.3"}' > "$fake/Info.plist"
echo '{"version":"4.13.4"}' > "$ext/package.json"
echo 'tampered' > "$sdk/tools/builtin/files/read-file.js"
echo 'tampered' > "$sdk/tools/builtin/catalog/generated/loop-v2-definitions.js"
if IDEV_APP="$root/old/iDev.app" ./安装.command --check > "$root/unsupported.log" 2>&1; then
    exit 1
fi
grep -q '校验失败' "$root/unsupported.log"
[[ ! -e "$target" ]]
cp payload/read-file.patch "$root/saved.patch"
echo 'damaged' >> payload/read-file.patch
if ./安装.command > "$root/broken.log" 2>&1; then
    exit 1
fi
grep -q '补丁包不完整' "$root/broken.log"
[[ ! -e "$target" ]]
mv "$root/saved.patch" payload/read-file.patch
echo 'PASS 源文件指纹不符、损坏的补丁均被拒绝'
# No TTY for the installer, which would otherwise reveal the installed folder.
./安装.command | cat
[[ -x "$launcher" && -e "$cli" && ! -e "$temp/bogus" ]]
inode="$(stat -f %i "$cli")"
./安装.command > "$root/repeat.log"
grep -q '复核现有副本' "$root/repeat.log"
[[ "$(stat -f %i "$cli")" == "$inode" ]]
mv "$release" "$root/已移开的下载文件"
cd "$target"
./验证安装.command | cat
"$launcher" --dry-run > "$root/launch.txt"
grep -Fx "IDEV_COMATE_AGENT_PATH=$cli" "$root/launch.txt"
grep -Fx "IDEV_AGENT_DAEMON_HOME=$profile/daemon" "$root/launch.txt"
grep -Fx "$profile/profile" "$root/launch.txt"
echo 'PASS 重复安装、移走下载目录、独立验证、启动参数'
sdk="$agent/node_modules/@comate/agent-sdk/dist"
page="$sdk/tools/builtin/files/read-page.js"
[[ -f "$page" && ! -L "$page" ]]
echo 'damaged' >> "$page"
if "$launcher" --dry-run > "$root/changed.log" 2>&1; then
    exit 1
fi
grep -q '分页文件' "$root/changed.log"
mkdir -p "$profile" "$HOME/.comate"
touch "$profile/keep" "$HOME/.comate/keep"
cd "$root"
printf '\n' | "$target/卸载.command"
[[ -d "$target" ]]
printf 'REMOVE\n' | "$target/卸载.command"
[[ ! -e "$target" && -e "$profile/keep" && -e "$HOME/.comate/keep" ]]
[[ -n "$(find "$HOME/.Trash" -name '启动 iDev Read64.command')" ]]
echo 'PASS 副本损坏阻止启动、取消卸载、确认卸载、保留配置'
echo 'PASS macOS Read64 release'
