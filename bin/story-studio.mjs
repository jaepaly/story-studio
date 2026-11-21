#!/usr/bin/env node
// tsx 로 TypeScript 원본을 바로 실행한다.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'src', 'cli.ts');
const r = spawnSync(process.execPath, ['--import', 'tsx', cli, ...process.argv.slice(2)], { stdio: 'inherit', cwd: process.cwd(), env: { ...process.env, NODE_PATH: path.join(here, '..', 'node_modules') } });
process.exit(r.status ?? 1);
