/**
 * Static SEO output, generated into the build after Vite finishes:
 *   /<slug>/index.html  landing pages (readable without JavaScript)
 *   /sitemap.xml, /robots.txt
 * and the site URL filled into index.html (canonical, Open Graph).
 *
 * The site URL comes from QRSENDR_SITE_URL (e.g. https://qrsendr.app). Search engines
 * need absolute URLs in canonical links and sitemaps, so set it for production builds.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SITE_NAME, pages, type SeoPage } from "./pages.ts";

const esc = (s: unknown): string => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function jsonLd(obj: unknown): string {
  // JSON-LD is data, not script: CSP doesn't block it. Escape "<" so it can't close the tag.
  return `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;
}

function page(p: SeoPage, site: string): string {
  const url = `${site}/${p.slug}/`;
  const others = pages.filter((o) => o.slug !== p.slug);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.description)}" />
<link rel="canonical" href="${esc(url)}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="${SITE_NAME}" />
<meta property="og:title" content="${esc(p.title)}" />
<meta property="og:description" content="${esc(p.description)}" />
<meta property="og:url" content="${esc(url)}" />
<meta property="og:image" content="${esc(site)}/og.png" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="theme-color" content="#2258e6" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<link rel="stylesheet" href="/seo.css" />
${jsonLd({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "HowTo",
        name: p.h1,
        step: p.steps.map(([name, text], i) => ({ "@type": "HowToStep", position: i + 1, name, text })),
      },
      {
        "@type": "FAQPage",
        mainEntity: p.faq.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
      },
    ],
  })}
</head>
<body>
<header class="top"><a class="brand" href="/"><img src="/icon.svg" alt="" width="22" height="22" />${SITE_NAME}</a></header>
<main>
<h1>${esc(p.h1)}</h1>
<p class="lead">${esc(p.intro)}</p>
<a class="cta" href="/">Open ${SITE_NAME}</a>
<h2>How it works</h2>
<ol class="steps">
${p.steps.map(([a, b]) => `<li><strong>${esc(a)}</strong> ${esc(b)}</li>`).join("\n")}
</ol>
<h2>Why ${SITE_NAME}</h2>
<ul class="points">
${p.points.map(([a, b]) => `<li><strong>${esc(a)}.</strong> ${esc(b)}</li>`).join("\n")}
</ul>
<h2>Questions</h2>
${p.faq.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join("\n")}
<a class="cta" href="/">Open ${SITE_NAME}</a>
<nav class="related" aria-label="More guides">
<h2>More guides</h2>
<ul>
${others.map((o) => `<li><a href="/${o.slug}/">${esc(o.h1)}</a></li>`).join("\n")}
</ul>
</nav>
</main>
<footer><a href="/privacy">Privacy</a> · AirDrop is a trademark of Apple Inc. ${SITE_NAME} is not affiliated with Apple.</footer>
</body>
</html>
`;
}

export function generateSeo(distDir: string, siteUrl: string): void {
  const site = siteUrl.replace(/\/+$/, "");
  for (const p of pages) {
    mkdirSync(join(distDir, p.slug), { recursive: true });
    writeFileSync(join(distDir, p.slug, "index.html"), page(p, site));
  }
  const today = new Date().toISOString().slice(0, 10);
  const urls = ["/", ...pages.map((p) => `/${p.slug}/`), "/privacy"];
  writeFileSync(
    join(distDir, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map((u) => `  <url><loc>${esc(site + u)}</loc><lastmod>${today}</lastmod></url>`)
      .join("\n")}\n</urlset>\n`,
  );
  writeFileSync(
    join(distDir, "robots.txt"),
    `User-agent: *\nAllow: /\n# Private pairing links and the API\nDisallow: /r/\nDisallow: /api/\nDisallow: /ws\nDisallow: /lab\n\nSitemap: ${site}/sitemap.xml\n`,
  );
  const indexPath = join(distDir, "index.html");
  writeFileSync(indexPath, readFileSync(indexPath, "utf8").replaceAll("%SITE_URL%", site));
}
