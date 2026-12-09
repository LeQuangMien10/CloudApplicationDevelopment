import { useState, type FormEvent } from "react";
import { CheckCircle2, Search } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { api, ApiError } from "../services/api";

interface DepositAccount {
  id: string;
  accountNumber: string;
  fullName: string | null;
  balance: string;
  status: "active" | "frozen" | "closed";
  isSystem: boolean;
}

interface DepositResult {
  transactionId: string;
  accountNumber: string;
  amount: string;
  balance: string;
}

interface DepositError {
  kind: "retry" | "conflict" | "lookup" | "validation";
  message: string;
}

const accountsPath = "/operator/accounts";
const maxContentLength = 140;
const quickAmounts = ["100000", "500000", "1000000", "5000000"];
// Hạn mức mỗi giao dịch của backend (common/money.ts), tính theo đơn vị 0,01 đ
const maxAmountCents = 100_000_000_000n;
const amountLimitNotice = "Số tiền mỗi lần nạp tối đa 1.000.000.000 ₫.";
const numberFormat = new Intl.NumberFormat("vi-VN");
const systemNotice = "Không thể nạp tiền vào tài khoản quỹ hệ thống";
const inactiveNotice = "Chỉ có thể nạp tiền vào tài khoản đang hoạt động";
const statusBadges = {
  active: { label: "Đang hoạt động", color: "bg-emerald-50 text-emerald-800" },
  frozen: { label: "Đang khóa", color: "bg-amber-50 text-amber-800" },
  closed: { label: "Đã đóng", color: "bg-slate-100 text-slate-700" },
};
const cardClass = "min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6";
const fieldClass = "w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:outline-2 focus:outline-blue-600 disabled:bg-slate-50";
const submitClass = "inline-flex items-center gap-2 rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60";
const secondaryButton = "rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50";

function normalizeAmount(input: string): string | null {
  const value = input.trim();
  if (!/^\d{1,16}(?:[.,]\d{1,2})?$/.test(value) || !/[1-9]/.test(value)) return null;
  const [whole, decimals = ""] = value.split(/[.,]/);
  return BigInt(whole).toString() + "." + decimals.padEnd(2, "0");
}

function formatVnd(value: string) {
  const [whole, decimals = ""] = value.replace(/^-/, "").split(".");
  const fraction = decimals.replace(/0+$/, "");
  const sign = value.startsWith("-") ? "−" : "";
  return sign + numberFormat.format(BigInt(whole)) + (fraction ? "," + fraction : "") + " ₫";
}

function groupAccountNumber(accountNumber: string) {
  return accountNumber.replace(/(\d{4})(?=\d)/g, "$1 ");
}

function depositError(error: unknown): DepositError {
  if (!(error instanceof ApiError) || error.status === undefined || error.status >= 500) {
    return {
      kind: "retry",
      message: "Chưa xác nhận được kết quả nạp. Hãy bấm Thử lại để gửi lại cùng yêu cầu.",
    };
  }
  switch (error.code) {
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "conflict", message: "Khóa gửi đã được dùng cho yêu cầu khác. Hãy kiểm tra giao dịch đã ghi nhận trước khi tạo yêu cầu mới." };
    case "CANNOT_MODIFY_SYSTEM_ACCOUNT":
      return { kind: "lookup", message: systemNotice };
    case "TARGET_ACCOUNT_NOT_ACTIVE":
      return { kind: "lookup", message: inactiveNotice + ". Hãy tra cứu lại tài khoản." };
    case "TARGET_ACCOUNT_NOT_FOUND":
      return { kind: "lookup", message: "Không tìm thấy tài khoản cần nạp. Hãy tra cứu lại số tài khoản." };
    case "AMOUNT_LIMIT_EXCEEDED":
      return { kind: "validation", message: amountLimitNotice };
    case "IDEMPOTENCY_KEY_REQUIRED":
      return { kind: "validation", message: "Máy chủ chưa nhận được khóa gửi yêu cầu. Vui lòng thử lại." };
    case "VALIDATION_ERROR":
    case "BAD_REQUEST":
      return { kind: "validation", message: "Thông tin nạp tiền không hợp lệ. Hãy kiểm tra số tiền và nội dung." };
    default:
      return { kind: "validation", message: error.status === 400
        ? "Thông tin nạp tiền không hợp lệ. Hãy kiểm tra số tiền và nội dung."
        : error.message || "Không thể nạp tiền. Vui lòng thử lại." };
  }
}

export function OperatorDepositPanel() {
  const [accountNumber, setAccountNumber] = useState("");
  const [account, setAccount] = useState<DepositAccount | null>(null);
  const [lastTargetId, setLastTargetId] = useState<string | null>(null);
  const [lookupError, setLookupError] = useState("");
  const [amount, setAmount] = useState("");
  const [content, setContent] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => uuidv4());
  const [pending, setPending] = useState<"lookup" | "deposit" | null>(null);
  const [error, setError] = useState<DepositError | null>(null);
  const [result, setResult] = useState<DepositResult | null>(null);

  const normalizedAmount = normalizeAmount(amount);
  const blocked = account?.isSystem ? systemNotice : account && account.status !== "active" ? inactiveNotice : null;
  const badge = account ? statusBadges[account.status] : null;
  const retrying = error?.kind === "retry";
  const conflict = error?.kind === "conflict";
  const cannotSubmit = pending !== null || !account || Boolean(blocked) || conflict || error?.kind === "lookup";
  const overLimit = normalizedAmount !== null && BigInt(normalizedAmount.replace(".", "")) > maxAmountCents;
  const amountError = (submitted || amount.trim()) && !normalizedAmount
    ? "Nhập số tiền lớn hơn 0, tối đa 16 chữ số phần nguyên và 2 chữ số thập phân."
    : overLimit ? amountLimitNotice : "";

  function resetDraft() {
    setIdempotencyKey(uuidv4());
    setAmount("");
    setContent("");
    setSubmitted(false);
    setError(null);
  }

  function editAccountNumber(value: string) {
    const digits = value.replace(/\D/g, "").slice(0, 12);
    if (digits === accountNumber) return;
    setAccountNumber(digits);
    setAccount(null);
    setLookupError("");
    setResult(null);
  }

  async function lookupAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setLookupError("");
    setAccount(null);
    if (!/^\d{12}$/.test(accountNumber)) {
      setLookupError("Số tài khoản phải gồm đúng 12 chữ số.");
      return;
    }

    setPending("lookup");
    try {
      const { data } = await api.get<DepositAccount>(accountsPath, { params: { accountNumber } });
      if (lastTargetId !== null && data.id !== lastTargetId) resetDraft();
      else if (error?.kind === "lookup") setError(null);
      setLastTargetId(data.id);
      setAccount(data);
    } catch (err: unknown) {
      setLookupError(err instanceof ApiError && err.status === 404
        ? "Không tìm thấy tài khoản."
        : "Không thể tra cứu tài khoản. Vui lòng thử lại.");
    } finally {
      setPending(null);
    }
  }

  async function submitDeposit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || cannotSubmit) return;
    setSubmitted(true);
    if (!normalizedAmount || overLimit || content.length > maxContentLength) return;

    const trimmedContent = content.trim();
    setResult(null);
    setPending("deposit");
    try {
      const { data } = await api.post<DepositResult>(
        accountsPath + "/" + account.id + "/deposit",
        { amount: normalizedAmount, ...(trimmedContent ? { content: trimmedContent } : {}) },
        { headers: { "Idempotency-Key": idempotencyKey } },
      );
      setAccount({ ...account, balance: data.balance });
      setResult(data);
      resetDraft();
    } catch (err: unknown) {
      setError(depositError(err));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-12">
      <section aria-labelledby="deposit-account-title" className={cardClass + " space-y-4 lg:col-span-5"}>
        <h2 id="deposit-account-title" className="text-lg font-semibold text-slate-900">Tài khoản nhận tiền</h2>
        <form onSubmit={lookupAccount} className="space-y-3">
          <label htmlFor="deposit-account-number" className="block text-sm font-medium text-slate-700">Số tài khoản (12 chữ số)</label>
          <input
            id="deposit-account-number"
            type="text"
            inputMode="numeric"
            maxLength={12}
            autoComplete="off"
            value={accountNumber}
            disabled={pending !== null}
            onChange={(event) => editAccountNumber(event.target.value)}
            onPaste={(event) => {
              event.preventDefault();
              const digits = event.clipboardData.getData("text").replace(/\D/g, "");
              if (!digits) return;
              const { value, selectionStart, selectionEnd } = event.currentTarget;
              editAccountNumber(value.slice(0, selectionStart ?? value.length) + digits +
                value.slice(selectionEnd ?? value.length));
            }}
            aria-invalid={Boolean(lookupError)}
            aria-describedby={lookupError ? "deposit-lookup-error" : undefined}
            className={fieldClass + " font-mono"}
          />
          {lookupError && <p id="deposit-lookup-error" role="alert" className="text-sm text-rose-700">{lookupError}</p>}
          <button type="submit" disabled={pending !== null} className={submitClass}>
            <Search aria-hidden="true" size={17} /> {pending === "lookup" ? "Đang tra cứu…" : "Tra cứu"}
          </button>
        </form>

        {account && badge && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-slate-600">Chủ tài khoản</dt>
                <dd className="mt-0.5 break-words font-semibold">{account.fullName ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-slate-600">Số tài khoản</dt>
                <dd className="mt-0.5 font-mono">{groupAccountNumber(account.accountNumber)}</dd>
              </div>
              <div>
                <dt className="text-slate-600">Số dư khả dụng</dt>
                <dd className="mt-0.5 break-words font-semibold tabular-nums">{formatVnd(account.balance)}</dd>
              </div>
              <div>
                <dt className="sr-only">Trạng thái</dt>
                <dd className="flex flex-wrap gap-2">
                  <span className={"rounded-full px-2.5 py-1 text-xs font-semibold " + badge.color}>{badge.label}</span>
                  {account.isSystem && <span className="rounded-full bg-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700">Tài khoản quỹ hệ thống</span>}
                </dd>
              </div>
            </dl>
            {blocked && <p role="status" className="text-sm font-medium text-amber-800">{blocked}</p>}
          </div>
        )}
      </section>

      <section aria-labelledby="deposit-form-title" className={cardClass + " space-y-4 lg:col-span-7"}>
        <h2 id="deposit-form-title" className="text-lg font-semibold text-slate-900">Thông tin nạp tiền</h2>
        {!account && <p className="text-sm text-slate-600">Tra cứu tài khoản nhận tiền để tiếp tục.</p>}
        <form onSubmit={submitDeposit} noValidate className="space-y-4">
          <fieldset disabled={cannotSubmit || retrying} className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="deposit-amount" className="block text-sm font-medium text-slate-700">Số tiền (VND)</label>
              <input
                id="deposit-amount"
                type="text"
                inputMode="decimal"
                placeholder="500000"
                required
                value={amount}
                onChange={(event) => { setAmount(event.target.value); setError(null); }}
                aria-invalid={Boolean(amountError)}
                aria-describedby={amountError ? "deposit-amount-error" : normalizedAmount ? "deposit-amount-preview" : undefined}
                className={fieldClass}
              />
              {amountError && <p id="deposit-amount-error" role="alert" className="text-sm text-rose-700">{amountError}</p>}
              {normalizedAmount && <p id="deposit-amount-preview" className="text-sm font-semibold tabular-nums text-blue-800">{formatVnd(normalizedAmount)}</p>}
              <div className="flex flex-wrap gap-2">
                {quickAmounts.map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => { setAmount(value); setError(null); }}
                    aria-pressed={normalizedAmount === value + ".00"}
                    className={secondaryButton + " aria-pressed:border-blue-300 aria-pressed:bg-blue-50 aria-pressed:text-blue-800"}
                  >
                    {formatVnd(value)}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <label htmlFor="deposit-content" className="block text-sm font-medium text-slate-700">Nội dung (không bắt buộc)</label>
              <textarea
                id="deposit-content"
                rows={2}
                maxLength={maxContentLength}
                value={content}
                onChange={(event) => { setContent(event.target.value); setError(null); }}
                aria-describedby="deposit-content-count"
                className={fieldClass}
              />
              <p id="deposit-content-count" className="text-right text-xs tabular-nums text-slate-600">{content.length}/{maxContentLength} ký tự</p>
            </div>
          </fieldset>

          {account && error && (
            <div className="space-y-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-800">
              <p role="alert">{error.message}</p>
              {conflict && <button type="button" onClick={resetDraft} className={secondaryButton}>Tạo yêu cầu mới</button>}
            </div>
          )}
          <button type="submit" disabled={cannotSubmit} className={submitClass}>
            {pending === "deposit" ? "Đang nạp tiền…" : retrying ? "Thử lại" : "Nạp tiền"}
          </button>
        </form>

        {result && (
          <div role="status" className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
            <p className="flex items-center gap-2 font-semibold">
              <CheckCircle2 aria-hidden="true" size={18} className="shrink-0" /> Nạp tiền mô phỏng thành công
            </p>
            <dl className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2"><dt>Mã giao dịch</dt><dd className="break-all font-mono">{result.transactionId}</dd></div>
              <div><dt>Số tài khoản</dt><dd className="font-mono">{groupAccountNumber(result.accountNumber)}</dd></div>
              <div><dt>Số tiền nạp</dt><dd className="font-semibold tabular-nums">{formatVnd(result.amount)}</dd></div>
              <div><dt>Số dư mới</dt><dd className="font-semibold tabular-nums">{formatVnd(result.balance)}</dd></div>
            </dl>
          </div>
        )}
      </section>
    </div>
  );
}
