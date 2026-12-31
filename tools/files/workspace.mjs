/** Workspace boundary and atomic updates for the standalone file server. */
import {
    accessSync, closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync,
    readSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const changed = 'File changed on disk. Run Read64 again before editing.';

export function workspacePaths(root) {
    if (!root || !isAbsolute(root)) {
        throw new Error('An absolute workspace root from Comate is required.');
    }
    const base = realpathSync.native(root);
    if (base === dirname(base) || base === realpathSync.native(homedir()) || !lstatSync(base).isDirectory()) {
        throw new Error('Open a project directory, not a filesystem root or your home directory.');
    }
    return (file, directory = false) => {
        if (typeof file !== 'string' || !file.trim() || /[\0\r\n]/.test(file)) {
            throw new Error('file_path must be a non-empty workspace path.');
        }
        // macOS may spell the workspace as /var/... or /private/var/....
        const path = isAbsolute(file) && file.startsWith(base + sep)
            ? resolve(file)
            : resolve(base, relative(root, resolve(root, file)));
        const local = relative(base, path);
        if ((!local && !directory) || isAbsolute(local) || local.split(sep).some(part => /^(?:\.\.|\.git|\.comate)$/i.test(part))) {
            throw new Error('Path outside the project or in a protected directory.');
        }
        if (directory && (realpathSync.native(path) !== path || !lstatSync(path).isDirectory())) {
            throw new Error('working_directory must be a directory inside the project, not a symlink.');
        }
        return path;
    };
}

function version(info) {
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

function inspect(path) {
    if (realpathSync.native(path) !== path) {
        throw new Error('Symbolic links are not supported.');
    }
    const info = lstatSync(path, {bigint: true});
    if (!info.isFile() || info.nlink !== 1n) {
        throw new Error('Expected a regular file with no other hard links.');
    }
    if (info.size > MAX_FILE_BYTES) {
        throw new Error('File exceeds the 5 MiB limit.');
    }
    return info;
}

export function readDocument(path) {
    const info = inspect(path);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stamp = version(info);
        if (version(fstatSync(fd, {bigint: true})) !== stamp) {
            throw new Error(changed);
        }
        const bytes = Buffer.alloc(Number(info.size));
        let offset = 0;
        while (offset < bytes.length) {
            const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
            if (!count) {
                throw new Error(changed);
            }
            offset += count;
        }
        if (version(fstatSync(fd, {bigint: true})) !== stamp) {
            throw new Error(changed);
        }
        if (bytes.includes(0)) {
            throw new Error('Only UTF-8 text files are supported.');
        }
        return {text: decoder.decode(bytes), stamp, mode: Number(info.mode & 0o777n)};
    }
    finally {
        closeSync(fd);
    }
}

// The SDK writer follows symlinks and can create files. EditSafe must do neither.
export function publish(path, before, text) {
    if ((before.mode & 0o222) === 0) {
        throw new Error('Cannot edit a read-only file.');
    }
    accessSync(path, constants.W_OK);
    const folder = dirname(path);
    const temp = join(folder, `.omc-atomic-${randomUUID()}`);
    const fd = openSync(temp, 'wx', 0o600);
    let published = false;
    try {
        try {
            writeFileSync(fd, text);
            fchmodSync(fd, before.mode);
            fsyncSync(fd);
        }
        finally {
            closeSync(fd);
        }
        if (version(inspect(path)) !== before.stamp) {
            throw new Error(changed);
        }
        renameSync(temp, path);
        published = true;
    }
    finally {
        if (!published) {
            unlinkSync(temp);
        }
    }
}
