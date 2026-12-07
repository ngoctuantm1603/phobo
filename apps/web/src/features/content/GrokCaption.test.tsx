import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GrokCaption } from './GrokCaption';

const drafts = ['Caption một', 'Caption hai', 'Caption ba'];
const checkbox = 'Dùng bài đã duyệt của brand làm mẫu (gửi nội dung sang xAI)';
function setup({ enabled = true, examplesAllowed = true, code = 200, body = '' } = {}) {
  const onChange = vi.fn();
  const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
    url.includes('/status')
      ? Response.json({ enabled, examplesAllowed })
      : Response.json(
          code === 200 ? { drafts, model: 'fake', examplesUsed: 0 } : { error: { code: 'FAIL' } },
          { status: code },
        ),
  );
  vi.stubGlobal('fetch', fetch);
  render(<GrokCaption brandId="brand-1" body={body} onChange={onChange} />);
  return { onChange, fetch };
}
async function open() {
  fireEvent.click(await screen.findByRole('button', { name: /Gợi ý bằng Grok/ }));
  fireEvent.change(screen.getByLabelText('Ý chính (brief)'), {
    target: { value: 'Giới thiệu sản phẩm mới của thương hiệu' },
  });
}
async function generate() {
  fireEvent.click(screen.getByRole('button', { name: 'Tạo', exact: true }));
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe('Grok caption', () => {
  it('hides button when disabled', async () => {
    const { fetch } = setup({ enabled: false });
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /Gợi ý bằng Grok/ })).toBeNull();
  });
  it('generates three drafts with examples opt-out', async () => {
    const { fetch } = setup();
    await open();
    fireEvent.click(screen.getByLabelText(checkbox));
    await generate();
    await screen.findByText(drafts[2]!);
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toMatchObject({
      brandId: 'brand-1',
      useExamples: false,
      count: 3,
    });
  });
  it('locks examples for excluded brands', async () => {
    const { fetch } = setup({ examplesAllowed: false });
    await open();
    const control = screen.getByLabelText(checkbox) as HTMLInputElement;
    expect(control.disabled).toBe(true);
    expect(control.checked).toBe(false);
    await generate();
    await screen.findByText(drafts[0]!);
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body)).useExamples).toBe(false);
  });
  it('confirms replacement before changing existing caption', async () => {
    const { onChange } = setup({ body: 'Existing' });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await open();
    await generate();
    const button = (await screen.findAllByRole('button', { name: 'Dùng bản này' }))[0]!;
    fireEvent.click(button);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledWith(drafts[0]);
  });
  it('appends without replacing', async () => {
    const { onChange } = setup({ body: 'Existing' });
    await open();
    await generate();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Chèn thêm' }))[0]!);
    expect(onChange).toHaveBeenCalledWith('Existing\n\n' + drafts[0]);
  });
  it.each([
    [429, 'Đã đạt giới hạn 20 lần tạo nháp mỗi giờ.'],
    [503, 'Tính năng AI chưa được bật.'],
  ] as const)('localizes HTTP %s', async (code, message) => {
    setup({ code });
    await open();
    await generate();
    expect((await screen.findByRole('alert')).textContent).toBe(message);
  });
});
