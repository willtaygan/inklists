// Puts the test screenshots side by side for a quick look: test-results/sheet.png
import { webkit } from 'playwright'; import { readdirSync, readFileSync } from 'node:fs';
const dir = new URL('../test-results/', import.meta.url);
const b = await webkit.launch(); const p = await b.newPage({ viewport: { width: 1560, height: 1200 } });
await p.setContent('<body style="margin:8px;display:flex;flex-wrap:wrap;gap:8px;background:#999">' + readdirSync(dir).filter(f => /^\d.*png$/.test(f)).map(f => `<img style="width:500px;height:auto;align-self:start" src="data:image/png;base64,${readFileSync(new URL(f, dir)).toString('base64')}">`).join(''));
await p.screenshot({ path: new URL('sheet.png', dir).pathname.replace(/^\/(\w:)/, '$1'), fullPage: true }); await b.close();
