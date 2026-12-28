#!/usr/bin/env node
import {Command, CommanderError, Option} from 'commander';
import {type SyncOptions, sync} from './index.js';

const modes = ['diff', 'review', 'apply', 'update'] as const;
const program = new Command('sync-extracted')
  .description('List upstream hash mismatches or select a synchronization mode.')
  .argument('[paths...]', 'local or upstream file paths')
  .addOption(new Option('--source <dir>', 'upstream Git checkout').env('NODE_SOURCE'))
  .option('--manifest <file>', 'JSON or CommonJS manifest', 'tools/lastExtract.js')
  .addOption(new Option('-d, --diff', 'show upstream changes since the last sync')
    .conflicts(['review', 'apply', 'update']))
  .addOption(new Option('-r, --review', 'preview three-way merges against local files')
    .conflicts(['apply', 'update']))
  .addOption(new Option('-a, --apply', 'write merges including conflict markers to clean local files')
    .conflicts('update'))
  .option('-u, --update', 'acknowledge reviewed upstream changes in the manifest')
  .exitOverride();

try {
  program.parse();
  const values = program.opts<Pick<SyncOptions, 'source' | 'manifest'>>();
  const mode = modes.find(key => program.getOptionValue(key)) ?? 'check';
  process.exitCode = await sync({...values, mode, paths: program.args});
} catch (err) {
  if (err instanceof CommanderError) {
    process.exitCode = err.exitCode === 0 ? 0 : 2;
  } else {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
    process.exitCode = 2;
  }
}
