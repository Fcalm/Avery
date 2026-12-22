import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownText } from '../../../src/shared/components/MarkdownText';

describe('MarkdownText 表格渲染', () => {
  it('将 GFM 表头、分隔行和数据行渲染为语义化表格', () => {
    const html = renderToStaticMarkup(createElement(MarkdownText, {
      content: '| 岗位 | 匹配分 |\n| :--- | ---: |\n| 产品经理 | 91 |',
    }));

    expect(html).toContain('<table>');
    expect(html).toContain('<thead>');
    expect(html).toContain('is-align-left');
    expect(html).toContain('is-align-right');
    expect(html).toContain('产品经理');
  });

  it('不将代码块中的竖线误判为表格', () => {
    const html = renderToStaticMarkup(createElement(MarkdownText, {
      content: '```text\n| 保持原样 |\n| --- |\n```',
    }));

    expect(html).not.toContain('<table>');
    expect(html).toContain('<pre');
  });
});

describe('MarkdownText 行内引语', () => {
  it('保留引号文本，标记引语并保留其中的 Markdown 格式', () => {
    const html = renderToStaticMarkup(createElement(MarkdownText, {
      content: '请看‘**岗位要求**’和**‘项目经历’**。',
    }));

    expect(html).toContain('‘<span class="markdown-inline-quote"><strong>岗位要求</strong></span>’');
    expect(html).toContain('<strong>‘<span class="markdown-inline-quote">项目经历</span>’</strong>');
  });

  it('保留代码中的引号、空引号和未闭合引号', () => {
    const html = renderToStaticMarkup(createElement(MarkdownText, {
      content: '`‘代码’`，以及空引号‘’和未闭合的‘引语。',
    }));

    expect(html).toContain('<code>‘代码’</code>');
    expect(html).toContain('空引号‘’和未闭合的‘引语。');
    expect(html).not.toContain('markdown-inline-quote');
  });
});
