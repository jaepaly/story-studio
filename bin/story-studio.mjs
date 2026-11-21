#!/usr/bin/env node
// tsx 로 TypeScript 원본을 바로 실행한다.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'src', 'cli.ts');
// tsx 는 이 도구 폴더에서 찾는다(다른 폴더에서 실행해도 되게)
const tsx = import.meta.resolve('tsx');
const r = spawnSync(process.execPath, ['--import', tsx, cli, ...process.argv.slice(2)], { stdio: 'inherit', cwd: process.cwd(), env: { ...process.env, NODE_PATH: path.join(here, '..', 'node_modules') } });
process.exit(r.status ?? 1);
