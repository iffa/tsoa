#!/usr/bin/env node
import { enableCompileCache } from 'node:module';

enableCompileCache();
const { runCLI } = await import('./cli');

await runCLI();
