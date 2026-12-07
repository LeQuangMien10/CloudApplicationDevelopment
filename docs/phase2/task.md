# Phase 2: công việc

| Mã | Việc | Phụ trách | Tuần | Tình trạng |
|---|---|---|---|---|
| F1 | Vai trò Operator, Auditor | TV2 | 7 | Xong (#7) |
| F2 | Audit log | TV2 | 7 | Xong (#8) |
| F3 | Khóa, mở tài khoản ngân hàng | TV2 | 7 | Xong (#9) |
| F4 | Lưu giao dịch thất bại | TV3 | 7 | Xong (#12) |
| | API tra cứu tài khoản cho Operator | TV2 | 8 | Xong (#17) |
| | Nạp tiền mô phỏng | TV2 | 8 | Xong (#32), kèm hạn mức 1 tỷ đồng mỗi giao dịch cho cả nạp và chuyển |
| | Job quét giao dịch treo | TV1 | 8 | Xong (#15). Worker chạy mỗi 5 phút (#26) |
| F5 | Outbox và worker | TV3 | 8 | Xong: bảng outbox và ghi sự kiện (#14), worker (#23), service worker trong docker compose (#42) |
| F6 | Luật phát hiện bất thường | TV3 | 8 | Bảng `fraud_flags`, 4 luật và handler trong worker xong (#29). API cho Operator xong (#33). Gọi dịch vụ chấm điểm, bộ ngắt mạch, ghi `ML_ANOMALY` xong (#40) |
| F7 | Đối soát | TV1 | 8 | Xong (#15). Worker chạy mỗi ngày, chạy bù khi khởi động (#26) |
| F8 | Màn hình Operator, Auditor | TV4 | 8 | Xong (#34). Tab cảnh báo bất thường và nạp tiền đang làm (`feat/frontend-operator`) |
| F9 | Rate limit, khóa đăng nhập | TV2 | 9 | Xong (#18, #27) |
| F10 | Threat model | TV2, TV5 | 9 | Xong (#19). Bảo trì có vết audit và ma trận phân quyền xong (#35) |
| | Test 1.000 lệnh đồng thời | TV3 | 10 | Đang review (`feat/concurrent-transfer-test`): `npm run load:concurrent`, 5 lần chạy đạt đủ 8 kiểm tra nhất quán, không có deadlock. Kết quả: [ket-qua-chuyen-tien-dong-thoi.md](ket-qua-chuyen-tien-dong-thoi.md), file thô (CSV, JSON) gửi TV1 |
| | Phân tích kết quả load test | TV1 | 10 | Đo ở local xong (`feat/load-test-k6`): đạt mục tiêu SRS ở 1×, 5×, 10×, ngưỡng một instance khoảng 200 request/giây, nghẽn ở CPU Node. Còn chạy lại trên EC2. Xem [ket-qua-load-test.md](ket-qua-load-test.md) |
| | Dữ liệu giả lập cho AI | TV3 | 11 | Xong: `ai/data/generate.py` (#36), nạp CSV vào DB và e2e so khớp Python với SQL (#37) |
| | Isolation Forest, dịch vụ chấm điểm | TV1, TV3 | 11 | Đặc trưng offline, dịch vụ `/score`, image và job CI xong (#31), worker gọi dịch vụ xong (#40). Huấn luyện trên dữ liệu giả lập xong (#41), service `scoring` trong compose (#44). Xem [ai/README.md](../../ai/README.md) |
| | Đánh giá AI, ADR 008 | TV1 | 11 | Xong (#41): [ai-danh-gia.md](ai-danh-gia.md), [ADR 008](../adr/008-luat-ket-hop-isolation-forest.md) |
| | Hạn mức theo ngày (làm thêm) | Cần chốt | 12 | Nếu dư thời gian |
