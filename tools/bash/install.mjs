/** @file Install Bash timeout, leading-sleep guard and wait_task into a fresh staged Agent. */
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

/** @const {string} Directory holding this installer and bash-policy.js. */
const HERE = fileURLToPath(new URL('./', import.meta.url));

/** @const {string} Staged Agent root. */
const AGENT = realpathSync(process.argv[2]);
assert.ok(!AGENT.includes('.app/'));
const SDK = realpathSync(join(AGENT, 'node_modules/@comate/agent-sdk/dist'));
assert.ok(!SDK.includes('.app/') && SDK.endsWith('/node_modules/@comate/agent-sdk/dist'));

/**
 * Read one supported source file after verifying its exact hash.
 * @param {string} root File root.
 * @param {string} file Relative path.
 * @param {string} hash Expected SHA-256.
 * @return {string} Source text.
 */
function source(root, file, hash) {
    const path = join(root, file);
    assert.equal(realpathSync(path), path);
    assert.equal(lstatSync(path).nlink, 1);
    const value = readFileSync(path, 'utf8');
    assert.equal(createHash('sha256').update(value).digest('hex'), hash, 'Unsupported revision of ' + file);
    return value;
}

/**
 * Replace exactly one occurrence of an exact marker.
 * @param {string} text Source text.
 * @param {string} marker Exact original text.
 * @param {string} value Replacement text.
 * @return {string} Patched text.
 */
function replaceOnce(text, marker, value) {
    assert.equal(text.split(marker).length, 2, 'Unexpected SDK marker: ' + marker.slice(0, 120));
    return text.replace(marker, () => value);
}

/** @const {string} Command executor after the Read and Skill patches. */
const COMMAND = 'tools/host/node/command.js';

/** @const {string} Generated catalog after the Read and Skill patches. */
const CATALOG = 'tools/builtin/catalog/generated/loop-v2-definitions.js';

/** @const {string} Builtin registry. */
const BUILTIN = 'tools/builtin/index.js';

/** @const {string} Tool-name mappings. */
const NAMES = 'tools/builtin/catalog/names.js';

/** @const {string} Policy-facing declarations. */
const DECLARATIONS = 'policy/tool-declarations.js';

/** @const {string} Global tool ordering. */
const SELECTION = 'policy/tool-selection.js';

/** @const {string} Agent project-tool wiring. */
const AGENT_TOOLS = 'dist/tools.js';

let command = source(SDK, COMMAND, '90838cdf263bdfdad7e7c0d872a924fa358faf97ab1b758118708115dfe5b049');
let catalog = source(SDK, CATALOG, 'cfbd8e296796c34ed99b92fa7e2e04a27bcde5702ad3c8d40010ebd763a1bf9a');
let builtin = source(SDK, BUILTIN, '5cfca949d9e924a3a3bd533834b237634196574c3877d82fe0a9d548f4ba9e2d');
let names = source(SDK, NAMES, 'a182095806a05af42e044cd34f9b9c8103c0260e4f07a6a60a5d11f438b64a4e');
let declarations = source(SDK, DECLARATIONS, 'f5996f4d359511c04ff9e77c25439b28a2779946fe824c4e35de4bb2f5d2b12a');
let selection = source(SDK, SELECTION, '6ae8b2ec075bcd6ad8ee782fdcd65d61f6a5accc13e16e9757d3d27d2bf4a76f');
let agentTools = source(AGENT, AGENT_TOOLS, '93535970f0bbf1d70f7b3366d610a7ccb4e7da0bf6c26d0a70751dd48bd99030');

// 1. Command executor: timeout_ms, leading-sleep rejection and wait_task.
command = replaceOnce(command,
    "import { buildNodeComateFinalCommandOutput, ComateCommandOutputWindow, ComateCommandProgressPreview, comateCommandOutputFilterUsage, previewComateCommandProgress, selectComateCommandOutput, COMATE_COMMAND_SPILL_BYTES, } from './command-output.js';",
    "import { buildNodeComateFinalCommandOutput, ComateCommandOutputWindow, ComateCommandProgressPreview, comateCommandOutputFilterUsage, previewComateCommandProgress, selectComateCommandOutput, COMATE_COMMAND_SPILL_BYTES, } from './command-output.js';\n"
    + "import { findLeadingSleep, formatWaitTaskResult, parseCommandTimeoutMs, parseWaitTaskArguments, readOutputTail, sleepGuardMessage, } from './bash-policy.js';");

command = replaceOnce(command,
    `        const command = readNodeComateCommandString(input, 'command');
        if (!command)
            throw new Error("Parameter 'command' is required.");
        const description = readNodeComateCommandString(input, 'description');
        const prefixRule = parseNodeComateCommandPrefix(input.prefix_rule);
        const cwd = await resolveNodeComateCommandCwd(environment.workspace, readNodeComateCommandString(input, 'working_directory') || undefined);
        checkPaths(command, cwd);`,
    `        const command = readNodeComateCommandString(input, 'command');
        if (!command)
            throw new Error("Parameter 'command' is required.");
        const timeoutMs = parseCommandTimeoutMs(input.timeout_ms);
        const description = readNodeComateCommandString(input, 'description');
        const prefixRule = parseNodeComateCommandPrefix(input.prefix_rule);
        const cwd = await resolveNodeComateCommandCwd(environment.workspace, readNodeComateCommandString(input, 'working_directory') || undefined);
        const leadingSleep = findLeadingSleep(command);
        if (leadingSleep) {
            return {
                ...textResult(sleepGuardMessage(leadingSleep), { cwd, state: 'rejected', sleepPrefix: leadingSleep.duration }),
                isError: true,
            };
        }
        checkPaths(command, cwd);`);

command = replaceOnce(command,
    `                const child = launch(command, executable, cwd, shell, childEnvironment, undefined, chunk => artifact.append(chunk), shellInvocation);
                handedOff = true;
                task.terminateInStages = () => child.terminate();`,
    `                const backgroundController = new AbortController();
                let backgroundTimedOut = false;
                let backgroundTimer;
                const child = launch(command, executable, cwd, shell, childEnvironment, backgroundController.signal, chunk => artifact.append(chunk), shellInvocation);
                handedOff = true;
                if (timeoutMs !== undefined) {
                    backgroundTimer = setTimeout(() => {
                        if (task.stoppedByTool || task.stoppedByUser)
                            return;
                        backgroundTimedOut = true;
                        task.timedOut = true;
                        task.timeoutMs = timeoutMs;
                        backgroundController.abort();
                    }, timeoutMs);
                }
                task.terminateInStages = () => child.terminate();`);

command = replaceOnce(command,
    `                    const stopped = task.stoppedByTool || task.stoppedByUser;
                    const exitCode = stopped ? null : physicalExitCode;
                    running.delete(taskId);
                    task.state = failedToStart
                        ? 'failed'
                        : stopped
                            ? 'cancelled'
                            : exitCode === 0
                                ? 'completed'
                                : 'failed';`,
    `                    const stopped = task.stoppedByTool || task.stoppedByUser;
                    const timedOut = backgroundTimedOut && !stopped;
                    if (timedOut)
                        task.timedOut = true;
                    const exitCode = stopped || timedOut ? null : physicalExitCode;
                    task.exitCode = exitCode;
                    running.delete(taskId);
                    task.state = failedToStart
                        ? 'failed'
                        : stopped
                            ? 'cancelled'
                            : timedOut
                                ? 'failed'
                                : exitCode === 0
                                    ? 'completed'
                                    : 'failed';
                    if (timedOut)
                        artifact.append(\`\\n[command timed out after \${timeoutMs}ms]\\n\`);`);

command = replaceOnce(command,
    `.finally(() => prepared?.release());
                void task.finished.catch(() => { });`,
    `.finally(() => {
                        if (backgroundTimer !== undefined)
                            clearTimeout(backgroundTimer);
                        return prepared?.release();
                    });
                void task.finished.catch(() => { });`);

command = replaceOnce(command,
    `            let output = '', promoted = false, commandExited = false, artifact, artifactCreated;`,
    `            let output = '', promoted = false, commandExited = false, artifact, artifactCreated;
            let timedOut = false, timeoutTimer;`);

command = replaceOnce(command,
    `            const child = launch(command, executable, cwd, shell, childEnvironment, controller.signal, onChunk, shellInvocation);
            const completion = child.finished`,
    `            const child = launch(command, executable, cwd, shell, childEnvironment, controller.signal, onChunk, shellInvocation);
            if (timeoutMs !== undefined) {
                timeoutTimer = setTimeout(() => {
                    if (controller.signal.aborted)
                        return;
                    timedOut = true;
                    controller.abort();
                }, timeoutMs);
            }
            const completion = child.finished`);

command = replaceOnce(command,
    `                commandExited = true;
                detach();
                const cancelled = controller.signal.aborted;
                const exitCode = cancelled ? null : completed.exitCode;
                const state = cancelled ? 'cancelled' : exitCode === 0 ? 'completed' : 'failed';
                if (promoted)
                    await promotionRegistration?.catch(() => { });
                if (promotedTask) {
                    promotedTask.state = state;
                    running.delete(taskId);
                }`,
    `                commandExited = true;
                detach();
                const timeoutReached = timedOut;
                const cancelled = controller.signal.aborted && !timeoutReached;
                const exitCode = cancelled || timeoutReached ? null : completed.exitCode;
                const state = timeoutReached ? 'failed' : cancelled ? 'cancelled' : exitCode === 0 ? 'completed' : 'failed';
                if (promoted)
                    await promotionRegistration?.catch(() => { });
                if (promotedTask) {
                    promotedTask.state = state;
                    promotedTask.exitCode = exitCode;
                    if (timeoutReached) {
                        promotedTask.timedOut = true;
                        promotedTask.timeoutMs = timeoutMs;
                    }
                    running.delete(taskId);
                }`);

command = replaceOnce(command,
    `                const text = [
                    renderComateCommandOutput(presentationState, displayOutput, exitCode ?? undefined),`,
    `                const text = [
                    timeoutReached ? \`Command timed out after \${timeoutMs}ms and was terminated.\` : undefined,
                    renderComateCommandOutput(presentationState, displayOutput, exitCode ?? undefined),`);

command = replaceOnce(command,
    `                        state,
                        ...(sandboxDenied ? { sandboxDenied: true, sandboxViolations: violations } : {}),`,
    `                        state,
                        ...(timeoutReached ? { timedOut: true, timeoutMs } : {}),
                        ...(sandboxDenied ? { sandboxDenied: true, sandboxViolations: violations } : {}),`);

command = replaceOnce(command,
    `            .finally(async () => {
                foregroundControllers.delete(controller);
                // Promoted or failed-to-start runs are not reported, but their filter state is still released.`,
    `            .finally(async () => {
                if (timeoutTimer !== undefined)
                    clearTimeout(timeoutTimer);
                foregroundControllers.delete(controller);
                // Promoted or failed-to-start runs are not reported, but their filter state is still released.`);

command = replaceOnce(command,
    `    const stopTask = async (taskId, options) => {`,
    `    const wait_task = async (params, signal) => {
        const { taskId, timeoutMs } = parseWaitTaskArguments(params);
        const task = tasks.get(taskId);
        if (!task) {
            return {
                ...textResult(\`Error wait task \${taskId}: task not found\`, { taskId, state: 'not_found' }),
                isError: true,
            };
        }
        const startedAt = now();
        let timer;
        let abortHandler;
        try {
            if (task.state === 'running') {
                const signals = [
                    task.finished.then(() => 'finished'),
                    new Promise(resolve => {
                        timer = setTimeout(() => resolve('timeout'), timeoutMs);
                    }),
                ];
                if (signal) {
                    signals.push(new Promise((_, reject) => {
                        abortHandler = () => reject(signal.reason instanceof Error ? signal.reason : new Error('Wait cancelled'));
                        if (signal.aborted)
                            abortHandler();
                        else
                            signal.addEventListener('abort', abortHandler, { once: true });
                    }));
                }
                await Promise.race(signals);
            }
        }
        finally {
            if (timer !== undefined)
                clearTimeout(timer);
            if (signal && abortHandler)
                signal.removeEventListener('abort', abortHandler);
        }
        const tail = await readOutputTail(task.outputPath);
        const result = formatWaitTaskResult({
            taskId,
            description: task.description,
            state: task.state,
            exitCode: task.exitCode,
            timedOut: task.timedOut === true,
            timeoutMs: task.timeoutMs,
            stillRunning: task.state === 'running',
            waitTimeoutMs: timeoutMs,
            waitedMs: now() - startedAt,
            outputPath: task.outputPath,
            tail,
        });
        return { ...textResult(result.text, result.details), isError: false };
    };
    const stopTask = async (taskId, options) => {`);

command = replaceOnce(command,
    `    return {
        run_command,
        stop_task,
        stopTask,`,
    `    return {
        run_command,
        wait_task,
        stop_task,
        stopTask,`);

// 2. Builtin registry and tool-name mappings.
builtin = replaceOnce(builtin,
    `    'use_mcp_tool',
    'web_fetch',`,
    `    'use_mcp_tool',
    'wait_task',
    'web_fetch',`);

names = replaceOnce(names,
    `    StopTask: 'stop_task',
    AskUserQuestion: 'ask_user_question',`,
    `    StopTask: 'stop_task',
    WaitTask: 'wait_task',
    AskUserQuestion: 'ask_user_question',`);
names = replaceOnce(names,
    `    stop_task: 'StopTask',
    ask_user_question: 'AskUserQuestion',`,
    `    stop_task: 'StopTask',
    wait_task: 'WaitTask',
    ask_user_question: 'AskUserQuestion',`);

selection = replaceOnce(selection,
    `    'stop_task',
    'ask_user_question',`,
    `    'stop_task',
    'wait_task',
    'ask_user_question',`);

// 3. Policy guidance points models at WaitTask instead of sleeping.
declarations = replaceOnce(declarations,
    `function appendBackgroundTaskGuidance(registryName, rendered, agentVersion) {
    const stopTool = toComateModelToolName('stop_task', agentVersion);
    const lifecycle = \`keeps running after your reply ends — until it exits, is stopped with \\\`\${stopTool}\\\`, or the session ends. Ending your reply does not stop it.\`;`,
    `function appendBackgroundTaskGuidance(registryName, rendered, agentVersion) {
    const stopTool = toComateModelToolName('stop_task', agentVersion);
    const waitTool = toComateModelToolName('wait_task', agentVersion);
    const lifecycle = \`keeps running after your reply ends — until it exits, is stopped with \\\`\${stopTool}\\\`, or the session ends. Ending your reply does not stop it.\`;`);
declarations = replaceOnce(declarations,
    `            '- A foreground command still running after 10 minutes is moved to the background automatically and returns a background task ID.',
            '- You will be notified with the complete output when a background command finishes — do not poll its output file or sleep while waiting. Continue other work; if you have nothing else to do, briefly tell the user what is still running and end your reply. You will be resumed automatically when it finishes.',`,
    `            '- A foreground command still running after 10 minutes is moved to the background automatically and returns a background task ID.',
            \`- To wait for a background command without a fixed sleep, call \${waitTool} with its task_id and timeout_ms. It returns as soon as the task exits or the wait limit elapses.\`,
            \`- You will be notified with the complete output when a background command finishes — do not poll its output file or sleep while waiting. To wait within this turn, use \${waitTool} with a short timeout_ms. Continue other work; if you have nothing else to do, briefly tell the user what is still running and end your reply. You will be resumed automatically when it finishes.\`,`);

// 4. Catalog: add timeout_ms and sleep guidance to the V12 run_command entry, and add wait_task.
const RUN_COMMAND_V6 = /^(\s+6: )(\{ "category": "command_exec", "availableVersion": 11, "invalidVersion": 0, "name": "run_command", .+\}),$/m;
const runMatch = catalog.match(RUN_COMMAND_V6);
assert.ok(runMatch, 'Missing V12 run_command declaration');
const runCommand = JSON.parse(runMatch[2]);
runCommand.description += [
    '',
    '  - Optional `timeout_ms` sets a wall-clock limit in milliseconds for the command. When it expires, the process group is terminated and the call fails.',
    '  - Do not start a command with a fixed `sleep N;` prefix. A fixed sleep always waits the full duration even if the next command is ready sooner. For a background command, use `run_in_background` and wait with `WaitTask` (or end your reply and wait for the notification). For a service or resource, use a bounded readiness loop that exits as soon as the check succeeds, for example: for i in $(seq 1 30); do <check> && break; sleep 1; done',
].join('\n');
runCommand.input_schema.properties.timeout_ms = {
    type: 'integer',
    minimum: 1,
    description: 'Optional wall-clock limit in milliseconds. The command process group is terminated when it expires.',
};
catalog = catalog.replace(RUN_COMMAND_V6, () => runMatch[1] + JSON.stringify(runCommand) + ',');

const WAIT_TASK = {
    1: {
        category: 'command_exec',
        availableVersion: 11,
        invalidVersion: 0,
        name: 'wait_task',
        description: [
            'Wait for a background command started by Bash (run_in_background or foreground promotion) to finish.',
            'Returns as soon as the task exits, or when timeout_ms elapses while it is still running.',
            'A timed-out wait does not stop the task; use StopTask if it is no longer needed.',
            'Use this instead of sleep plus reading the output file.',
        ].join(' '),
        input_schema: {
            type: 'object',
            properties: {
                task_id: {
                    type: 'string',
                    description: 'The background task ID returned by Bash.',
                },
                timeout_ms: {
                    type: 'integer',
                    minimum: 1,
                    maximum: 600000,
                    description: 'Maximum wait in milliseconds. Defaults to 30000 and must be at most 600000.',
                },
            },
            required: ['task_id'],
        },
    },
};
catalog = replaceOnce(catalog,
    `    "stop_task": {`,
    `    "wait_task": {\n        1: ${JSON.stringify(WAIT_TASK[1])},\n    },\n    "stop_task": {`);

// 5. Agent wiring exposes wait_task to the main tool set.
agentTools = replaceOnce(agentTools,
    `    'run_command',
    'stop_task',`,
    `    'run_command',
    'stop_task',
    'wait_task',`);
agentTools = replaceOnce(agentTools,
    `        stop_task: commands.stop_task,`,
    `        stop_task: commands.stop_task,
        wait_task: commands.wait_task,`);

// Write the new helper, then replace only the pinned SDK files.
writeFileSync(join(SDK, 'tools/host/node/bash-policy.js'), readFileSync(join(HERE, 'bash-policy.js')), {flag: 'wx'});
for (const [file, text] of [
    [join(SDK, COMMAND), command],
    [join(SDK, CATALOG), catalog],
    [join(SDK, BUILTIN), builtin],
    [join(SDK, NAMES), names],
    [join(SDK, DECLARATIONS), declarations],
    [join(SDK, SELECTION), selection],
    [join(AGENT, AGENT_TOOLS), agentTools],
]) {
    writeFileSync(file, text);
    execFileSync(process.execPath, ['--check', file]);
}
