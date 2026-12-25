// Unit tests of the HTML handling, mainly against messages crafted to block the server (no mail server needed).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Extractor } from '../dist/extract/index.js';
import { bodyOf, ByteBudget, forwardBodies, loadForwardSource } from '../dist/forward.js';
import { HTML_TOO_DEEP_NOTICE, htmlToPlain } from '../dist/messages.js';
import { replyBodies } from '../dist/reply.js';

// Without the limits these inputs take between several seconds and minutes.
const MAX_MS = 2000;
function fast(fn) {
  const start = performance.now();
  const result = fn();
  const ms = performance.now() - start;
  assert.ok(ms < MAX_MS, `took ${Math.round(ms)} ms`);
  return result;
}

const deep = '<b>'.repeat(200_000) + 'x';
const source = (parts) => ({ mailbox: 'INBOX', uid: 1, envelope: { subject: 'Test' }, attachments: [], ...parts });

describe('htmlToPlain', () => {
  test('converts ordinary HTML', () => {
    assert.equal(htmlToPlain('<p>See the <b>report</b>.</p><img src="x">'), 'See the report.');
  });

  test('returns a notice for HTML nested too deeply', () => {
    assert.equal(fast(() => htmlToPlain(deep)), HTML_TOO_DEEP_NOTICE);
  });

  test('converts nesting just below the limit without overflowing the stack', () => {
    for (const tags of [['b'], ['div'], ['blockquote'], ['ul', 'li'], ['ol', 'li'], ['table', 'tr', 'td'], ['a'], ['h1'], ['pre']]) {
      const levels = Math.floor(990 / tags.length);
      const open = tags.map((t) => `<${t}>`).join('');
      const close = tags.toReversed().map((t) => `</${t}>`).join('');
      assert.match(htmlToPlain(`${open.repeat(levels)}deepest${close.repeat(levels)}`), /deepest/i, tags.join('/'));
    }
  });

  test('does not count siblings and unclosed or void tags as nesting', () => {
    assert.match(htmlToPlain(`${'<p>a'.repeat(5000)}${'<br>'.repeat(5000)}${'<b>c</b>'.repeat(5000)}end`), /end$/);
  });
});

describe('bodyOf', () => {
  test('extracts the content of <body>', () => {
    assert.equal(bodyOf('<html><BODY class="a">\n<p>x</p></Body></html>'), '\n<p>x</p>');
    assert.equal(bodyOf('<body>a</body>b</body>'), 'a</body>b');
  });

  test('returns the input without a complete <body>', () => {
    for (const html of ['<p>x</p>', '<body>x', 'x</body>', '</body><body>x', '<body', '']) assert.equal(bodyOf(html), html);
  });

  test('stays fast with many incomplete <body> tags', () => {
    for (const html of ['<body'.repeat(200_000), '<body>'.repeat(200_000)]) assert.equal(fast(() => bodyOf(html)), html);
  });
});

describe('forward and reply', () => {
  test('stay usable with HTML nested too deeply', () => {
    const forward = fast(() => forwardBodies('FYI', [source({ html: deep })]));
    assert.ok(forward.text.endsWith(HTML_TOO_DEEP_NOTICE));
    assert.ok(forward.html.endsWith(deep), 'the original HTML is kept');
    const reply = fast(() => replyBodies('Hi', undefined, source({ html: deep }), 'en'));
    assert.ok(reply.text.includes(`> ${HTML_TOO_DEEP_NOTICE}`));
  });

  test('shorten only the text version of very long HTML', () => {
    const html = `${'<p>line</p>'.repeat(200_000)}<p>last</p>`;
    const forward = forwardBodies(undefined, [source({ html })]);
    assert.match(forward.text, /\[Text shortened, see the HTML version\]$/);
    assert.ok(forward.html.endsWith('<p>last</p>'));
  });

  test('quote text with long runs of spaces quickly', () => {
    const text = `${' '.repeat(300_000)}x  \n `;
    assert.match(fast(() => replyBodies('Hi', undefined, source({ text }), 'en')).text, /x\n$/);
  });

  test('count the message text towards the size limit', async () => {
    const client = {
      getMailboxLock: async () => ({ release() {} }),
      fetchOne: async () => ({ uid: 1, envelope: {}, bodyStructure: { part: '1', type: 'text/html' } }),
      download: async () => ({ meta: {}, content: [Buffer.alloc(600), Buffer.alloc(600)] }),
    };
    await assert.rejects(loadForwardSource(client, 'INBOX', 1, false, new ByteBudget(1000)), /exceed the limit/);
    const budget = new ByteBudget(2000);
    assert.equal((await loadForwardSource(client, 'INBOX', 1, false, budget)).html.length, 1200);
    assert.equal(budget.remaining, 800);
  });
});

describe('attached e-mails', () => {
  test('with HTML nested too deeply do not block the extraction', async () => {
    const extractor = new Extractor({ timeoutMs: 10_000, memoryMb: 256, ocr: 'off' });
    const eml = Buffer.from(`From: a@example.com\r\nSubject: Deep\r\nContent-Type: text/html\r\n\r\n${deep}`);
    const start = performance.now();
    const outcome = await extractor.document('deep-eml', 'eml', eml).then((d) => d.text, (e) => e.message);
    assert.ok(performance.now() - start < 5000);
    assert.match(outcome, /nested/i);
  });
});
