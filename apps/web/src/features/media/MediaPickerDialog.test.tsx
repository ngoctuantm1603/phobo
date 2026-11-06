import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAuth } from '../../lib/auth';
import { MediaPickerDialog, toggleMediaSelection } from './MediaPickerDialog';

vi.mock('../../lib/auth', () => ({ useAuth: vi.fn() }));

const media = [
  { id: 'i1', kind: 'image', original_name: 'anh.jpg', status: 'ready', width: 800, height: 600 },
  { id: 'v1', kind: 'video', original_name: 'video.mp4', status: 'ready' },
];

function setup(canUpload = true) {
  vi.mocked(useAuth).mockReturnValue({ can: () => canUpload } as unknown as ReturnType<typeof useAuth>);
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ data: media, next_cursor: null }), { status: 200 })),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('media picker', () => {
  it('toggle chọn nhiều và bỏ chọn đúng id', () => {
    expect(toggleMediaSelection(['i1'], 'v1')).toEqual(['i1', 'v1']);
    expect(toggleMediaSelection(['i1', 'v1'], 'i1')).toEqual(['v1']);
  });
  it('chế độ chọn một thay thế file trước', () => {
    expect(toggleMediaSelection(['i1'], 'v1', true)).toEqual(['v1']);
  });
  it('dialog đóng không gọi API', () => {
    setup();
    render(<MediaPickerDialog open={false} selected={[]} onChange={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });
  it('chọn media ready và báo id ra callback', async () => {
    setup();
    const onChange = vi.fn();
    render(<MediaPickerDialog open selected={[]} onChange={onChange} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /anh.jpg/i }));
    expect(onChange).toHaveBeenCalledWith(['i1']);
  });
  it('Viewer không có nút upload nhưng vẫn chọn file', async () => {
    setup(false);
    render(<MediaPickerDialog open selected={[]} onChange={vi.fn()} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /anh.jpg/i })).toBeTruthy());
    expect(screen.queryByText(/Chọn ảnh\/video để tải lên/i)).toBeNull();
  });
  it('lọc kind=video gửi tham số API', async () => {
    setup();
    render(<MediaPickerDialog open selected={[]} kind="video" onChange={vi.fn()} onClose={vi.fn()} />);
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain('kind=video');
  });
});
