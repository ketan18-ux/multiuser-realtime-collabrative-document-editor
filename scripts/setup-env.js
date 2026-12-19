import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(rootDir, '.env');
const examplePath = path.join(rootDir, '.env.example');

if (fs.existsSync(envPath)) {
  console.log('[setup] .env already exists; leaving it untouched.');
  process.exit(0);
}

const template = fs.readFileSync(examplePath, 'utf8');
const secret = crypto.randomBytes(48).toString('base64url');
const output = template.replace('change-me-to-a-long-random-secret-at-least-32-chars', secret);
fs.writeFileSync(envPath, output, 'utf8');
console.log('[setup] Created .env with a generated JWT_SECRET.');
