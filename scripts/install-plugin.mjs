/** Install just the runtime files. Never overwrite an existing plugin or project configuration. */
import {copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const runtimeFiles = [
    'plugin.json', 'package.json', 'mcps/omc.json', 'hooks/hooks.json', 'hooks/gate.mjs',
    'rules/omc-tools.mdr', 'tools/server.mjs', 'tools/files/suite.mjs', 'tools/files/workspace.mjs',
    'tools/bash/suite.mjs', 'tools/bash/bash-policy.js', 'tools/read/read-page.js',
];

export function installProjectPlugin(source, workspace) {
    let parent = realpathSync(workspace);
    for (const part of ['.comate', 'plugins']) {
        parent = join(parent, part);
        if (!existsSync(parent)) {
            mkdirSync(parent, {mode: 0o700});
        }
        if (!lstatSync(parent).isDirectory()) {
            throw new Error(`Expected a project directory, not a symlink: ${parent}`);
        }
    }
    const target = join(parent, 'oh-my-comate');
    if (lstatSync(target, {throwIfNoEntry: false})) {
        throw new Error(`Plugin exists: ${target}. Move the previous installation aside first.`);
    }
    const stage = mkdtempSync(join(parent, '.omc-install-'));
    try {
        for (const file of runtimeFiles) {
            const destination = join(stage, file);
            mkdirSync(dirname(destination), {recursive: true});
            copyFileSync(join(source, file), destination);
        }
        renameSync(stage, target);
        return target;
    }
    catch (error) {
        rmSync(stage, {recursive: true, force: true});
        throw error;
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const source = fileURLToPath(new URL('../', import.meta.url));
    console.log('Installed:', installProjectPlugin(source, process.argv[2] ?? process.cwd()));
}
