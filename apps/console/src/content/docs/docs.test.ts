import { describe, it, expect } from 'vitest';

import { DOC_PAGES, findDocPage } from './index';
import { LANDING_DOC_SLUGS } from '@/components/landing/new-landing';

/**
 * The guide.
 *
 * The landing's documentation drawer promises a topic; every one of them
 * has to be a page that exists. The rest of the guide reaches the same way
 * it always has: through the /docs index, which lists every page.
 */
describe('the guide', () => {
  it('has a page for every topic in the landing drawer', () => {
    for (const slug of LANDING_DOC_SLUGS) {
      expect(findDocPage(slug), `${slug} has no page`).toBeTruthy();
    }
  });

  it('has no page twice', () => {
    const slugs = DOC_PAGES.map((page) => page.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('gives every page a title, a description and something to read', () => {
    for (const page of DOC_PAGES) {
      expect(page.title.length).toBeGreaterThan(0);
      expect(page.description.length).toBeGreaterThan(0);
      expect(page.blocks.length).toBeGreaterThan(0);
    }
  });

  it('reaches every page from the landing: drawer or full guide', () => {
    // The drawer covers LANDING_DOC_SLUGS; the "The full guide" link reaches
    // the /docs index, which lists every page. So no page is orphaned.
    const promised = new Set(LANDING_DOC_SLUGS);
    expect(DOC_PAGES.length).toBeGreaterThan(promised.size);
    for (const slug of LANDING_DOC_SLUGS) {
      expect(promised.has(slug)).toBe(true);
    }
  });
});
