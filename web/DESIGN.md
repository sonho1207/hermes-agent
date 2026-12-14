---
version: alpha
name: AURASOFT OS
description: Bàn điều hành nội bộ · TailPanel Light · phiên bản 1.0
colors:
  primary: "#2563EB"
  deep: "#1D4ED8"
  canvas: "#F1F5F9"
  surface: "#FFFFFF"
  ink: "#0F172A"
  muted: "#475569"
  blue: "#EFF6FF"
  green: "#047857"
  mint: "#ECFDF5"
  amber: "#92400E"
  cream: "#FFFBEB"
  red: "#B91C1C"
  rose: "#FEF2F2"
typography:
  title: {fontFamily: Inter, fontSize: 26px, fontWeight: 700, lineHeight: 1.3}
  body: {fontFamily: Inter, fontSize: 14px, fontWeight: 400, lineHeight: 1.5}
  label: {fontFamily: Inter, fontSize: 12px, fontWeight: 600, lineHeight: 1.5}
rounded: {control: 8px, card: 12px, pill: 999px}
spacing: {compact: 8px, regular: 16px, page: 24px}
components:
  page: {backgroundColor: "{colors.canvas}", textColor: "{colors.ink}", typography: "{typography.title}", padding: "{spacing.page}"}
  card: {backgroundColor: "{colors.surface}", textColor: "{colors.muted}", typography: "{typography.body}", rounded: "{rounded.card}", padding: "{spacing.regular}"}
  primary-button: {backgroundColor: "{colors.primary}", textColor: "{colors.surface}", rounded: "{rounded.control}", padding: "{spacing.compact}"}
  primary-button-hover: {backgroundColor: "{colors.deep}", textColor: "{colors.surface}"}
  navigation-active: {backgroundColor: "{colors.blue}", textColor: "{colors.deep}"}
  pending: {backgroundColor: "{colors.cream}", textColor: "{colors.amber}", typography: "{typography.label}", rounded: "{rounded.pill}"}
  success: {backgroundColor: "{colors.mint}", textColor: "{colors.green}"}
  blocked: {backgroundColor: "{colors.rose}", textColor: "{colors.red}"}
---

## Overview
AURASOFT OS giúp anh Sơn thấy việc cần quyết, việc bị vướng và người phụ trách trước khi mở chi tiết. Mẫu CRM định hướng Tổng quan; mẫu Invoices định hướng bảng phê duyệt. Không sao chép dữ liệu kinh doanh minh họa.

## Colors
Nền xám xanh phân biệt vùng làm việc với thẻ trắng. Xanh dương dành cho điều hướng và hành động chính. Xanh lá: đã duyệt; vàng: cần quyết hoặc sửa; đỏ: từ chối hoặc vướng. Luôn kèm chữ. Độ tương phản chữ thường tối thiểu 4,5:1. Viền thẻ #E2E8F0, ô nhập #CBD5E1.

## Typography
Inter hỗ trợ tiếng Việt, dự phòng system-ui. Tiêu đề 26 px, tiêu đề khối 16–18 px, nội dung 14 px, thông tin phụ 12–13 px. Số liệu canh đều chữ số. Chỉ mã, nhật ký và terminal dùng monospace. Không viết hoa toàn bộ nội dung dài.

## Layout
Menu trắng, biểu tượng nét mảnh, mục hiện tại nền xanh nhạt có vạch trái. Giữ chuyển bot, chuông và số chờ toàn cục. Nội dung: tiêu đề → mô tả phạm vi → chỉ số → bộ lọc → dữ liệu. Khoảng cách theo bội 4 px. Bốn thẻ trên màn rộng, hai trên điện thoại; dưới 730 px vùng bảng chuyển thành dòng nhiều tầng. Chỉ bảng Kanban được cuộn ngang cục bộ. Không để cột trống chờ chọn.

## Elevation & Depth
Thẻ viền mảnh, bóng nhẹ; chỉ dùng bóng mạnh hơn cho menu nổi và hộp thoại. Không đặt thẻ lồng nhau nếu có thể tách bằng đường kẻ.

## Shapes
Bo 8 px cho điều khiển, 12 px cho thẻ, hình viên thuốc cho trạng thái. Chừa khoảng trống cho chữ dài và dấu tiếng Việt.

## Components
- Hệ thống và Cấu hình: `src/themes/admin-light.css`, chỉ nạp cùng TailPanel Light. Đánh dấu `data-os-admin` ở khung trang; menu nổi và hộp thoại được áp dụng theo trang đang mở. Dùng nút chính cho Create/Save, outlined cho tác vụ phụ, ghost cho biểu tượng và destructive cho thao tác nguy hiểm. Kích thước tối thiểu nút và trường 40 px (44 px khi chiều rộng ≤ 700 px); nhãn 13 px, nội dung 14 px, bộ chuyển trạng thái và checkbox giữ đúng hình dạng. Không thay hành vi xác nhận, che khóa, dữ liệu nhật ký hay YAML.
- Nghiệm thu theo từng đường dẫn, kiểm cả ô chọn khi mở, modal tạo và đóng không lưu, điều hướng khỏi trang quản trị và thao tác bàn phím. Phân biệt nội dung tải thành công với khung chờ dữ liệu; không coi màn hình không có nút là bằng chứng đã kiểm nút.
- Kanban (`src/themes/kanban-light.css`): nút và bộ lọc cao 40 px, 44 px ở màn hình hẹp. Chữ 14 px, nhãn 13 px không ép in hoa, checkbox 16 px cách chữ 8 px. Form 540 px, tạo việc 680 px, giới hạn theo màn hình; lề trong 24 px, 16 px trên điện thoại. Cancel là nút phụ, Create/Save là nút chính, nút chưa dùng được màu xám. Kiểm tra cả New board, Settings, New task khi trống và khi có dữ liệu.
- Nút chính xanh chữ trắng; nút phụ trắng, chữ #334155, viền nhẹ. Rê chuột đổi nền, focus bàn phím có viền xanh 2 px. Vô hiệu hóa khi đang gửi. Không gắn màu chính cho thao tác phá hủy. Ưu tiên vùng chạm 44 px trên điện thoại.
- Tổng quan: phân biệt số yêu cầu với số thẻ Kanban. Biểu đồ thể hiện phân bố hiện tại, không suy ra tăng trưởng. Số 0 khác đang tải (…) và không tải được (—).
- Phê duyệt: tìm không phân biệt dấu, lọc theo bot; bộ lọc không đổi tổng chờ. Dòng mở tại chỗ, giữ liên kết đến đúng phiên bản. Có trạng thái không có dữ liệu, không khớp và thử lại. Xác nhận trước quyết định; không đổi quyền theo bot.
- Kiểm thử: bàn phím, thao tác mở/thu, đổi bộ lọc, tiếng Việt, lỗi tải, 390 và 1366 px. Bảo toàn đăng nhập, đường dẫn, theme khác và vùng mã.

## Do's and Don'ts
Dùng nguồn số liệu có thật và ghi rõ phạm vi. Không báo số 0 khi mất kết nối, không làm giả biểu đồ, không biến việc xem thành phê duyệt. Khi thêm trang, tái sử dụng token và kiểm lại độ tương phản cùng giao diện hẹp.
