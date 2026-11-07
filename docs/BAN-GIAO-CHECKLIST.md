# Checklist bàn giao PhoBo

Điền Ngày, Người kiểm tra và Kết quả (Đạt/Không đạt/Chờ) cho từng dòng trước khi TGĐ ký nghiệm thu.

|   # | Kiểm tra                                                                                              | Ngày | Người | Kết quả |
| --: | ----------------------------------------------------------------------------------------------------- | ---- | ----- | ------- |
|   1 | Đăng nhập bằng tài khoản hợp lệ                                                                       |      |       |         |
|   2 | Owner/Admin bị yêu cầu bật MFA khi chưa cấu hình                                                      |      |       |         |
|   3 | MFA challenge đăng nhập lại thành công                                                                |      |       |         |
|   4 | Xem và thu hồi một phiên đăng nhập                                                                    |      |       |         |
|   5 | Mời thành viên và xác nhận vai trò đúng                                                               |      |       |         |
|   6 | Kết nối tài khoản Meta — [setup](./META-APP-SETUP.md), [smoke](./SMOKE-META.md) — **chờ META_APP_ID** |      |       | Chờ     |
|   7 | Import Page thật từ Meta — [smoke](./SMOKE-META.md) — **chờ META_APP_ID**                             |      |       | Chờ     |
|   8 | Gán nhóm/tag cho Page                                                                                 |      |       |         |
|   9 | Cấp grant view/publish/approve/analytics theo Page                                                    |      |       |         |
|  10 | Upload ảnh và thấy media chuyển ready                                                                 |      |       |         |
|  11 | Tạo nội dung và gửi duyệt                                                                             |      |       |         |
|  12 | Duyệt nội dung, kiểm tra version/variant                                                              |      |       |         |
|  13 | Tạo campaign bằng wizard 4 bước và preview                                                            |      |       |         |
|  14 | Generate publication và thấy trên lịch tuần                                                           |      |       |         |
|  15 | Đăng thật 1 bài text — [smoke](./SMOKE-META.md) — **chờ META_APP_ID**                                 |      |       | Chờ     |
|  16 | Hủy/dời một lịch đăng và kiểm tra trạng thái                                                          |      |       |         |
|  17 | Xem Insights, Δ %, brand/nhóm và export                                                               |      |       |         |
|  18 | Gửi thử báo cáo tuần Telegram                                                                         |      |       |         |
|  19 | Kiểm tra Health: DB/Redis/Disk/Worker/Outbox                                                          |      |       |         |
|  20 | Chạy backup + restore-test và đối chiếu dữ liệu/media                                                 |      |       |         |

**TGĐ nghiệm thu:** ____________________ **Ngày:** ____________________

Ba dòng Meta (#6, #7, #15) chỉ chuyển từ **Chờ** sang **Đạt** sau khi đã cấu hình credential ngoài repo và hoàn tất [`SMOKE-META.md`](./SMOKE-META.md).
