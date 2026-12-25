// Register each [signature, description] pair. `run` gets the command name and its
// argument values, and Commander awaits what it returns.
export function registerCommandTable(group, commands, run) {
  for (const [signature, description] of commands)
    group
      .command(signature)
      .description(description)
      .action((...values) => run(signature.split(' ')[0], values.slice(0, -2)));
}
