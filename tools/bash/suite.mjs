import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {workspacePaths} from '../files/workspace.mjs';
import {
    findLeadingSleep, formatWaitTaskResult, MAX_WAIT_TIMEOUT_MS, parseCommandTimeoutMs,
    parseWaitTaskArguments, WAIT_OUTPUT_TAIL_BYTES,
} from './bash-policy.js';

const duration = {type: 'integer', minimum: 1, maximum: MAX_WAIT_TIMEOUT_MS};
const taskId = {type: 'string', description: 'Plugin task_id returned by BashEnhanced.'};
const maxOutput = 64 * 1024;
const schema = (properties, ...required) => ({type: 'object', properties, required, additionalProperties: false});

export const tools = [
    {
        name: 'BashEnhanced',
        description: 'Execute an approved command with local user privileges (not sandboxed). '
            + 'The initial directory must be in the workspace. Default timeout: 600000 ms. '
            + 'Use run_in_background and plugin WaitTask or StopTask for long jobs.',
        inputSchema: schema({
            command: {type: 'string', minLength: 1},
            description: {type: 'string'},
            working_directory: {type: 'string'},
            timeout_ms: duration,
            run_in_background: {type: 'boolean'},
        }, 'command'),
        annotations: {readOnlyHint: false, destructiveHint: true, openWorldHint: true},
    },
    {
        name: 'WaitTask',
        description: 'Wait for a plugin BashEnhanced job, up to timeout_ms (default 30000). Waiting does not stop it.',
        inputSchema: schema({task_id: taskId, timeout_ms: duration}, 'task_id'),
        annotations: {readOnlyHint: true, openWorldHint: false},
    },
    {
        name: 'StopTask',
        description: 'Stop a plugin BashEnhanced job. Does not accept native task IDs or process IDs.',
        inputSchema: schema({task_id: taskId}, 'task_id'),
    },
];

// Do not pass IDE credentials, NODE_OPTIONS or shell startup hooks to commands.
const env = Object.fromEntries(['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE']
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));

function start(args, cwd) {
    if (typeof args.command !== 'string' || !args.command.trim() || args.command.includes('\0')) {
        throw new Error('A non-empty command is required.');
    }
    if (findLeadingSleep(args.command)) {
        throw new Error('Leading fixed sleep rejected. Use plugin WaitTask or a bounded readiness check.');
    }
    const timeoutMs = parseCommandTimeoutMs(args.timeout_ms) ?? MAX_WAIT_TIMEOUT_MS;
    if (timeoutMs > MAX_WAIT_TIMEOUT_MS) {
        throw new Error(`Maximum command timeout is ${MAX_WAIT_TIMEOUT_MS}ms.`);
    }
    const child = spawn('/bin/bash', ['--noprofile', '--norc', '-c', args.command], {
        cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const task = {
        taskId: `omc-${randomUUID()}`, description: args.description, state: 'running', timeoutMs,
        output: Buffer.alloc(0), truncated: false,
    };
    const capture = chunk => {
        const length = task.output.length + chunk.length;
        task.truncated ||= length > maxOutput;
        task.output = Buffer.concat([task.output, chunk]).subarray(-maxOutput);
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    task.stop = () => {
        if (task.state !== 'running' || !child.pid || task.stopping) {
            return;
        }
        // This child is its own process-group leader. Never accept a caller-supplied PID.
        try {
            process.kill(-child.pid, 'SIGKILL');
        }
        catch (error) {
            if (error.code !== 'ESRCH') {
                capture(Buffer.from(`Cannot signal command group: ${error.message}`));
                child.kill('SIGKILL');
            }
        }
        // A separate process group may still hold a pipe open after the command exits.
        child.stdout.destroy();
        child.stderr.destroy();
        task.stopping = true;
    };
    const timer = setTimeout(() => {
        task.timedOut = true;
        task.stop();
    }, timeoutMs);
    task.done = new Promise(resolve => {
        child.once('error', error => capture(Buffer.from(error.message)));
        child.once('close', code => {
            clearTimeout(timer);
            task.exitCode = code;
            task.state = task.timedOut ? 'failed' : task.stopping ? 'cancelled' : code === 0 ? 'completed' : 'failed';
            resolve();
        });
    });
    return task;
}

function report(task, started, waitTimeoutMs) {
    const tail = task.output.subarray(waitTimeoutMs ? -WAIT_OUTPUT_TAIL_BYTES : 0).toString('utf8');
    const result = formatWaitTaskResult({
        ...task, waitedMs: Date.now() - started, stillRunning: task.state === 'running', waitTimeoutMs,
        tail: task.truncated || (waitTimeoutMs && task.output.length > WAIT_OUTPUT_TAIL_BYTES)
            ? `[earlier output omitted]\n${tail}` : tail,
    });
    return {text: result.text, isError: task.state === 'failed'};
}

export function createCommandSuite(root) {
    const resolvePath = workspacePaths(root);
    const jobs = new Map();
    return {
        async call(name, args, signal) {
            signal.throwIfAborted();
            const started = Date.now();
            if (name === 'BashEnhanced') {
                if (jobs.size >= 32) {
                    const finished = [...jobs.values()].find(job => job.state !== 'running');
                    if (!finished) {
                        throw new Error('Too many active commands. Stop a plugin job first.');
                    }
                    jobs.delete(finished.taskId);
                }
                const task = start(args, resolvePath(args.working_directory ?? '.', true));
                jobs.set(task.taskId, task);
                if (args.run_in_background) {
                    return {text: `task_id: ${task.taskId}\nUse plugin WaitTask or StopTask.`};
                }
                signal.addEventListener('abort', task.stop, {once: true});
                await task.done;
                signal.removeEventListener('abort', task.stop);
                jobs.delete(task.taskId);
                return report(task, started);
            }
            const {taskId, timeoutMs} = parseWaitTaskArguments(args);
            const task = jobs.get(taskId);
            if (!task) {
                throw new Error('Unknown or expired plugin task_id.');
            }
            if (name === 'StopTask') {
                task.stop();
                await task.done;
                return report(task, started);
            }
            let timer;
            let interrupt;
            const limit = new Promise(resolve => {
                interrupt = resolve;
                timer = setTimeout(resolve, timeoutMs);
                signal.addEventListener('abort', interrupt, {once: true});
            });
            await Promise.race([task.done, limit]);
            clearTimeout(timer);
            signal.removeEventListener('abort', interrupt);
            return report(task, started, timeoutMs);
        },
        close() {
            for (const job of jobs.values()) {
                job.stop();
            }
        },
    };
}
