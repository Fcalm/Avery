import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CjkTextIcon, Icon } from '../../../src/shared/components/Icon';

afterEach(() => vi.unstubAllGlobals());

describe('Lucide 图标', () => {
  it('保留调用方尺寸与布局挂钩，描边随图标正常缩放', () => {
    const html = renderToStaticMarkup(createElement(Icon, { name: 'search', size: 17, className: 'custom-icon', title: '搜索' }));
    expect(html).toContain('app-icon app-icon--search custom-icon');
    expect(html).toContain('width:17px;height:17px');
    expect(html).toContain('width="17" height="17"');
    expect(html).toContain('stroke-width="1.75"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('vector-effect');
    expect(html).not.toContain('::before');
  });

  it('展开与收起侧栏使用不同方向的图标', () => {
    const open = renderToStaticMarkup(createElement(Icon, { name: 'sidebar-expand' }));
    const close = renderToStaticMarkup(createElement(Icon, { name: 'sidebar-collapse' }));
    expect(open).toContain('lucide-panel-left-open');
    expect(close).toContain('lucide-panel-left-close');
  });

  it.each([11, 13, 14, 15, 16, 17, 18, 20])('关闭图标保持 %ipx，且不带关闭按钮的布局类', (size) => {
    const html = renderToStaticMarkup(createElement(Icon, { name: 'close', size }));
    const classes = html.match(/^<i class="([^"]+)"/)?.[1].split(/\s+/);
    expect(classes).toContain('app-icon--close');
    expect(classes).not.toContain('icon-close');
    expect(classes).not.toContain('icon-btn');
    expect(html).toContain(`width:${size}px;height:${size}px`);
    expect(html).toContain(`width="${size}" height="${size}"`);
  });

  it('用户移除操作使用人物移除图标，不再显示授权盾牌', () => {
    const html = renderToStaticMarkup(createElement(Icon, { name: 'user-x' }));
    expect(html).toContain('lucide-user-round-x');
    expect(html).not.toContain('lucide-shield-check');
  });

  it.each(['bookmark', 'pin', 'lightning'] as const)('%s 保留选中状态的实心反馈', (name) => {
    const outline = renderToStaticMarkup(createElement(Icon, { name }));
    const selected = renderToStaticMarkup(createElement(Icon, { name, weight: 'fill' }));
    expect(outline).toContain('fill="none"');
    expect(selected).toContain('fill="currentColor"');
    expect(selected).toContain('stroke-width="1.75"');
  });

  it('正文内图标保留中文基线定位和指定尺寸', () => {
    const html = renderToStaticMarkup(createElement(CjkTextIcon, { name: 'codesandbox-logo', size: 14 }));
    expect(html).toContain('cjk-text-icon');
    expect(html).toContain('--cjk-icon-size:14px');
    expect(html).toContain('lucide-blocks');
  });

  it('供应商品牌标识继续解析为随应用分发的本地资源', () => {
    vi.stubGlobal('document', { baseURI: 'file:///D:/Avery/dist/index.html' });
    const html = renderToStaticMarkup(createElement(Icon, { name: 'deepseek', size: 18 }));
    expect(html).toContain('iconfont-deepseek');
    expect(html).toContain('file:///D:/Avery/dist/assets/iconfont/deepseek-color.png');
    expect(html).not.toContain('<svg');
  });
});
