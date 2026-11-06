import guideMarkdown from '../../../../../docs/HUONG-DAN-VAN-HANH.md?raw';

export const FAQS = [
  [
    'Đăng nhập báo khóa 15 phút?',
    'Dừng thử mật khẩu. Chờ đủ 15 phút rồi đăng nhập lại; nếu quên mật khẩu, nhờ Owner/Admin xử lý thay vì thử liên tục.',
  ],
  [
    'Mất ứng dụng xác thực MFA?',
    'Liên hệ Owner để xác minh danh tính và reset MFA theo quy trình nội bộ; sau đó đăng nhập và thiết lập lại QR mới.',
  ],
  [
    'Page hiện limited nghĩa là gì?',
    'Page vẫn tồn tại nhưng thiếu quyền Meta cần thiết. Owner/Admin vào Kết nối Meta, kiểm tra quyền rồi import/recheck Page.',
  ],
  [
    'Khi nào cần “kết nối lại”?',
    'Khi connection ở needs_reconnect, token hết hạn hoặc Meta trả lỗi xác thực. Owner/Admin kết nối lại tài khoản Meta trước khi đăng tiếp.',
  ],
  [
    'Media báo invalid?',
    'File không qua kiểm tra định dạng/xử lý. Dùng jpg/png/webp/gif/mp4/mov đúng định dạng thật và tải lại.',
  ],
  [
    'Publication needs_review là gì?',
    'Hệ thống không xác định chắc kết quả trên Meta. Kiểm tra Page trước; Retry anyway có thể gây đăng trùng.',
  ],
  [
    'Publication failed_retryable xử lý sao?',
    'Có thể thử lại hoặc dời lịch sau khi kiểm tra lỗi. Nếu lỗi quyền/token thì xử lý kết nối trước.',
  ],
  [
    'Disk gần đầy hoặc MEDIA_PATH lỗi?',
    'Owner/Admin mở Quản trị > Health. Không tải media mới cho tới khi dung lượng/thư mục media được xử lý.',
  ],
  [
    'Worker missing nghĩa là gì?',
    'Worker nền không gửi heartbeat nên tác vụ publish/media có thể không chạy. Owner/Admin kiểm tra Health và báo kỹ thuật.',
  ],
  [
    'Báo cáo tuần không về Telegram?',
    'Kiểm tra kênh đang bật, Chat ID, sự kiện digest.weekly và nút Gửi thử báo cáo tuần; xem log nếu gửi lỗi.',
  ],
  [
    'API trả 429?',
    'Bạn đã vượt giới hạn thao tác trong khoảng ngắn. Chờ theo Retry-After rồi thực hiện lại, không bấm lặp liên tục.',
  ],
  [
    'Outbox là gì?',
    'Outbox là hàng đợi bền trong cơ sở dữ liệu để worker xử lý tác vụ nền. Pending tăng lâu hoặc stale là dấu hiệu cần kiểm tra.',
  ],
] as const;

export function guideSections(markdown = guideMarkdown) {
  return markdown
    .split('\n')
    .filter((line) => /^##\s+/u.test(line))
    .map((line) => line.replace(/^##\s+/u, '').trim());
}

export function HelpScreen() {
  const sections = guideSections();
  const href = 'data:text/markdown;charset=utf-8,' + encodeURIComponent(guideMarkdown);
  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-5xl">
        <h1 className="text-2xl font-semibold">Trợ giúp PhoBo</h1>
        <p className="mt-2 text-slate-600">
          Hướng dẫn vận hành được đóng gói cùng ứng dụng, không tải nội dung từ bên ngoài.
        </p>
        <a
          className="mt-4 inline-flex rounded border bg-white px-4 py-2 text-sm font-medium"
          href={href}
          download="HUONG-DAN-VAN-HANH.md"
        >
          Tải hướng dẫn Markdown
        </a>
        <section className="mt-8 rounded-xl border bg-white p-5">
          <h2 className="text-lg font-semibold">Mục lục tài liệu</h2>
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-slate-700">
            {sections.map((section) => (
              <li key={section}>{section}</li>
            ))}
          </ol>
        </section>
        <section className="mt-6 rounded-xl border bg-white p-5">
          <h2 className="text-lg font-semibold">Câu hỏi thường gặp</h2>
          <div className="mt-3 divide-y">
            {FAQS.map(([question, answer]) => (
              <details className="py-3" key={question}>
                <summary className="cursor-pointer font-medium">{question}</summary>
                <p className="mt-2 text-sm text-slate-600">{answer}</p>
              </details>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}

export default HelpScreen;
