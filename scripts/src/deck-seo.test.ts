import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { ensureDeckSummary } from "./deck-seo.js";

const root = resolve(import.meta.dirname, "../..");

for (const slug of ["pitch-deck", "pitch-deck-orgs"]) {
  test(`${slug} has a crawlable summary without JavaScript`, () => {
    const slides = JSON.parse(readFileSync(resolve(root, "artifacts", slug, "src/data/slides-manifest.json"), "utf8"));
    const shell = '<html><head><title>My Impact</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>';
    const html = ensureDeckSummary(shell, slug, slides);
    assert.match(html, /<h1>My Impact<\/h1>/);
    assert.match(html, /<section aria-label="Presentation summary">/);
    assert.match(html, /href="\/organisations"/);
    for (const slide of slides) {
      assert.ok(html.includes(`href="/${slug}/slide${slide.position}"`));
      if (slide.position !== 1) {
        const escaped = slide.description.replace(/[&<>"']/g, (character: string) => ({
          "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
        })[character as "&" | "<" | ">" | '"' | "'"]!);
        assert.ok(html.includes(escaped));
      }
    }
    assert.equal(ensureDeckSummary(html, slug, slides), html);
  });

  test(`${slug} production HTML contains its overview and every slide link`, () => {
    const deckDir = resolve(root, "artifacts", slug);
    const slides = JSON.parse(readFileSync(resolve(deckDir, "src/data/slides-manifest.json"), "utf8"));
    const html = readFileSync(resolve(deckDir, "dist/public/index.html"), "utf8");
    assert.match(html, /<main id="presentation-summary"/);
    assert.match(html, /<h1(?:\s[^>]*)?>[^<]+<\/h1>/);
    assert.match(html, /href="\/organisations"/);
    assert.match(html, /<h2/);
    for (const slide of slides) assert.ok(html.includes(`href="/${slug}/slide${slide.position}"`));
  });
}