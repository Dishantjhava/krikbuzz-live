import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';

if (!existsSync('.env')) {
  const password = randomBytes(24).toString('hex');
  const env = [
    'POSTGRES_PASSWORD=' + password,
    'DATABASE_URL=postgresql://krikbuzz:' + password + '@127.0.0.1:55432/krikbuzz',
    'JWT_SECRET=' + randomBytes(48).toString('hex'),
    'REDIS_URL=redis://127.0.0.1:56379',
    '',
  ];
  writeFileSync('.env', env.join('\n'), { flag: 'wx', mode: 0o600 });
  console.log('Created local .env with new credentials. Keep it out of Git.');
}
