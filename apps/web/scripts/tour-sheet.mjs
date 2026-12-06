// Combine tour screenshots into labelled contact sheets (phone and PC separately).
import { chromium } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const [dir, outPrefix] = process.argv.slice(2);
const files = readdirSync(dir).filter((f) => f.endsWith(".png") && !f.startsWith("sheet")).sort();
const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1600, height: 900 } });
async function sheet(list, cols, width, name) {
  for (let i = 0; i < list.length; i += cols * 2) {
    const chunk = list.slice(i, i + cols * 2);
    const html = `<body style="margin:0;background:#888;font:14px system-ui"><div style="display:grid;grid-template-columns:repeat(${cols},${width}px);gap:10px;padding:10px;align-items:start">${chunk
      .map((f) => `<figure style="margin:0"><figcaption style="color:#fff;padding:2px 0">${f}</figcaption><img style="width:${width}px;display:block" src="data:image/png;base64,${readFileSync(join(dir, f)).toString("base64")}"></figure>`)
      .join("")}</div></body>`;
    await page.setContent(html);
    const path = `${outPrefix}-${name}-${i / (cols * 2) + 1}.png`;
    await page.screenshot({ path, fullPage: true });
    console.log(path);
  }
}
await sheet(files.filter((f) => f.includes("phone")), 4, 300, "phone");
await sheet(files.filter((f) => f.includes("-pc-")), 3, 500, "pc");
await b.close();
