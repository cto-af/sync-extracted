#!/usr/bin/env node
import {sync} from './index.js';

try {
  process.exitCode = sync(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
  process.exitCode = 2;
}
