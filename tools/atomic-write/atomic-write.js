/** @file Publish file writes through a same-directory temporary file and rename. */
import {constants} from 'node:fs';
import {access, lstat, mkdir, open, readlink, rename, rm, writeFile as nodeWriteFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {FileError, err, ok} from '@earendil-works/pi-agent-core';

/**
 * Match NodeExecutionEnv path resolution so callers see the same cwd and home behavior.
 * @param {string=} cwd Base directory.
 * @param {string} path Address as passed by the tool.
 * @return {string} Absolute path.
 */
function resolveWritePath(cwd, path) {
    let normalized = path;
    if (normalized === '~') {
        normalized = homedir();
    }
    else if (normalized.startsWith('~/') || (process.platform === 'win32' && normalized.startsWith('~\\'))) {
        normalized = join(homedir(), normalized.slice(2));
    }
    else if (normalized.startsWith('file://')) {
        try {
            normalized = fileURLToPath(normalized);
        }
        catch {
            /* Keep malformed URLs as ordinary paths, matching NodeExecutionEnv. */
        }
    }
    return isAbsolute(normalized) ? resolve(normalized) : resolve(cwd, normalized);
}

/**
 * Check whether an error carries a Node errno code.
 * @param {unknown} error Unknown failure.
 * @return {boolean} Whether error has a string code.
 */
function isNodeError(error) {
    return error instanceof Error && 'code' in error;
}

/**
 * Translate Node errors into the Pi port's backend-independent FileError.
 * @param {unknown} error Thrown failure.
 * @param {string} path Addressed path.
 * @return {FileError} Typed error.
 */
function toFileError(error, path) {
    if (error instanceof FileError) {
        return error;
    }
    if (isNodeError(error)) {
        const message = error.message;
        switch (error.code) {
            case 'ABORT_ERR':
                return new FileError('aborted', message, path, error);
            case 'ENOENT':
                return new FileError('not_found', message, path, error);
            case 'EACCES':
            case 'EPERM':
                return new FileError('permission_denied', message, path, error);
            case 'ENOTDIR':
                return new FileError('not_directory', message, path, error);
            case 'EISDIR':
                return new FileError('is_directory', message, path, error);
            case 'EINVAL':
                return new FileError('invalid', message, path, error);
        }
    }
    const cause = error instanceof Error ? error : new Error(String(error));
    return new FileError('unknown', cause.message, path, cause);
}

/**
 * Return an aborted result before any filesystem work when the caller cancelled.
 * @param {AbortSignal=} signal Cancellation signal.
 * @param {string} path Addressed path.
 * @return {Object=} Error result or undefined.
 */
function abortResult(signal, path) {
    return signal?.aborted ? err(new FileError('aborted', 'aborted', path)) : undefined;
}

/**
 * Follow a final symlink chain so rename updates the target but keeps the link itself.
 * @param {string} resolved First resolved path.
 * @return {Promise<{path: string, exists: boolean, regular: boolean, mode: number}>} Destination description.
 */
async function followDestination(resolved) {
    let current = resolved;
    for (let depth = 0; depth < 40; depth++) {
        let info;
        try {
            info = await lstat(current);
        }
        catch (error) {
            if (isNodeError(error) && error.code === 'ENOENT') {
                return {path: current, exists: false, regular: true, mode: 0o666};
            }
            throw error;
        }
        if (!info.isSymbolicLink()) {
            if (info.isDirectory()) {
                throw new FileError('is_directory', `EISDIR: illegal operation on a directory, open '${current}'`, current);
            }
            return {path: current, exists: true, regular: info.isFile(), mode: info.mode & 0o777};
        }
        const target = await readlink(current);
        current = isAbsolute(target) ? target : resolve(dirname(current), target);
    }
    const error = new Error('ELOOP: too many symbolic links encountered');
    error.code = 'ELOOP';
    throw error;
}

/**
 * Best-effort directory fsync so the rename survives a crash on filesystems that support it.
 * @param {string} directory Directory containing the published file.
 * @return {Promise<void>} Completed even when directory fsync is unsupported.
 */
async function syncDirectory(directory) {
    let handle;
    try {
        handle = await open(directory, 'r');
        await handle.sync();
    }
    catch {
        /* Directory fsync is unavailable on some platforms. */
    }
    finally {
        if (handle) {
            try {
                await handle.close();
            }
            catch {
                /* Best effort. */
            }
        }
    }
}

/**
 * Write a file atomically: temp file in the target directory, fsync, rename, directory fsync.
 * Preserves an existing file's permission bits and follows a symlink target without replacing the link.
 * @param {string=} cwd Base directory for relative paths.
 * @param {string} path Target path.
 * @param {string|Uint8Array} content New content.
 * @param {AbortSignal=} abortSignal Cancellation signal.
 * @return {Promise<Object>} Pi Result with undefined value or a FileError.
 */
export async function atomicWriteComateFile(cwd, path, content, abortSignal) {
    const resolved = resolveWritePath(cwd, path);
    const before = abortResult(abortSignal, resolved);
    if (before) {
        return before;
    }
    let temporary;
    let handle;
    let renamed = false;
    try {
        await mkdir(dirname(resolved), {recursive: true});
        const afterMkdir = abortResult(abortSignal, resolved);
        if (afterMkdir) {
            return afterMkdir;
        }
        const destination = await followDestination(resolved);
        if (destination.exists && destination.regular) {
            await access(destination.path, constants.W_OK);
        }
        if (destination.exists && !destination.regular) {
            await nodeWriteFile(destination.path, content, abortSignal ? {signal: abortSignal} : {});
            return ok(undefined);
        }
        temporary = join(dirname(destination.path), `.omc-atomic-${process.pid}-${randomUUID()}`);
        handle = await open(temporary, 'wx', destination.exists ? destination.mode : 0o666);
        if (destination.exists) {
            await handle.chmod(destination.mode);
        }
        await handle.writeFile(content);
        const afterWrite = abortResult(abortSignal, resolved);
        if (afterWrite) {
            return afterWrite;
        }
        await handle.sync();
        await handle.close();
        handle = undefined;
        const beforeRename = abortResult(abortSignal, resolved);
        if (beforeRename) {
            return beforeRename;
        }
        await rename(temporary, destination.path);
        renamed = true;
        await syncDirectory(dirname(destination.path));
        return ok(undefined);
    }
    catch (error) {
        return err(toFileError(error, resolved));
    }
    finally {
        if (handle) {
            try {
                await handle.close();
            }
            catch {
                /* Best effort after the primary failure or abort. */
            }
        }
        if (!renamed && temporary) {
            try {
                await rm(temporary, {force: true});
            }
            catch {
                /* Best effort; the old target was never touched. */
            }
        }
    }
}
