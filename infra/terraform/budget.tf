# Cảnh báo ngân sách tháng (SRS: dưới 30 USD). Chỉ tạo khi có budget_emails: tài khoản AWS đăng nhập
# qua tổ chức có thể không có quyền budgets:*, khi đó để trống và theo dõi bằng Cost Explorer.
resource "aws_budgets_budget" "monthly" {
  count        = length(var.budget_emails) > 0 ? 1 : 0
  name         = "${var.project}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.budget_limit_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  dynamic "notification" {
    for_each = [50, 80, 100]
    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      notification_type          = "ACTUAL"
      subscriber_email_addresses = var.budget_emails
    }
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = var.budget_emails
  }
}
