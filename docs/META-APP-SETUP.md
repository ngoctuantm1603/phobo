# Thiết lập Meta App cho PhoBo

Tài liệu này dành cho TGĐ/developer tạo Meta App và đưa credential vào PhoBo mà không gửi secret qua chat. Nội dung được đối chiếu với tài liệu **Meta for Developers hiện hành ngày 07/11/2026**. Giao diện Meta có thể đổi tên mục; nếu tên nút khác, bám theo use case và sản phẩm được dẫn nguồn bên dưới.

## 1. Đăng nhập Meta for Developers

1. Đăng nhập tài khoản Facebook sẽ quản trị app tại [Meta for Developers](https://developers.facebook.com/).
2. Nếu tài khoản chưa là developer, hoàn tất đăng ký developer trước khi tạo app.
3. Mở [App Dashboard](https://developers.facebook.com/apps/).

Nguồn Meta: [Register as a Meta Developer](https://developers.facebook.com/documentation/development/register) · [Create an App with Meta](https://developers.facebook.com/documentation/development/create-an-app).

## 2. Tạo app cho quản lý Facebook Page và gắn Business Portfolio TDH

1. Chọn **Create App**.
2. Ở luồng hiện hành, chọn use case **Manage everything on your Page** (hoặc use case Page tương đương mà Meta thay tên sau này). Meta mô tả use case này là luồng cấp các quyền Page như `pages_show_list`; Facebook Login for Business có thể được thêm tự động.
3. Ở bước **Business**, chọn Business Portfolio của TDH. Nếu Meta hiển thị luồng app type cũ, chọn app loại **Business**.
4. Kiểm tra lại app details, use case, Business Portfolio rồi vào dashboard.

Nguồn Meta: [Create an App — use cases và Business Portfolio](https://developers.facebook.com/documentation/development/create-an-app) · [Facebook Login for Business — requirements](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business).

## 3. Bật Facebook Login for Business

1. Trong App Dashboard, mở **Use cases/Products**.
2. Nếu **Facebook Login for Business** đã được Meta thêm cùng use case Page, mở phần cấu hình của sản phẩm đó. Nếu chưa có, thêm **Facebook Login for Business** hoặc sản phẩm đăng nhập business tương đương mà Meta đang cung cấp cho use case này.
3. PhoBo dùng user access token cho luồng người dùng chủ động kết nối và đăng nội dung từ ứng dụng.

Nguồn Meta: [Facebook Login for Business](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business) · [Create an App — sản phẩm có thể được thêm theo use case](https://developers.facebook.com/documentation/development/create-an-app).

## 4. Khai báo Valid OAuth Redirect URI chính xác

Trong cấu hình Facebook Login, thêm đúng URI PhoBo sẽ gửi trong OAuth:

```text
# local
http://localhost:3000/api/v1/meta/connect/callback

# production sau Caddy — dùng public domain HTTPS, không thêm :3000
https://<domain>/api/v1/meta/connect/callback
```

Meta Strict Mode yêu cầu redirect URI **khớp chính xác toàn bộ URI**. Không tự thêm/bớt dấu `/`, path hay query. Production dùng HTTPS. Giá trị đang chạy phải trùng `META_REDIRECT_URI` trong `.env` của API.

Nguồn Meta: [Facebook Login Security — Valid OAuth Redirect URIs và exact match](https://developers.facebook.com/documentation/facebook-login/security).

## 5. Chỉ cấp các quyền PhoBo thực sự dùng

Quyền dưới đây được đối chiếu với `packages/meta-adapter/src/core.ts`:

| Nhu cầu                                      | Quyền                                                                                                 | Giai đoạn                                            |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Liệt kê Page tài khoản quản lý               | [`pages_show_list`](https://developers.facebook.com/docs/permissions#pages_show_list)                 | Bắt buộc                                             |
| Đọc Page và dữ liệu phục vụ insights         | [`pages_read_engagement`](https://developers.facebook.com/docs/permissions#pages_read_engagement)     | Bắt buộc                                             |
| Đọc insights                                 | [`read_insights`](https://developers.facebook.com/docs/permissions#read_insights)                     | Bắt buộc                                             |
| Đăng bài lên Page                            | [`pages_manage_posts`](https://developers.facebook.com/docs/permissions#pages_manage_posts)           | Bắt buộc                                             |
| Quản lý tương tác/bình luận                  | [`pages_manage_engagement`](https://developers.facebook.com/docs/permissions#pages_manage_engagement) | Chỉ Phase 2                                          |
| Đọc nội dung người dùng để quản lý tương tác | [`pages_read_user_content`](https://developers.facebook.com/docs/permissions#pages_read_user_content) | Chỉ Phase 2, đi cùng capability hiện tại của adapter |

Không xin thêm quyền ngoài nhu cầu. Meta yêu cầu ứng dụng chỉ chọn các permission cần thiết và có thể yêu cầu review cho quyền truy cập dữ liệu không thuộc tài sản app/business đang quản lý.

Nguồn Meta: [Permissions Reference](https://developers.facebook.com/documentation/development/permissions) · [Facebook Login for Business — supported permissions](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business).

## 6. Lấy App ID/App Secret và lưu ngoài repo

1. Vào **App Dashboard → Settings → Basic**.
2. Copy **App ID**.
3. Hiện/copy **App Secret** chỉ trên máy của người có quyền quản trị app.
4. Lưu secret vào secret manager hoặc file `.env` trên máy chạy PhoBo. `.env` đã bị gitignore; **không commit secret thật**.
5. Không gửi App Secret qua ChatGPT, chat nội bộ, Telegram hoặc email.

Nguồn Meta: [App Dashboard — Basic Settings, App ID và App Secret](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/basic-settings).

## 7. Smoke nội bộ trước, App Review sau khi cần người dùng thường

Trong giai đoạn development/smoke, dùng tài khoản có **role trên app** và Page/Business mà tài khoản đó có quyền quản lý. Meta nêu rõ App Review không bắt buộc nếu app chỉ được dùng bởi người có role trên app; các permission chưa được duyệt chỉ dùng được với app users có role.

Khi production phục vụ người không có role trên app/Business đã claim app, thực hiện **App Review/Advanced Access** và Business Verification nếu Meta yêu cầu. Không chuyển app sang Live rồi dùng người dùng thường trước khi các quyền cần thiết được duyệt.

Nguồn Meta: [App Review process](https://developers.facebook.com/documentation/resp-plat-initiatives/individual-processes/app-review) · [App Roles](https://developers.facebook.com/documentation/development/build-and-test/app-roles) · [Facebook Login for Business — Advanced Access](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business).

## 8. Điền env trên máy chạy PhoBo

Copy `.env.example` thành `.env` trên đúng máy/môi trường chạy API và worker, rồi điền giá trị thật **tại máy đó**:

```dotenv
META_APP_ID=<app-id>
META_APP_SECRET=<app-secret>
META_GRAPH_VERSION=v26.0
META_REDIRECT_URI=http://localhost:3000/api/v1/meta/connect/callback
WEB_PUBLIC_URL=http://localhost:5173
META_SCOPES=pages_show_list,pages_read_engagement,pages_manage_posts,read_insights
```

Production sau Caddy thay `META_REDIRECT_URI` bằng URI HTTPS trên public domain đã khai báo ở bước 4, không dùng cổng nội bộ `:3000`. Mặc định Phase 1 chỉ xin 4 quyền `pages_show_list,pages_read_engagement,pages_manage_posts,read_insights`; khi bật Phase 2 mới thêm `pages_manage_engagement,pages_read_user_content`. `META_GRAPH_VERSION` vẫn giữ `v26.0` cho tới khi hoàn tất đánh giá [`meta-watch/V27-IMPACT.md`](./meta-watch/V27-IMPACT.md) và smoke thật. Sau khi sửa env, khởi động lại API và worker bằng quy trình vận hành của môi trường đó.

Nguồn Meta: [Login Security — redirect URI](https://developers.facebook.com/documentation/facebook-login/security) · [Permissions Reference](https://developers.facebook.com/documentation/development/permissions) · [Graph API versioning/changelog](https://developers.facebook.com/docs/graph-api/changelog/versions/).

## 9. Rollback Meta mà vẫn giữ PhoBo hoạt động

Nếu credential sai hoặc cần tắt tích hợp Meta, bỏ `META_APP_ID` và `META_APP_SECRET` khỏi env rồi khởi động lại API/worker. PhoBo vẫn boot; adapter Meta chuyển về trạng thái chưa cấu hình và thao tác kết nối/provider sẽ báo `META_NOT_CONFIGURED` thay vì gọi Meta.

Nếu App Secret có khả năng bị lộ, reset ngay tại **Settings → Basic**, thay secret tại secret manager/env và khởi động lại service liên quan.

Nguồn Meta: [Basic Settings — bảo vệ/reset App Secret](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/basic-settings) · [Facebook Login Security](https://developers.facebook.com/documentation/facebook-login/security).

## Checklist 10 dòng trước khi smoke

- [ ] Đăng nhập đúng tài khoản Meta có role trên app.
- [ ] App dùng use case quản lý Page/Business phù hợp và đã gắn Business Portfolio TDH.
- [ ] Facebook Login for Business (hoặc sản phẩm tương đương hiện hành) đã được bật.
- [ ] Local/prod Valid OAuth Redirect URI khớp chính xác `META_REDIRECT_URI`.
- [ ] Các quyền Phase 1 (`pages_show_list`, `pages_read_engagement`, `read_insights`, `pages_manage_posts`) đã sẵn sàng.
- [ ] Nếu smoke Phase 2, thêm `pages_manage_engagement` và `pages_read_user_content`.
- [ ] App ID/App Secret chỉ nằm trong secret manager/`.env` trên máy chạy, không có trong Git/chat/email.
- [ ] `META_GRAPH_VERSION=v26.0` trước smoke đầu tiên.
- [ ] API và worker đã khởi động lại sau khi đổi env.
- [ ] Tài khoản smoke có quyền quản trị Page test sẽ import.

### Lỗi thường gặp

| Triệu chứng                                         | Kiểm tra                                                                                                                           |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `redirect_uri` mismatch                             | So sánh từng ký tự giữa `META_REDIRECT_URI` và **Valid OAuth Redirect URIs**; kiểm tra scheme, domain, port, path và dấu `/` cuối. |
| OAuth thiếu quyền / import Page rỗng                | Kiểm tra permission trong use case/login và role của tài khoản trên app/Page.                                                      |
| Development chạy được nhưng Live lỗi với người khác | Kiểm tra App Review/Advanced Access và Business Verification cho các permission cần dùng.                                          |
| Không thấy Page cần import                          | Tài khoản đăng nhập phải có quyền quản lý Page/Business đó và phải cấp đủ quyền trong OAuth.                                       |
| PhoBo báo `META_NOT_CONFIGURED`                     | Kiểm tra `META_APP_ID`, `META_APP_SECRET`, restart API/worker rồi thử lại. Không dán secret vào ticket/chat để nhờ kiểm tra.       |

Khi API va web chay khac origin o local, dat WEB_PUBLIC_URL=http://localhost:5173 de callback OAuth quay lai frontend; bo bien nay neu Caddy cung origin. Chi chap nhan URL http(s) va khong doc origin tu query.
