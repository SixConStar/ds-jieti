import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const js = fs.readFileSync('extension/src/sidepanel.js', 'utf-8');
const blockStart = js.indexOf('const BLOCKED_TAGS');
const blockEnd = js.indexOf(']);', blockStart) + 3;
const blocks = js.slice(blockStart, blockEnd);
const helperStart = js.indexOf('function safeStyle');
const helperEnd = js.indexOf('function plainTextForItem') > 0 ? js.indexOf('function plainTextForItem') : js.indexOf('function plainTextFromItem');
const helperCode = js.slice(helperStart, helperEnd);
const info = JSON.parse(fs.readFileSync('reference/deepseek-web/share-code-info.json', 'utf-8'));
const fullShareHtml = fs.readFileSync('tests/share-code.html', 'utf-8');

const browser = await chromium.launch({ executablePath: edge, headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 1250 } });
await page.setContent('<!doctype html><html><body style="margin:0"><div class="answer ds-markdown" style="margin:12px"></div></body></html>');
await page.addStyleTag({ path: 'extension/src/sidepanel.css' });
const result = await page.evaluate(
  ({ blocks, helperCode, dirty, fullShareHtml }) => {
    // eslint-disable-next-line no-eval
    (0, eval)(blocks + '\n' + helperCode);
    const clean = sanitizeAnswerHtml(dirty);
    document.querySelector('.answer').innerHTML = clean;
    const before = document.querySelector('.answer').innerText.length;

    // 再把真实公开分享页的最后一个完整回答拿来跑一遍 sanitize + 渲染，确认正文/代码/公式都还在。
    const shareDoc = new DOMParser().parseFromString(fullShareHtml, 'text/html');
    const mains = [...shareDoc.querySelectorAll('.ds-assistant-message-main-content')];
    const biggest = mains.sort((a, b) => (b.textContent || '').length - (a.textContent || '').length)[0];
    const rawText = biggest ? biggest.textContent : '';
    const cleanFull = sanitizeAnswerHtml(biggest ? biggest.innerHTML : '');
    const answer = document.querySelector('.answer');
    answer.innerHTML = cleanFull;
    return {
      len: clean.length,
      head: clean.slice(0, 300),
      preCount: document.querySelectorAll('.answer pre').length,
      firstText: document.querySelector('.answer').innerText.slice(0, 300),
      full: {
        rawTextLen: rawText.length,
        renderedTextLen: answer.innerText.length,
        codeCards: answer.querySelectorAll('.code-card').length,
        codeTextSample: answer.querySelector('.code-card pre code')?.innerText.slice(0, 200) || '',
        rawCodeBlocks: answer.querySelectorAll('.md-code-block').length,
        head: rawText.slice(0, 200),
        renderedHead: answer.innerText.slice(0, 200),
      },
    };
  },
  { blocks, helperCode, dirty: info.firstCodeOuter, fullShareHtml }
);
console.log(JSON.stringify(result, null, 2));
await page.screenshot({ path: 'tests/code-render-test.png', fullPage: false });
await browser.close();
