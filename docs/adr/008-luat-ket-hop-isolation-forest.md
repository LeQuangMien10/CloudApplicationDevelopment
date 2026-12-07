# ADR-008: Phát hiện bất thường bằng luật kết hợp Isolation Forest, không dùng LLM

- Trạng thái: Đề xuất, chờ nhóm chốt
- Ngày: 07/12/2026
- Người viết: TV1

## Bối cảnh

UC7 cần chấm từng giao dịch chuyển khoản để Operator xem các giao dịch đáng ngờ. Tải khoảng 10.000 giao dịch mỗi ngày. Chấm điểm không được làm chậm hay làm hỏng chuyển tiền: giao dịch đã commit rồi mới chấm, qua outbox và worker (ADR 003, ADR 007).

Ràng buộc chính là thời gian của Operator. Mỗi cảnh báo sai tốn một lượt xem, nên số cảnh báo sai quan trọng hơn việc bắt thêm vài phần trăm.

Phạm vi là **giám sát sau giao dịch**: phát hiện để Operator điều tra, khóa tài khoản, tra soát. Ngăn tiền đi trước khi chuyển, như xác thực sinh trắc học theo Quyết định 2345/QĐ-NHNN hay cảnh báo tài khoản nhận theo kiểu SIMO, nằm ngoài ADR này ([ai-danh-gia.md](../phase2/ai-danh-gia.md) mục 8).

Nhóm không có nhãn gian lận thật. Dữ liệu để huấn luyện và đánh giá là dữ liệu giả lập có nhãn do nhóm sinh ([ai.md](../phase2/ai.md) mục 3).

## Các phương án

1. **Chỉ luật cố định:** 4 luật F6 (`LARGE_AMOUNT`, `HIGH_VELOCITY`, `NEW_PAYEE_LARGE`, `DRAIN_ACCOUNT`).
2. **Luật kết hợp Isolation Forest:** giữ 4 luật, thêm model không giám sát chấm điểm trên 12 đặc trưng. Cảnh báo khi trúng luật hoặc điểm vượt ngưỡng.
3. **Model học có giám sát**, ví dụ gradient boosting trên nhãn gian lận.
4. **LLM đọc từng giao dịch** rồi trả lời có đáng ngờ không.

## Quyết định

Chọn phương án 2. Ngưỡng của model chọn sao cho model gắn cờ thêm không quá 5 trên 1.000 giao dịch bình thường **mà luật không bắt**.

## Lý do

Số liệu trên dữ liệu giả lập, chi tiết ở [ai-danh-gia.md](../phase2/ai-danh-gia.md):
- So với chỉ luật, kết hợp model tăng recall từ 0,454 lên 0,558 và recall theo mẫu từ 0,535 lên 0,622 (seed 42). Hai seed khác cho kết quả cùng chiều, tăng 10 đến 24 điểm.
- Đổi lại có thêm khoảng 5 đến 9 cảnh báo sai trên 1.000 giao dịch bình thường. Precision không giảm.
- Phần tăng nằm đúng chỗ luật bỏ sót: bắt được các mẫu tài khoản trung gian nhận tiền từ nhiều người rồi chuyển đi (`MULE_FAN_IN`), và một phần giao dịch lệch nhẹ nhiều chỉ số cùng lúc (`SUBTLE_COMBO`).

Ngoài số liệu:
- **Giải thích được, kết quả xác định:** cùng giao dịch luôn ra cùng điểm. Cảnh báo của luật nói rõ lý do; điểm model đi kèm 12 đặc trưng mà Operator xem lại được.
- **Nhanh và rẻ:** khoảng 15 ms mỗi lần chấm, chạy trên CPU, container khoảng 100 MB RAM, không tốn chi phí theo lượt gọi.
- **Dữ liệu không ra ngoài:** dịch vụ chỉ nghe trong mạng nội bộ của docker, chỉ nhận 12 con số, không nhận tên, số tài khoản hay nội dung chuyển khoản.
- **Không cần nhãn thật:** Isolation Forest học hành vi chung từ dữ liệu không nhãn. Nhãn chỉ dùng để chọn ngưỡng và đánh giá.
- **Lỗi không lan sang chuyển tiền:** dịch vụ chấm điểm tắt hay chậm thì worker vẫn gắn cờ bằng luật, có bộ ngắt mạch (#40).

**Vì sao không chọn phương án 1:** luật cố định không bắt được 3 loại bất thường được thiết kế để nằm dưới mọi ngưỡng (`MULE_FAN_IN`, `ODD_HOUR_LARGE`, `SUBTLE_COMBO`), recall của luật với 3 loại này bằng 0.

**Vì sao không chọn phương án 3:** không có nhãn gian lận thật. Huấn luyện có giám sát trên nhãn giả lập chỉ học lại đúng các quy tắc nhóm đã dùng để sinh dữ liệu, kết quả đánh giá sẽ đẹp nhưng không có ý nghĩa.

**Vì sao không chọn phương án 4:**
- Kết quả không xác định: cùng giao dịch có thể ra câu trả lời khác nhau, khó kiểm toán và khó giải thích với khách hàng.
- Chậm và tốn chi phí theo từng giao dịch, với 10.000 giao dịch mỗi ngày.
- Phải gửi dữ liệu tài chính ra dịch vụ bên ngoài.
- Nội dung chuyển khoản do khách tự gõ, nên có rủi ro prompt injection: kẻ gian ghi nội dung để LLM bỏ qua giao dịch.
- Bài toán là phát hiện điểm lạ trên các con số, việc mà một model thống kê nhỏ làm tốt, nhanh và rẻ hơn LLM.

## Đánh đổi

- **Model chỉ thấy "lạ" so với hành vi chung, không hiểu ngữ cảnh.** Giao dịch lớn bất thường nhưng hợp lệ (mua nhà) vẫn bị gắn cờ, mẫu gian lận giống hành vi bình thường thì không bắt được.
- **Ngưỡng cần chọn lại khi hành vi thay đổi.** Model huấn luyện lúc build image, không tự học lại. Ngưỡng hiện chọn trên 5 ngày, khoảng 3.500 giao dịch bình thường, nên cảnh báo sai thực tế có thể lệch mục tiêu (tới 8,8 trên 1.000 ở một seed).
- **Số liệu chỉ có giá trị trên dữ liệu giả lập.** Luật, model và dữ liệu cùng dựa trên giả định của nhóm về hành vi khách hàng.
- **Model và luật có thể gắn cờ cùng một giao dịch.** Operator thấy 2 mục cảnh báo cho 1 giao dịch. Không tốn thêm lượt xem, nhưng danh sách dài hơn.
- **Phát hiện sau khi tiền đã đi.** Với lừa đảo chuyển khoản, cảnh báo chỉ giúp tra soát và chặn tài khoản nhận cho các giao dịch sau, không giữ lại được giao dịch đã chuyển.
- **Nhãn thật đến trễ vài tuần.** Khi chạy thật, ngưỡng chỉnh theo precision từ quyết định của Operator (`GET /api/operator/fraud-flags/stats`), không đợi nhãn gian lận.
- **Thêm một dịch vụ để vận hành:** image khoảng 570 MB, cần thêm vào docker compose và giám sát.
