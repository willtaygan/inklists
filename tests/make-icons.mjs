// Draws the Home Screen icons: a ticked line on ruled paper, in the app's green ink.
import { webkit } from 'playwright';
const b = await webkit.launch();
for (const size of [180, 512]) {
  const p = await b.newPage({ viewport: { width: size, height: size } });
  await p.setContent(`<style>body{margin:0}</style><svg width="${size}" height="${size}" viewBox="0 0 100 100"><rect width="100" height="100" fill="#0b4a3f"/><path d="M20 74H80" stroke="#5f9483" stroke-width="3" stroke-linecap="round"/><path d="M27 47L44 64L78 24" fill="none" stroke="#fbfdfb" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
  await p.screenshot({ path: new URL(`../public/static/icon-${size}.png`, import.meta.url).pathname.replace(/^\/(\w:)/, '$1') });
}
await b.close();
