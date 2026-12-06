import { cpSync } from 'node:fs';

// Next's standalone server serves these directories only when they are copied alongside it.
cpSync('public', '.next/standalone/public', { recursive: true });
cpSync('.next/static', '.next/standalone/.next/static', { recursive: true });
