// Renders SVG files to PNG at exact pixel sizes with Playwright's Chromium.
// Usage: node render.cjs jobs.json   (jobs: [{ "svg": "file.svg", "width": 1024, "height": 1024, "out": "x.png" }])
// Playwright is not a dependency of this repo; run with NODE_PATH pointing at a global install
// (NODE_PATH=$(npm root -g) node scripts/brand/render.cjs jobs.json).
const fs = require('fs');
const { chromium } = require('playwright');

(async () => {
  const jobs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const j of jobs) {
    const svg = fs.readFileSync(j.svg, 'utf8');
    await page.setViewportSize({ width: j.width, height: j.height });
    await page.setContent(
      `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}` +
        `svg{display:block;width:${j.width}px;height:${j.height}px}</style></head><body>${svg}</body></html>`,
    );
    await page.screenshot({ path: j.out, omitBackground: true, clip: { x: 0, y: 0, width: j.width, height: j.height } });
  }
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
