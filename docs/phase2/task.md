# Phase 2: công việc

| Mã | Việc | Phụ trách | Tuần | Tình trạng |
|---|---|---|---|---|
| F1 | Vai trò Operator, Auditor | TV2 | 7 | Xong (#7) |
| F2 | Audit log | TV2 | 7 | Xong (#8) |
| F3 | Khóa, mở tài khoản ngân hàng | TV2 | 7 | Xong (#9) |
| F4 | Lưu giao dịch thất bại | TV3 | 7 | Xong (#12) |
| | API tra cứu tài khoản cho Operator | TV2 | 8 | Issue #11 |
| | Nạp tiền mô phỏng | Cần chốt | 8 | Chưa làm |
| | Job quét giao dịch treo | TV1 | 8 | Xong (#15). Worker chạy mỗi 5 phút (#26) |
| F5 | Outbox và worker | TV3 | 8 | Xong: bảng outbox và ghi sự kiện (#14), worker (#23). Còn service worker trong docker compose (TV5 hỗ trợ) |
| F6 | Luật phát hiện bất thường | TV3 | 8 | Bảng `fraud_flags`, 4 luật và handler trong worker xong (#29). API cho Operator xong (#33). Gọi dịch vụ chấm điểm, bộ ngắt mạch, ghi `ML_ANOMALY` đang review (`feat/fraud-scoring-client`) |
| F7 | Đối soát | TV1 | 8 | Xong (#15). Worker chạy mỗi ngày, chạy bù khi khởi động (#26) |
| F8 | Màn hình Operator, Auditor | TV4 | 8 | Chưa làm |
| F9 | Rate limit, khóa đăng nhập | TV2 | 9 | Chưa làm |
| F10 | Threat model | TV2, TV5 | 9 | Chưa làm |
| | Test 1.000 lệnh đồng thời | TV3 | 10 | Đang review (`feat/concurrent-transfer-test`): `npm run load:concurrent`, 8 kiểm tra nhất quán đạt, không có deadlock. Kết quả thô (CSV, JSON) gửi TV1. Xem [backend/README.md](../../backend/README.md#test-chuyển-tiền-đồng-thời) |
| | Phân tích kết quả load test | TV1 | 10 | Chưa làm |
| | Dữ liệu giả lập cho AI | TV3 | 11 | Xong: `ai/data/generate.py` (#36), nạp CSV vào DB và e2e so khớp Python với SQL (#37) |
| | Isolation Forest, dịch vụ chấm điểm | TV1, TV3 | 11 | Đang làm (`feat/ai-scoring-service`): đặc trưng offline khớp SQL của F6, dịch vụ `/score` chạy với model tạm, image và job CI. Chờ dữ liệu giả lập để huấn luyện model thật. Xem [ai/README.md](../../ai/README.md) |
| | Đánh giá AI, ADR 008 | TV1 | 11 | Chưa làm |
| | Hạn mức theo ngày (làm thêm) | Cần chốt | 12 | Nếu dư thời gian |
