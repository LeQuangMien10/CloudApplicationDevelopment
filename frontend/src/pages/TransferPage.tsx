import React, { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { v4 as uuidv4 } from "uuid";
import { api, ApiError } from "../services/api";
import {
  Send,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  CheckCircle,
  ArrowUpRight,
  ArrowRight,
  Check,
  Copy,
  CreditCard,
  History,
  House,
  Users,
} from "lucide-react";

interface Account {
  id: string;
  accountNumber: string;
  balance: number | string;
  status: string;
}

interface Recipient {
  accountNumber: string;
  fullName?: string;
}

interface RecipientHistory {
  transactions: {
    type: "transfer" | "deposit";
    fromAccountId: string;
    toAccount?: {
      accountNumber: string;
      user?: { fullName: string } | null;
    } | null;
  }[];
}

interface TransferResponse {
  transaction?: {
    id: string;
    amount?: string;
    description?: string | null;
    createdAt?: string;
  };
  id?: string;
  newBalance?: string;
}

interface TransferReceipt {
  transactionId: string | null;
  amount: string;
  recipientName: string;
  recipientAccountNumber: string;
  description: string;
  timestamp: string;
  newBalance: Account["balance"] | null;
}

const quickAmounts = ["50000", "100000", "200000", "500000", "1000000"];
const numberFormat = new Intl.NumberFormat("vi-VN");
const vndFormat = new Intl.NumberFormat("vi-VN", {
  style: "currency",
  currency: "VND",
  maximumFractionDigits: 2,
});
const accountStatuses = {
  active: { label: "Đang hoạt động", color: "bg-emerald-400/15 text-emerald-200" },
  frozen: { label: "Đang khóa", color: "bg-amber-400/15 text-amber-200" },
  closed: { label: "Đã đóng", color: "bg-slate-400/20 text-slate-200" },
};

function formatAccountNumber(value: string) {
  return value.replace(/(\d{4})(?=\d)/g, "$1 ");
}

function formatReceiptAmount(amount: string | number) {
  const [whole, decimal = ""] = String(amount).split(".");
  const fraction = decimal.replace(/0+$/, "");
  return `${numberFormat.format(BigInt(whole))}${fraction ? `,${fraction}` : ""} ₫`;
}

function TransferReceiptView({ receipt, refreshingBalance, onNewTransfer }: {
  receipt: TransferReceipt;
  refreshingBalance: boolean;
  onNewTransfer: () => void;
}) {
  const [copyFeedback, setCopyFeedback] = useState<{ copied: boolean } | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { transactionId, newBalance } = receipt;
  const timestamp = new Date(receipt.timestamp);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!copyFeedback) return;
    const timeout = window.setTimeout(() => setCopyFeedback(null), 2000);
    return () => window.clearTimeout(timeout);
  }, [copyFeedback]);

  async function copyTransactionId() {
    if (!transactionId) return;
    try {
      await navigator.clipboard.writeText(transactionId);
      setCopyFeedback({ copied: true });
    } catch {
      setCopyFeedback({ copied: false });
    }
  }

  return (
    <section aria-labelledby="transfer-receipt-title" className="mx-auto max-w-lg px-4 py-8 sm:px-0 sm:py-12">
      <header className="rounded-t-3xl bg-gradient-to-br from-slate-900 via-blue-950 to-emerald-900 p-8 text-center text-white">
        <span className="mx-auto grid size-16 place-items-center rounded-full bg-emerald-400/15 text-emerald-200 shadow-[0_0_28px_#34d39940] ring-4 ring-emerald-300/35">
          <CheckCircle2 aria-hidden="true" size={38} />
        </span>
        <h1
          id="transfer-receipt-title"
          ref={headingRef}
          tabIndex={-1}
          className="mt-5 text-base font-semibold text-emerald-50 outline-none sm:text-lg"
        >
          Chuyển tiền thành công
        </h1>
        <p className="mt-2 break-words text-3xl font-bold tracking-tight tabular-nums sm:text-4xl">
          {formatReceiptAmount(receipt.amount)}
        </p>
        <time dateTime={receipt.timestamp} className="mt-3 block text-sm tabular-nums text-slate-200">
          {timestamp.toLocaleTimeString("vi-VN")} · {timestamp.toLocaleDateString("vi-VN")}
        </time>
      </header>

      <div className="space-y-4 rounded-b-3xl border border-t-0 border-slate-200 bg-white p-6 shadow-xl">
        <dl className="rounded-2xl border border-slate-100 bg-slate-50 p-4 text-center text-sm">
          <div>
            <dt className="text-slate-600">Người nhận</dt>
            <dd className="mt-1 break-words font-bold text-slate-950 uppercase">{receipt.recipientName}</dd>
            <dd className="mt-1 text-slate-600">
              Digital Bank · <span className="font-mono">{formatAccountNumber(receipt.recipientAccountNumber)}</span>
            </dd>
          </div>
          <div className="mt-3 border-t border-slate-200 pt-3">
            <dt className="text-slate-600">Nội dung</dt>
            <dd className="mt-1 whitespace-pre-wrap break-words text-slate-900">{receipt.description}</dd>
          </div>
        </dl>

        <dl className="divide-y divide-slate-100 text-sm">
          <div className="pb-3">
            <dt className="text-slate-600">Mã giao dịch</dt>
            <dd className="mt-1 flex flex-wrap items-center gap-1">
              <span className="min-w-0 break-all font-mono text-xs text-slate-900">{transactionId || "—"}</span>
              {transactionId && (
                <button
                  type="button"
                  onClick={() => void copyTransactionId()}
                  aria-label="Sao chép mã giao dịch"
                  title="Sao chép mã giao dịch"
                  className="rounded-lg p-2 text-blue-700 hover:bg-blue-50"
                >
                  {copyFeedback?.copied ? <Check aria-hidden="true" size={16} /> : <Copy aria-hidden="true" size={16} />}
                </button>
              )}
            </dd>
            <dd role="status" className="text-xs text-slate-600">
              {copyFeedback && (copyFeedback.copied ? "Đã sao chép" : "Không thể sao chép")}
            </dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 pt-3">
            <dt className="text-slate-600">Số dư khả dụng mới</dt>
            <dd aria-live="polite" className="min-w-0 break-words font-semibold tabular-nums text-slate-900">
              {newBalance !== null
                ? formatReceiptAmount(newBalance)
                : refreshingBalance ? "Đang cập nhật…" : "Không thể cập nhật số dư"}
            </dd>
          </div>
        </dl>

        <footer className="space-y-3 border-t border-slate-100 pt-4">
          <div className="grid grid-cols-2 gap-3">
            <Link to="/" className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 px-2 py-2.5 text-center text-xs font-semibold text-slate-700 hover:bg-slate-50 sm:text-sm">
              <House aria-hidden="true" size={17} className="shrink-0" />
              Về trang chủ
            </Link>
            <Link to="/transactions" className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 px-2 py-2.5 text-center text-xs font-semibold text-slate-700 hover:bg-slate-50 sm:text-sm">
              <History aria-hidden="true" size={17} className="shrink-0" />
              Xem lịch sử
            </Link>
          </div>
          <button
            type="button"
            onClick={onNewTransfer}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-3.5 text-sm font-semibold text-white shadow-md hover:bg-blue-700"
          >
            Thực hiện giao dịch khác <ArrowRight aria-hidden="true" size={18} />
          </button>
        </footer>
      </div>
    </section>
  );
}

function getRecentRecipients(transactions: RecipientHistory["transactions"], accountId: string) {
  const recipients = new Map<string, Recipient>();
  for (const tx of transactions) {
    if (tx.type !== "transfer" || tx.fromAccountId !== accountId || !tx.toAccount) continue;
    const { accountNumber, user } = tx.toAccount;
    if (!/^[0-9]{12}$/.test(accountNumber) || recipients.has(accountNumber)) continue;
    recipients.set(accountNumber, { accountNumber, fullName: user?.fullName });
    if (recipients.size === 5) break;
  }
  return [...recipients.values()];
}

async function fetchMyAccounts(signal?: AbortSignal): Promise<Account[]> {
  const { data } = await api.get<Account[] | Account>("/accounts/me", { signal });
  return Array.isArray(data) ? data : [data];
}

export const TransferPage: React.FC = () => {
  const [senderAccount, setSenderAccount] = useState<Account | null>(null);
  const [accountLoading, setAccountLoading] = useState(true);
  const [recentRecipients, setRecentRecipients] = useState<Recipient[]>([]);
  const [recipientsLoading, setRecipientsLoading] = useState(true);
  const [recipientsError, setRecipientsError] = useState(false);
  const fromAccountId = senderAccount?.id;

  const [toAccountNumber, setToAccountNumber] = useState("");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");

  // State cho phần tra cứu tên người thụ hưởng
  const [recipientName, setRecipientName] = useState<string | null>(null);
  const [searchingRecipient, setSearchingRecipient] = useState(false);
  const [recipientError, setRecipientError] = useState<string | null>(null);
  const recipientRequest = useRef<AbortController | null>(null);

  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => uuidv4());
  const [loading, setLoading] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<TransferReceipt | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  // true khi lỗi chưa rõ kết quả (mạng, 5xx) và key cũ được giữ để thử lại
  const [keyKept, setKeyKept] = useState(false);

  const initNewKey = () => setIdempotencyKey(uuidv4());

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function loadSourceAndRecipients() {
      let account: Account | undefined;
      try {
        [account] = await fetchMyAccounts(signal);
        if (signal.aborted) return;
        if (account?.id) setSenderAccount(account);
      } catch {
        if (!signal.aborted) setErrorMessage("Không thể tải thông tin tài khoản nguồn");
      } finally {
        if (!signal.aborted) setAccountLoading(false);
      }

      if (signal.aborted) return;
      if (!account?.id) {
        setRecipientsLoading(false);
        return;
      }

      try {
        const { data } = await api.get<RecipientHistory>("/transactions", {
          params: { page: 1, limit: 20, accountId: account.id },
          signal,
        });
        if (!signal.aborted) setRecentRecipients(getRecentRecipients(data.transactions, account.id));
      } catch {
        if (!signal.aborted) setRecipientsError(true);
      } finally {
        if (!signal.aborted) setRecipientsLoading(false);
      }
    }

    void loadSourceAndRecipients();
    return () => {
      controller.abort();
      recipientRequest.current?.abort();
    };
  }, []);

  // Xử lý khi người dùng rời chuột/tab khỏi ô số tài khoản (Blur)
  const handleAccountNumberBlur = () => {
    // Nếu chưa nhập gì thì không báo lỗi vội
    if (!toAccountNumber) return;

    // Nếu đã nhập nhưng chưa đủ 12 số
    if (toAccountNumber.length < 12) {
      setRecipientError(
        `Số tài khoản chưa đủ 12 chữ số (hiện có ${toAccountNumber.length}/12 chữ số)`,
      );
      setRecipientName(null);
    }
  };
  // Cả ô nhập và danh sách gần đây dùng cùng một luồng kiểm tra người nhận.
  const selectRecipient = async (value: string) => {
    const val = value.replace(/[^0-9]/g, "").slice(0, 12);
    recipientRequest.current?.abort();
    setToAccountNumber(val);
    setRecipientName(null);
    setRecipientError(null);
    setSearchingRecipient(false);

    // Khi gõ đủ đúng 12 số thì tự động tra cứu
    if (val.length === 12) {
      if (senderAccount?.accountNumber === val) {
        setRecipientError("Không thể chuyển cho chính tài khoản nguồn");
        return;
      }

      const controller = new AbortController();
      recipientRequest.current = controller;
      const { signal } = controller;
      setSearchingRecipient(true);
      try {
        const { data } = await api.get<{ accountHolderName: string }>(`/accounts/lookup/${val}`, { signal });
        if (!signal.aborted) setRecipientName(data.accountHolderName);
      } catch {
        if (!signal.aborted) setRecipientError("Không tìm thấy tài khoản thụ hưởng");
      } finally {
        if (!signal.aborted) {
          recipientRequest.current = null;
          setSearchingRecipient(false);
        }
      }
    }
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fromAccountId) return;

    setLoading(true);
    setErrorMessage("");
    setLastReceipt(null);
    setKeyKept(false);

    if (toAccountNumber.length !== 12) {
      setErrorMessage("Số tài khoản thụ hưởng phải gồm đúng 12 chữ số");
      setLoading(false);
      return;
    }

    const transfer = {
      fromAccountId,
      toAccountNumber: toAccountNumber.trim(),
      amount: String(amount).trim(),
      description: description.trim() || undefined,
    };

    try {
      const response = await api.post<TransferResponse>(
        "/transactions/transfer",
        transfer,
        {
          headers: { "Idempotency-Key": idempotencyKey },
        },
      );

      const transaction = response.data?.transaction;
      const returnedBalance = response.data?.newBalance;
      const newBalance = typeof returnedBalance === "string" && returnedBalance !== "" ? returnedBalance : null;
      const receipt: TransferReceipt = {
        transactionId: transaction?.id || response.data?.id || null,
        amount: transaction?.amount ?? transfer.amount,
        recipientName: recipientName || transfer.toAccountNumber,
        recipientAccountNumber: transfer.toAccountNumber,
        description: transaction?.description || transfer.description || "—",
        timestamp: transaction?.createdAt || new Date().toISOString(),
        newBalance,
      };
      setLastReceipt(receipt);
      initNewKey();
      setToAccountNumber("");
      setAmount("");
      setDescription("");
      setRecipientName(null);
      setRecipientError(null);

      if (newBalance !== null) {
        setSenderAccount((account) =>
          account?.id === fromAccountId ? { ...account, balance: newBalance } : account,
        );
      } else {
        try {
          const accounts = await fetchMyAccounts();
          const account = accounts.find((item) => item?.id === fromAccountId);
          if (account) {
            setSenderAccount(account);
            setLastReceipt((current) => current === receipt ? { ...receipt, newBalance: account.balance } : current);
          } else {
            setErrorMessage("Không thể cập nhật số dư tài khoản nguồn");
          }
        } catch {
          setErrorMessage("Không thể cập nhật số dư tài khoản nguồn");
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "";
      const code = err instanceof ApiError ? err.code : undefined;
      const status = err instanceof ApiError ? err.status : undefined;

      // Server đã trả lỗi 4xx: lệnh này đã kết thúc (422 còn được lưu lại theo key),
      // nên lần gửi sau phải dùng key mới, nếu không sẽ nhận lại đúng lỗi cũ hoặc 409.
      // Lỗi mạng, timeout, 5xx thì giữ key: có thể server đã trừ tiền, gửi lại cùng key mới an toàn.
      const canRetrySameKey = status === undefined || status >= 500;
      if (!canRetrySameKey) initNewKey();
      setKeyKept(canRetrySameKey);

      const friendlyErrors: Record<string, string> = {
        SAME_ACCOUNT: "Không thể tự chuyển tiền cho chính tài khoản nguồn",
        INSUFFICIENT_FUNDS: "Số dư trong tài khoản không đủ để thực hiện giao dịch",
        TARGET_ACCOUNT_NOT_FOUND: "Số tài khoản thụ hưởng không tồn tại",
        TARGET_ACCOUNT_NOT_ACTIVE: "Tài khoản thụ hưởng đang bị khóa hoặc đóng",
        SENDER_ACCOUNT_NOT_ACTIVE: "Tài khoản của bạn đang bị khóa hoặc đóng",
      };
      setErrorMessage(
        (code && friendlyErrors[code]) || msg || "Giao dịch chuyển tiền thất bại",
      );
    } finally {
      setLoading(false);
    }
  };

  if (lastReceipt) {
    return (
      <TransferReceiptView
        receipt={lastReceipt}
        refreshingBalance={loading}
        onNewTransfer={() => setLastReceipt(null)}
      />
    );
  }

  const sourceStatus = senderAccount?.status;
  const statusBadge = sourceStatus === "active" || sourceStatus === "frozen" || sourceStatus === "closed"
    ? accountStatuses[sourceStatus]
    : undefined;
  const previewAmount = Number(amount);
  const showAmountPreview = amount !== "" && Number.isFinite(previewAmount) && previewAmount > 0;
  const inputClass = "w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-2 focus:outline-blue-600 disabled:bg-slate-50";

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-7 sm:px-6 sm:py-9 lg:px-8">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
          Chuyển khoản nội bộ
        </h1>
        <p className="mt-1 text-sm text-slate-600">Kiểm tra tài khoản người nhận và số tiền trước khi xác nhận.</p>
      </header>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 lg:col-span-7">
          <h2 id="transfer-form-title" className="text-lg font-semibold text-slate-900">Thông tin chuyển tiền</h2>

          {errorMessage && (
            <div role="alert" className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-800">
              <AlertTriangle aria-hidden="true" size={18} className="shrink-0" />
              <div>
                <p>{errorMessage}</p>
                {keyKept && (
                  <p className="mt-1 text-xs">
                    Mã phiên được giữ nguyên để bạn có thể gửi lại cùng giao dịch.
                  </p>
                )}
              </div>
            </div>
          )}

          <form aria-labelledby="transfer-form-title" onSubmit={handleTransfer} className="mt-5">
            <fieldset disabled={loading} className="min-w-0 space-y-5">
              <div>
                <label htmlFor="transfer-recipient" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Số tài khoản thụ hưởng (12 chữ số)
                </label>
                <input
                  id="transfer-recipient"
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={12}
                  disabled={!fromAccountId}
                  value={toAccountNumber}
                  onChange={(e) => void selectRecipient(e.target.value)}
                  onBlur={handleAccountNumberBlur}
                  aria-invalid={Boolean(recipientError)}
                  aria-describedby="transfer-recipient-feedback"
                  placeholder="Nhập 12 chữ số (ví dụ: 100000000003)"
                  className={`${inputClass} font-mono`}
                />
                <div id="transfer-recipient-feedback" role="status">
                  {searchingRecipient && (
                    <p className="mt-2 flex items-center gap-2 text-xs text-blue-700">
                      <RefreshCw aria-hidden="true" size={14} className="animate-spin" />
                      Đang kiểm tra người nhận...
                    </p>
                  )}
                  {recipientName && (
                    <div className="mt-2 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-800">
                      <CheckCircle aria-hidden="true" size={18} className="shrink-0" />
                      <div className="min-w-0">
                        <span className="block text-xs text-emerald-700">Người thụ hưởng</span>
                        <span className="break-words text-sm font-semibold">{recipientName}</span>
                      </div>
                    </div>
                  )}
                  {recipientError && (
                    <p className="mt-2 flex items-start gap-2 text-xs text-rose-700">
                      <AlertTriangle aria-hidden="true" size={14} className="shrink-0" />
                      {recipientError}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <label htmlFor="transfer-amount" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Số tiền (VND)
                </label>
                <input
                  id="transfer-amount"
                  type="number"
                  required
                  min="1000"
                  step="any"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  aria-describedby={showAmountPreview ? "transfer-amount-preview" : undefined}
                  placeholder="Ví dụ: 50000"
                  className={`${inputClass} font-medium tabular-nums`}
                />
                {showAmountPreview && (
                  <p id="transfer-amount-preview" className="mt-2 text-sm font-medium text-blue-800">
                    Số tiền: {numberFormat.format(previewAmount)} đ
                  </p>
                )}
                <div role="group" aria-label="Chọn nhanh số tiền" className="mt-3 flex flex-wrap gap-2">
                  {quickAmounts.map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={amount === value}
                      onClick={() => setAmount(value)}
                      className="rounded-full border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 aria-pressed:border-blue-200 aria-pressed:bg-blue-50 aria-pressed:text-blue-800 disabled:opacity-60"
                    >
                      {vndFormat.format(Number(value))}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="transfer-description" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Nội dung chuyển khoản
                </label>
                <input
                  id="transfer-description"
                  type="text"
                  maxLength={140}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Trả tiền ăn trưa"
                  className={inputClass}
                />
              </div>

              <button
                type="submit"
                disabled={loading || !fromAccountId || !recipientName || searchingRecipient}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
              >
                {loading ? (
                  <><RefreshCw aria-hidden="true" size={18} className="animate-spin" /> Đang thực hiện giao dịch...</>
                ) : (
                  <><Send aria-hidden="true" size={18} /> Xác nhận chuyển tiền</>
                )}
              </button>
            </fieldset>

            <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
              Mã phiên giao dịch: <span className="font-mono">{idempotencyKey.slice(0, 8)}…</span>
            </p>
          </form>
        </section>

        <div className="min-w-0 space-y-6 lg:col-span-5">
          <section className="rounded-2xl bg-gradient-to-br from-slate-900 via-slate-800 to-blue-950 p-6 text-white shadow-lg">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                <CreditCard aria-hidden="true" size={19} className="text-blue-300" />
                Tài khoản nguồn
              </h2>
              {statusBadge && (
                <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${statusBadge.color}`}>
                  {statusBadge.label}
                </span>
              )}
            </div>
            {senderAccount ? (
              <dl className="mt-5 space-y-4">
                <div>
                  <dt className="text-xs text-slate-300">Số dư khả dụng</dt>
                  <dd className="mt-1 break-all text-3xl font-semibold tracking-tight tabular-nums">
                    {vndFormat.format(Number(senderAccount.balance))}
                  </dd>
                </div>
                <div className="border-t border-white/15 pt-3">
                  <dt className="text-xs text-slate-300">Số tài khoản</dt>
                  <dd className="mt-1 font-mono tracking-wider">{formatAccountNumber(senderAccount.accountNumber)}</dd>
                </div>
              </dl>
            ) : (
              <p role="status" className="mt-5 text-sm text-slate-300">
                {accountLoading ? "Đang tải tài khoản nguồn..." : "Chưa có thông tin tài khoản nguồn."}
              </p>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
            <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
              <Users aria-hidden="true" size={19} className="text-blue-700" />
              Người nhận gần đây
            </h2>
            {recipientsLoading ? (
              <p role="status" className="mt-4 text-sm text-slate-600">Đang tải người nhận...</p>
            ) : recipientsError ? (
              <p role="alert" className="mt-4 text-sm text-rose-700">Không thể tải người nhận gần đây.</p>
            ) : recentRecipients.length === 0 ? (
              <p className="mt-4 text-sm text-slate-600">Chưa có người nhận từ các giao dịch gần đây.</p>
            ) : (
              <ul className="mt-3 divide-y divide-slate-100">
                {recentRecipients.map(({ accountNumber, fullName }) => (
                  <li key={accountNumber}>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void selectRecipient(accountNumber)}
                      className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-3 text-left hover:bg-slate-50 disabled:opacity-60"
                    >
                      <span className="min-w-0">
                        {fullName && <span className="block break-words text-sm font-semibold text-slate-900">{fullName}</span>}
                        <span className="block font-mono text-xs text-slate-600">{formatAccountNumber(accountNumber)}</span>
                      </span>
                      <ArrowUpRight aria-hidden="true" size={17} className="shrink-0 text-blue-700" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
