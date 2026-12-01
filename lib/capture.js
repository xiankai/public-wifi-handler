const fs = require("node:fs/promises");
const path = require("node:path");

function createCapture(dir) {
  let counter = 0;

  async function snapshot(page, name) {
    if (!dir || !page) return null;
    counter += 1;
    const base = path.join(dir, `${String(counter).padStart(2, "0")}-${name}`);
    await fs.mkdir(dir, { recursive: true }).catch(() => {});
    const [html, screenshot] = await Promise.all([
      page.content().catch(() => ""),
      page.screenshot({ fullPage: true, timeout: 5000 }).catch(() => null),
    ]);
    await Promise.all([
      html ? fs.writeFile(`${base}.html`, html) : null,
      screenshot ? fs.writeFile(`${base}.png`, screenshot) : null,
    ]).catch(() => {});
    return base;
  }

  async function writeResult(result) {
    if (!dir) return result;
    await fs.mkdir(dir, { recursive: true }).catch(() => {});
    const enriched = { ...result, captureDir: dir };
    await fs.writeFile(path.join(dir, "result.json"), `${JSON.stringify(enriched, null, 2)}\n`).catch(() => {});
    return enriched;
  }

  return { snapshot, writeResult };
}

module.exports = { createCapture };
