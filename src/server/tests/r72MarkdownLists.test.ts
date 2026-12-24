/**
 * R7.2 Markdown Ordered-List Consistency Suite (MD-R72-01–MD-R72-08)
 *
 * Investigates the unconfirmed production observation (~item 69 reported by browser
 * automation vs raw PostgreSQL ending with item 68 "She went").
 *
 * Verifies raw provider text preservation, progressive block splitting, streaming
 * chunk boundaries, nested lists, partial final list items, Stop truncation,
 * non-sequential CommonMark markers, AND actual rendered `<ol start="N">` HTML output
 * via `react-dom/server` + `react-markdown`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { splitMarkdownBlocks } from '../../shared/progressiveMarkdown';
import { createAdaptiveRevealController } from '../../shared/adaptiveReveal';
import { createSseStreamParser } from '../../shared/streamingProtocol';
import { createControlledChatStream } from '../../../e2e/helpers/controlledChatStream';

interface TestResult {
  id: string;
  name: string;
  status: 'PASS' | 'FAIL';
  error?: string;
}

const results: TestResult[] = [];

async function check(id: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ id, name, status: 'PASS' });
  } catch (err: any) {
    results.push({ id, name, status: 'FAIL', error: err?.message || String(err) });
  }
}

const fixedComponents = {
  ol: ({ children, start }: any) =>
    React.createElement(
      'ol',
      {
        start: typeof start === 'number' && Number.isFinite(start) ? start : undefined,
        className: 'list-decimal pl-6 mb-4 space-y-1',
      },
      children,
    ),
};

function renderMd(markdown: string, useStartForwarding = true): string {
  return renderToStaticMarkup(
    React.createElement(ReactMarkdown, {
      remarkPlugins: [remarkGfm],
      components: useStartForwarding ? fixedComponents : {},
      children: markdown,
    }),
  );
}

async function main() {
  await check('MD-R72-01', 'Tight list numbered 1-100 renders exactly 100 list items without duplication or drift', () => {
    const raw = Array.from({ length: 100 }, (_, i) => `${i + 1}. Item number ${i + 1}`).join('\n');
    const split = splitMarkdownBlocks(raw);
    assert.equal(split.stableBlocks.length, 0);
    assert.equal(split.tailBlock, raw);
    const html = renderMd(raw);
    const liCount = (html.match(/<li\b/g) || []).length;
    assert.equal(liCount, 100);
    assert.ok(html.includes('Item number 100'));
  });

  await check('MD-R72-02', 'List starting at 20 preserves HTML <ol start="20"> (regression for dropped start prop)', () => {
    const raw = '20. Twentieth item\n21. Twenty-first item\n22. Twenty-second item';
    const html = renderMd(raw, true);
    assert.ok(html.includes('<ol start="20"'), `Expected <ol start="20">, got: ${html}`);
    assert.equal((html.match(/<li\b/g) || []).length, 3);
  });

  await check('MD-R72-03', 'List split across blank line into stable + tail blocks keeps exact raw text and start attribute', () => {
    const raw = '1. First\n2. Second\n\n20. Resumed twenty\n21. Resumed twenty-one';
    const split = splitMarkdownBlocks(raw);
    assert.deepEqual(split.stableBlocks, ['1. First\n2. Second']);
    assert.equal(split.tailBlock, '20. Resumed twenty\n21. Resumed twenty-one');

    const block1Html = renderMd(split.stableBlocks[0]);
    const block2Html = renderMd(split.tailBlock);
    assert.ok(block1Html.includes('<ol '), 'First block should render <ol>');
    assert.ok(block2Html.includes('<ol start="20"'), `Second block must preserve start="20", got: ${block2Html}`);
  });

  await check('MD-R72-04', 'List split arbitrarily across SSE chunks reconstructs byte-identical raw text', async () => {
    const raw = Array.from({ length: 68 }, (_, i) => `${i + 1}. ${i === 67 ? 'She went' : `Entry ${i + 1}`}`).join('\n');
    const ctrl = createControlledChatStream();
    for (let i = 0; i < raw.length; i += 37) {
      ctrl.emitText(raw.slice(i, i + 37));
    }
    ctrl.complete();

    const reader = ctrl.stream.getReader();
    let accumulated = '';
    const parser = createSseStreamParser({
      onEvent: (evt) => {
        if (evt.event === 'end') return;
        const parsed = parser.parseJson<any>(evt.data);
        if (parsed?.type === 'text' && typeof parsed.data === 'string') {
          accumulated += parsed.data;
        }
      },
    });
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        parser.flush();
        break;
      }
      if (value) parser.pushBytes(value);
    }

    assert.equal(accumulated, raw);
    assert.ok(accumulated.endsWith('68. She went'));
  });

  await check('MD-R72-05', 'Nested numbered lists preserve parent and child item counts cleanly', () => {
    const raw = '1. Parent A\n   1. Child A1\n   2. Child A2\n2. Parent B\n   1. Child B1';
    const html = renderMd(raw);
    assert.equal((html.match(/<ol\b/g) || []).length, 3);
    assert.equal((html.match(/<li\b/g) || []).length, 5);
  });

  await check('MD-R72-06', 'Partial final list item and Stop reveal freeze preserve exact prefix without phantom item 69', () => {
    const full = Array.from({ length: 100 }, (_, i) => `${i + 1}. ${i === 67 ? 'She went to the park' : `Sentence ${i + 1}`}`).join('\n');
    const stopPoint = full.indexOf('68. She went') + '68. She went'.length;
    const expectedPrefix = full.slice(0, stopPoint);

    const reveal = createAdaptiveRevealController({ reducedMotion: false });
    reveal.setReceivedText(expectedPrefix);
    reveal.flushAll();
    const frozen = reveal.stop();
    // Simulate late items arriving after Stop
    reveal.setReceivedText(full);
    assert.equal(reveal.stop(), frozen);
    assert.equal(frozen, expectedPrefix);
    assert.ok(frozen.endsWith('68. She went'));
    assert.ok(!frozen.includes('69.'));

    const html = renderMd(frozen);
    assert.equal((html.match(/<li\b/g) || []).length, 68);
  });

  await check('MD-R72-07', 'Non-sequential provider Markdown markers stay unaltered in raw text while following CommonMark rendering', () => {
    const raw = '1. Alpha\n5. Beta\n9. Gamma';
    // Raw stored text must NEVER be rewritten by progressiveMarkdown.
    const split = splitMarkdownBlocks(raw);
    assert.equal(split.tailBlock, raw);
    // Per CommonMark, a tight ordered list starting at 1 renders 3 <li> items under <ol start="1"> (or omitted start).
    const html = renderMd(raw);
    assert.equal((html.match(/<li\b/g) || []).length, 3);
    assert.ok(!html.includes('start="5"'));
  });

  await check('MD-R72-08', 'Production ChatMessage.tsx forwards start prop onto <ol> element', () => {
    const src = fs.readFileSync(path.resolve('src/client/components/ChatMessage.tsx'), 'utf8');
    assert.ok(src.includes('ol: ({ children, start }: any) =>'), 'ChatMessage ol renderer must accept start prop');
    assert.ok(src.includes("start={typeof start === 'number' && Number.isFinite(start) ? start : undefined}"));
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`R7.2 Markdown List Consistency Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
