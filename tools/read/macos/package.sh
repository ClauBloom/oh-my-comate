#!/bin/bash
# Export only explicitly listed patch sources. Never package a built runtime or user state.
set -euo pipefail
umask 022
unset CDPATH
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
src="$(cd "$(dirname "$0")" && pwd -P)"
read_dir="$(cd "$src/.." && pwd -P)"
out="${1:-$read_dir/../../.local/releases}"
mkdir -p "$out"
out="$(cd "$out" && pwd -P)"
name="Comate-Read64-macOS-1.0.0"
stage="$(mktemp -d "$out/.pack-read64.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
pkg="$stage/$name"
mkdir -p "$pkg/payload" "$pkg/示例"
cp "$src/使用说明.txt" "$pkg/"
cp "$src/manager.sh" "$pkg/payload/"
cp "$src/install.command" "$pkg/安装.command"
chmod 755 "$pkg/安装.command"
for file in build.sh read-file.patch read-page.js update-catalog.mjs runtime-paths.mjs verify.mjs engine.mjs; do
    cp "$read_dir/$file" "$pkg/payload/"
done
(cd "$pkg/payload" && shasum -a 256 ./* > files.sha256)
awk 'BEGIN {
    for (i = 1; i <= 1000; i++) {
        row = "L" i " "
        while (length(row) < 90) row = row "x"
        printf "%s%s", (i == 1 ? "" : "\n"), row
    }
}' > "$pkg/示例/Read64-sample.txt"
[[ "$(wc -c < "$pkg/示例/Read64-sample.txt")" -eq 90999 ]]
# Mark non-ASCII names explicitly as UTF-8. Use fixed metadata for reproducible releases.
python3 - "$pkg" "$stage/$name.zip" <<'PY'
"""Build the portable Read64 ZIP. Copyright retained by the respective authors.

Maintained by oh-my-comate contributors via the repository issue tracker.
"""
from pathlib import Path
from sys import argv
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def export_package(root, output):
    """Write only regular files from the staging directory to the output ZIP.

    Args:
        root: Staging directory with the release name.
        output: ZIP filename to create.
    Raises:
        ValueError: A symbolic link was found in the package.
    """
    with ZipFile(output, 'w') as archive:
        for path in sorted(root.rglob('*')):
            if path.is_symlink():
                raise ValueError('Unexpected link in release')
            if not path.is_file():
                continue
            entry = ZipInfo(str(path.relative_to(root.parent)))
            entry.create_system = 3
            entry.external_attr = (0o100755 if path.suffix == '.command' else 0o100644) << 16
            archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)


export_package(Path(argv[1]), argv[2])
PY
(cd "$stage" && shasum -a 256 "$name.zip" > "$name.zip.sha256")
mv -f "$stage/$name.zip" "$stage/$name.zip.sha256" "$out/"
echo "$out/$name.zip"
