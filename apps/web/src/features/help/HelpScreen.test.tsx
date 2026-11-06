import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FAQS, HelpScreen, guideSections } from './HelpScreen';

describe('DOCS-01 help', () => {
  it('hiện mục lục, link tải và ít nhất 10 FAQ', () => {
    render(<HelpScreen />);
    expect(screen.getByRole('heading', { name: 'Trợ giúp PhoBo' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Tải hướng dẫn Markdown' }).getAttribute('download')).toBe(
      'HUONG-DAN-VAN-HANH.md',
    );
    expect(FAQS.length).toBeGreaterThanOrEqual(10);
    expect(screen.getAllByRole('group').length).toBeGreaterThanOrEqual(10);
    expect(guideSections()).toContain('Bắt đầu');
  });
});
