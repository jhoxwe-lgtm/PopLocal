import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

const dir = '/tmp/jscheck';
let fail = 0;
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) {
    const src = path.join(dir, f);
    const tmp = `/tmp/check_${f.replace('.js', '.mjs')}`;
    fs.copyFileSync(src, tmp);
    try {
        execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' });
        console.log('OK  ', f);
    } catch (e) {
        fail++;
        console.log('FAIL', f);
        console.log(e.stderr?.toString() || e.message);
    }
}
process.exit(fail ? 1 : 0);
