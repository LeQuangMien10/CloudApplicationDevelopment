# Mô hình chi phí và chi phí mỗi giao dịch

Phụ trách: TV5 Hiếu, TV1 Miền hỗ trợ. Việc tuần 12 ([task.md](task.md)).

**Chỉ tiêu ([SRS](../srs/README.md)):** dưới **30 USD/tháng** khi chạy demo. Đo bằng chi phí tháng và chi phí trên 1.000 giao dịch.

**Kết luận ngắn:**
- Chạy liên tục 24/7: ước tính khoảng **25 USD/tháng**, đạt chỉ tiêu.
- Chỉ bật máy khi làm việc và demo (khoảng 60 giờ/tháng): khoảng **7 USD/tháng**.
- Phần lớn chi phí là EC2 và IPv4 công khai. Backup S3, secret SSM và CI không đáng kể.
- Production chỉ có 2 giao dịch trong tháng 11, nên chi phí mỗi giao dịch thực tế rất cao (khoảng 12 USD/giao dịch) vì máy gần như chạy không. Ở tải giờ cao điểm theo SRS, mỗi 1.000 giao dịch chỉ tốn khoảng **0,003 USD**.
- Cost Explorer của tài khoản hiện 0 USD: nhóm không phải trả tiền (mục 5).

> Số thật lấy ngày 09/12/2026: Cost Explorer (mục 5) và số giao dịch trên DB production.

## 1. Thành phần tốn tiền

Vùng `ap-southeast-2` (Sydney), giá on-demand, Linux. Giá tra ngày 09/12/2026; trước khi nộp đối chiếu lại trên trang giá AWS (EC2, EBS, VPC, S3).

| Thành phần | Cấu hình (infra/terraform) | Đơn giá | 24/7 (730 giờ) | Chỉ bật 60 giờ |
|---|---|---|---|---|
| EC2 `t3.small` | 2 vCPU, 2 GB RAM, chạy cả stack docker compose | 0,0264 USD/giờ | 19,27 | 1,58 |
| EBS gp3 | 20 GB, mã hóa | 0,096 USD/GB-tháng | 1,92 | 1,92 (tính cả khi máy tắt) |
| IPv4 công khai (Elastic IP) | 1 địa chỉ | 0,005 USD/giờ | 3,65 | 3,65 (tính cả khi máy tắt) |
| S3 backup | `pg_dump` mỗi giờ, giữ 7 ngày: 168 bản × vài MB, dưới 1 GB | 0,025 USD/GB-tháng, 0,0055 USD/1.000 PUT | < 0,05 | < 0,05 |
| SSM Parameter Store | 4 tham số Standard, SecureString dùng key `aws/ssm` | Miễn phí | 0 | 0 |
| Data transfer ra Internet | Demo vài GB/tháng | 100 GB đầu mỗi tháng miễn phí | 0 | 0 |
| DuckDNS, Let's Encrypt, GitHub Actions (repo public), UptimeRobot | | Miễn phí | 0 | 0 |
| **Tổng** | | | **≈ 24,9 USD** | **≈ 7,2 USD** |

Ghi chú:
- **CPU credit của `t3`:** T3 mặc định chạy chế độ *unlimited*. Mức nền là 20% mỗi vCPU, tức khoảng 0,4 vCPU cho cả máy. Dùng vượt mức nền lâu thì trả thêm 0,05 USD cho mỗi vCPU-giờ vượt. Lúc nhàn rỗi và khi demo, máy nằm dưới mức nền nên không tốn thêm. Chạy load test 5× hoặc 10× trong vài phút thì tốn vài cent. Nếu chạy tải 5× liên tục cả tháng, phần vượt có thể lên khoảng 15 đến 20 USD. Khi đó `t3.medium` hoặc `c7i.large` rẻ hơn tính theo giao dịch (xem mục 4).
- **Không có trong bảng vì không dùng:** RDS, ALB, NAT Gateway, CloudFront, CloudWatch Logs. Riêng ALB và NAT Gateway mỗi thứ đã khoảng 18 đến 40 USD/tháng. Đây là lý do chính ADR 006 chọn một máy EC2.
- **Free tier:** tài khoản AWS mới có thể có credit hoặc free tier, làm hóa đơn thực tế thấp hơn bảng. Báo cáo ghi chi phí theo giá niêm yết để so sánh được, và ghi riêng số tiền thực trả.

## 2. So sánh với phương án managed (ADR 006, phương án 1)

Ước tính cùng vùng, cấu hình nhỏ nhất:

| Thành phần | USD/tháng (24/7) |
|---|---|
| ECS Fargate: backend, worker, scoring, frontend, mỗi task 0,25 vCPU, 0,5 GB | ≈ 45 |
| RDS PostgreSQL `db.t4g.micro`, 20 GB, Single-AZ | ≈ 18 |
| ALB | ≈ 20 |
| NAT Gateway (task ở subnet private) | ≈ 40 |
| **Tổng** | **≈ 120 USD**, gấp khoảng 5 lần, vượt chỉ tiêu 30 USD |

Đổi lại, phương án managed có backup tự động, Multi-AZ nếu trả thêm, và scale ngang. Với tải và ngân sách của đồ án, một máy EC2 là đủ (xem [SLO](slo.md): mục tiêu 99,5%).

## 3. Chi phí mỗi giao dịch

**Giao dịch** ở đây là một lệnh chuyển tiền completed. Tỷ lệ request lấy theo [load test](../phase2/ket-qua-load-test.md): 30% chuyển tiền, 70% đọc.

Công thức:

```
chi phí / 1.000 giao dịch = chi phí tháng (USD) ÷ (số giao dịch trong tháng ÷ 1.000)
```

Chi phí máy gần như cố định, không đổi theo số giao dịch, nên con số này phụ thuộc chủ yếu vào lượng tải:

| Kịch bản (máy chạy 24/7, 24,9 USD/tháng) | Request/giây trung bình | Giao dịch/tháng | USD / 1.000 giao dịch |
|---|---|---|---|
| Tải thật trên production, 11/2026 (đo 09/12) | ≈ 0 | 2 | **≈ 12.450** (24,9 ÷ 0,002) |
| Giờ cao điểm SRS 1× suốt tháng | 12 | 9,46 triệu | 0,0026 |
| 5× suốt tháng (mức mục tiêu hiệu năng) | 60 | 47,3 triệu | 0,0005 (+ CPU credit, mục 1) |

Tải thật đo trên production (mục 5): tháng 11/2026 có **2** lệnh chuyển tiền completed, tháng 12 tính tới 09/12 chưa có lệnh nào. Production chỉ dùng để demo, còn test và load test chạy ở local.

Vì vậy chi phí mỗi giao dịch thực tế rất cao: khoảng 12.450 USD / 1.000 giao dịch, tức khoảng 12 USD cho mỗi giao dịch. Nguyên nhân không phải hệ thống tốn kém. Gần như toàn bộ chi phí là chi phí cố định để máy luôn sẵn sàng, mà máy gần như không có tải. Chỉ cần đạt mức giờ cao điểm của SRS, cùng chi phí đó còn khoảng 0,003 USD / 1.000 giao dịch. Bài học: với tải nhỏ, giảm chi phí cố định (tắt máy khi không dùng, máy nhỏ hơn, serverless) có tác dụng hơn tối ưu từng request.

**Ngưỡng của một máy:** đo trên máy dev, một instance backend chịu được khoảng 200 request/giây, tức khoảng 17 lần giờ cao điểm. Điểm nghẽn là CPU một luồng của Node. `t3.small` yếu hơn máy dev, nên ngưỡng trên EC2 cần đo lại (load test trên EC2, [task.md](task.md)).

## 4. Giảm chi phí

| Cách | Tiết kiệm | Đánh đổi |
|---|---|---|
| Tắt máy khi không dùng (đang làm) | ≈ 17 USD/tháng | Deploy tự động lỗi khi máy tắt; phải Start trước demo |
| Bỏ Elastic IP, dùng IP động + DuckDNS cập nhật khi khởi động | 3,65 USD/tháng khi máy tắt | IP đổi sau mỗi lần Start, phải cập nhật `EC2_HOST` và known_hosts của GitHub |
| `t4g.small` (ARM, Graviton) | ≈ 20% giá EC2 | Image phải build cho arm64 (`node:22-slim`, `postgres`, `caddy` đều có bản arm64; kiểm tra image `ai`) |
| Savings Plan / Reserved 1 năm | ≈ 30 đến 40% giá EC2 | Cam kết 1 năm, không hợp với đồ án một học kỳ |
| Giảm thời gian giữ backup S3 | Không đáng kể | |

## 5. Số thật

1. **Chi phí thực tế theo tháng:** AWS Console → Billing → Cost Explorer.
   - Lọc theo Service và theo tháng (tháng 11 và 12/2026).
   - Chụp màn hình rồi điền bảng dưới.
   - Nếu tài khoản do tổ chức quản lý và không xem được Billing: nhờ người quản lý tài khoản xuất báo cáo, hoặc ghi rõ là không truy cập được và dùng mô hình ở mục 1.

   | Tháng | EC2-Instances | EC2-Other (EBS) | VPC (IPv4) | S3 | Tổng |
   |---|---|---|---|---|---|
   | 11/2026 | 0,00 | 0,00 | 0,00 | 0,00 | **0,00 USD** |
   | 12/2026 (tới 09/12) | 0,00 | 0,00 | 0,00 | 0,00 | **0,00 USD** |

   **Kết quả (Cost Explorer, 09/12/2026, nhóm theo Service):** mọi dịch vụ 0,00 USD, tổng `-$0.00`. Bộ lọc *Charge type* không có mục Credit để loại ra.
   - Máy `t3.small` đã chạy trong cả hai tháng, nên số 0 không phải là mức dùng thật.
   - Tài khoản đăng nhập qua tổ chức, nên chi phí nhiều khả năng được tính ở tài khoản tổ chức, hoặc được free tier/credit bù hết. Tài khoản thành viên không xem được số trước khi bù.
   - Vì vậy báo cáo dùng **mô hình ở mục 1 làm số chính**, và ghi số tiền nhóm thực trả là 0 USD.
   - Cost Explorer còn hiện Glue, SNS, SQS, Secrets Manager, KMS. Stack của nhóm không dùng các dịch vụ này, nên không tính vào báo cáo.

2. **Số giao dịch trong tháng.** Trên server:
   ```bash
   docker compose exec -T db psql -U bank -d banking -c "
     SELECT date_trunc('month', created_at) AS thang, count(*) AS giao_dich
     FROM transactions WHERE status = 'completed' GROUP BY 1 ORDER BY 1"
   ```
   Load test chạy trên EC2 cũng tạo lệnh chuyển tiền completed. Khi điền bảng, trừ số giao dịch do load test tạo ra (theo khoảng thời gian chạy k6) để có tải thật.

3. **Ngưỡng trên EC2:** lấy từ kết quả load test chạy trên EC2. Dùng để cập nhật mục 3 và câu hỏi có cần đổi loại máy hay không.

## 6. Cảnh báo ngân sách

[task.md](task.md) ghi "Bỏ qua" vì tài khoản AWS đăng nhập qua Google do tổ chức quản lý. Có hai hướng:
- Nếu có quyền `budgets:*`: đặt `budget_emails` trong `infra/terraform/terraform.tfvars` rồi chạy `terraform apply`. Terraform tạo budget 30 USD, cảnh báo ở 50%, 80%, 100% thực tế và 100% dự báo ([budget.tf](../../infra/terraform/budget.tf)).
- Nếu không có quyền: kiểm tra Cost Explorer mỗi tuần, và tắt máy khi không demo.
