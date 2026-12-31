/** The host matches the exact tool name and owns the approval UI. Never run a command here. */
const decision = process.argv[2];
if (decision !== 'deny' && decision !== 'ask') {
    throw new Error('Missing hook decision.');
}
let reason = 'Native Read, Edit and Bash are disabled by oh-my-comate. Use mcp__omc__Read64, '
    + 'mcp__omc__EditSafe or mcp__omc__BashEnhanced. For plugin jobs use mcp__omc__WaitTask or mcp__omc__StopTask.';
if (decision === 'ask') {
    let raw = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
        raw += chunk;
    }
    const {tool_input: input = {}, cwd} = JSON.parse(raw);
    const args = input.arguments ?? input;
    reason = typeof args.command === 'string'
        ? `BashEnhanced (local user, not sandboxed): ${JSON.stringify(args.command)} in ${JSON.stringify(args.working_directory ?? cwd)}`
        : `Confirm oh-my-comate file access: ${JSON.stringify(args.file_path ?? input.file_path ?? '')}`;
}
console.log(JSON.stringify({
    hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason},
}));
