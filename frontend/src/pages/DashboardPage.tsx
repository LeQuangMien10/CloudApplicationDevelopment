import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  History,
} from "lucide-react";
import { CashflowAnalytics } from "../components/CashflowAnalytics";
import { api } from "../services/api";
import { useAuthStore } from "../stores/useAuthStore";

interface AccountData {
  id: string;
  accountNumber: string;
  balance: string | number;
  currency: string;
  status: string;
}

interface TransactionParty {
  id?: string;
  accountNumber?: string;
  user?: { id?: string; fullName?: string } | null;
}

interface TransactionItem {
  id: string;
  type?: "transfer" | "deposit";
  fromAccountId?: string;
  toAccountId?: string;
  toAccountNumber?: string;
  amount: string | number;
  description?: string | null;
  status: string;
  createdAt: string;
  fromAccount?: TransactionParty;
  toAccount?: TransactionParty;
}

interface TransactionsResponse {
  transactions: TransactionItem[];
  total: number;
  page: number;
  limit: number;
}

type LoadState<T> =
  | { status: "loading" }
  | { status: "ready"; data: T }
  | { status: "error"; message: string };

const recentLimit = 5;
const transactionLimit = 100;
const formatNumber = new Intl.NumberFormat("vi-VN");
const formatVnd = new Intl.NumberFormat("vi-VN", {
  style: "currency",
  currency: "VND",
});

function AccountBadge({ status }: { status: string }) {
  const badges = {
    active: ["Đang hoạt động", "bg-emerald-400/15 text-emerald-200"],
    frozen: ["Đang khóa", "bg-amber-400/15 text-amber-200"],
    closed: ["Đã đóng", "bg-slate-400/20 text-slate-200"],
  };
  const [label, color] =
    status === "active" || status === "frozen" || status === "closed"
      ? badges[status]
      : [status, "bg-slate-400/20 text-slate-200"];

  return <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${color}`}>{label}</span>;
}

function TransactionBadge({ status }: { status: string }) {
  const badges = {
    completed: ["Thành công", "bg-emerald-50 text-emerald-700"],
    processing: ["Đang xử lý", "bg-amber-50 text-amber-700"],
    failed: ["Thất bại", "bg-rose-50 text-rose-700"],
  };
  const normalized = status.toLowerCase();
  const [label, color] =
    normalized === "completed" || normalized === "processing" || normalized === "failed"
      ? badges[normalized]
      : [status, "bg-slate-100 text-slate-600"];

  return <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${color}`}>{label}</span>;
}

function LoadError({ message }: { message: string }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-xl bg-rose-50 p-4 text-sm text-rose-800">
      <AlertCircle aria-hidden="true" size={18} className="shrink-0" />
      {message}
    </p>
  );
}

function VirtualCard({ account }: { account: AccountData }) {
  const [showBalance, setShowBalance] = useState(true);
  const [copyFeedback, setCopyFeedback] = useState<{ copied: boolean } | null>(null);

  useEffect(() => {
    if (!copyFeedback) return;
    const timeout = window.setTimeout(() => setCopyFeedback(null), 2000);
    return () => window.clearTimeout(timeout);
  }, [copyFeedback]);

  async function copyAccountNumber() {
    try {
      await navigator.clipboard.writeText(account.accountNumber);
      setCopyFeedback({ copied: true });
    } catch {
      setCopyFeedback({ copied: false });
    }
  }

  const balanceControlLabel = showBalance ? "Ẩn số dư" : "Hiện số dư";

  return (
    <section className="flex flex-col justify-between gap-7 rounded-2xl bg-gradient-to-br from-slate-900 via-slate-800 to-blue-950 p-6 text-white shadow-lg">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
          <CreditCard aria-hidden="true" size={19} className="text-blue-300" />
          Tài khoản thanh toán
        </h2>
        <AccountBadge status={account.status} />
      </div>

      <div>
        <div className="flex items-center gap-2">
          <p className="text-sm text-slate-300">Số dư khả dụng</p>
          <button
            type="button"
            onClick={() => setShowBalance((visible) => !visible)}
            aria-label={balanceControlLabel}
            title={balanceControlLabel}
            className="rounded-lg p-2 text-slate-200 hover:bg-white/10"
          >
            {showBalance ? <EyeOff aria-hidden="true" size={18} /> : <Eye aria-hidden="true" size={18} />}
          </button>
        </div>
        <p className="mt-1 break-all text-3xl font-semibold tracking-tight tabular-nums sm:text-4xl">
          {showBalance ? formatVnd.format(Number(account.balance)) : "••••••• ₫"}
        </p>
      </div>

      <div className="border-t border-white/15 pt-4">
        <p className="text-xs text-slate-300">Số tài khoản</p>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <span className="font-mono text-base tracking-wider sm:text-lg">
            {account.accountNumber.match(/.{1,4}/g)?.join(" ")}
          </span>
          <button
            type="button"
            onClick={copyAccountNumber}
            aria-label="Sao chép số tài khoản"
            title="Sao chép số tài khoản"
            className="rounded-lg p-2 text-slate-200 hover:bg-white/10"
          >
            {copyFeedback?.copied ? <Check aria-hidden="true" size={17} /> : <Copy aria-hidden="true" size={17} />}
          </button>
        </div>
        <p role="status" className="min-h-4 text-xs text-slate-200">
          {copyFeedback && (copyFeedback.copied ? "Đã sao chép" : "Không thể sao chép")}
        </p>
      </div>
    </section>
  );
}

function RecentTransaction({
  transaction: tx,
  isIncoming,
}: {
  transaction: TransactionItem;
  isIncoming: boolean;
}) {
  const isDeposit = tx.type === "deposit";
  const counterparty = isIncoming ? tx.fromAccount : tx.toAccount;
  const counterpartyId = isIncoming ? tx.fromAccountId : tx.toAccountId;
  const name = isDeposit && isIncoming
    ? "Tài khoản của tôi"
    : counterparty?.user?.fullName || counterparty?.accountNumber ||
      (!isIncoming && tx.toAccountNumber) || counterpartyId?.slice(0, 8) || "Không rõ đối tác";
  const date = tx.createdAt ? new Date(tx.createdAt).toLocaleString("vi-VN") : "—";

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 py-4 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-x-6">
      <div className="flex min-w-0 items-start gap-3">
        <span className={`shrink-0 rounded-xl p-2.5 ${isIncoming ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-700"}`}>
          {isIncoming ? <ArrowDownLeft aria-hidden="true" size={18} /> : <ArrowUpRight aria-hidden="true" size={18} />}
        </span>
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold text-slate-900">{name}</p>
          <p className="break-words text-sm text-slate-600">
            {tx.description || (isDeposit ? "Nạp tiền" : "Chuyển tiền")}
          </p>
        </div>
      </div>
      <div className="col-start-2 row-start-1 flex flex-col items-end gap-1.5 sm:col-start-3">
        <p className={`whitespace-nowrap text-sm font-semibold tabular-nums ${isIncoming ? "text-emerald-700" : "text-slate-900"}`}>
          {isIncoming ? "+" : "-"} {formatNumber.format(Number(tx.amount || 0))} đ
        </p>
        <TransactionBadge status={tx.status} />
      </div>
      <time dateTime={tx.createdAt || undefined} className="pl-[50px] text-xs text-slate-600 sm:col-start-2 sm:row-start-1 sm:pl-0">
        {date}
      </time>
    </li>
  );
}

export function DashboardPage() {
  const user = useAuthStore((state) => state.user);
  const navigate = useNavigate();
  const [accountState, setAccountState] = useState<LoadState<AccountData | null>>({ status: "loading" });
  const [historyState, setHistoryState] = useState<LoadState<TransactionsResponse>>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function loadDashboard() {
      let account: AccountData | null;
      try {
        const { data } = await api.get<AccountData[]>("/accounts/me", { signal });
        if (signal.aborted) return;
        account = data[0] ?? null;
        setAccountState({ status: "ready", data: account });
      } catch (error: unknown) {
        if (!signal.aborted) {
          setAccountState({
            status: "error",
            message: error instanceof Error ? error.message : "Không thể tải tài khoản",
          });
        }
        return;
      }

      if (!account) return;

      try {
        const { data } = await api.get<TransactionsResponse>("/transactions", {
          params: { page: 1, limit: transactionLimit, accountId: account.id },
          signal,
        });
        if (!signal.aborted) setHistoryState({ status: "ready", data });
      } catch (error: unknown) {
        if (!signal.aborted) {
          setHistoryState({
            status: "error",
            message: error instanceof Error ? error.message : "Không thể tải giao dịch",
          });
        }
      }
    }

    void loadDashboard();
    return () => controller.abort();
  }, []);

  const account = accountState.status === "ready" ? accountState.data : null;
  const transactions = account && historyState.status === "ready"
    ? historyState.data.transactions.map((tx) => ({
        ...tx,
        isIncoming: (tx.toAccount?.id ?? tx.toAccountId) === account.id,
      }))
    : [];
  const historyLoading = accountState.status === "loading" ||
    (account !== null && historyState.status === "loading");
  const historyError = accountState.status === "error"
    ? "Không thể tải giao dịch khi chưa xác định được tài khoản."
    : historyState.status === "error" ? historyState.message : undefined;
  const totalTransactions = historyState.status === "ready" ? historyState.data.total : undefined;
  const displayName = user?.fullName || user?.phone || user?.email;

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-7 sm:px-6 sm:py-9 lg:px-8">
      <header>
        <h1 className="break-words text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
          {displayName ? `Xin chào, ${displayName}` : "Xin chào"}
        </h1>
        <p className="mt-1 text-sm text-slate-600">Theo dõi số dư và giao dịch của bạn.</p>
      </header>

      <div className="grid gap-5 lg:grid-cols-2">
        {account ? <VirtualCard key={account.id} account={account} /> : (
          <section className="flex min-h-48 flex-col justify-center gap-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="flex items-center gap-2 font-semibold text-slate-900">
              <CreditCard aria-hidden="true" size={20} className="text-blue-700" />
              Tài khoản thanh toán
            </h2>
            {accountState.status === "error" ? <LoadError message={accountState.message} /> : (
              <p role="status" className="text-sm text-slate-600">
                {accountState.status === "ready" ? "Bạn chưa có tài khoản thanh toán." : "Đang tải thông tin tài khoản..."}
              </p>
            )}
          </section>
        )}

        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-slate-900">Thao tác nhanh</h2>
          <div className="mt-4 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => navigate("/transfer")}
              disabled={account?.status !== "active"}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
            >
              <ArrowUpRight aria-hidden="true" size={18} />
              Chuyển tiền ngay
            </button>
            <Link
              to="/transactions"
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              <History aria-hidden="true" size={18} />
              Lịch sử giao dịch
            </Link>
          </div>

          <dl className="mt-6 divide-y divide-slate-100 border-t border-slate-100 text-sm">
            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-slate-600">Loại tiền tệ</dt>
              <dd className="font-semibold text-slate-900">{account?.currency || "—"}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-slate-600">Tổng số giao dịch</dt>
              <dd className="font-semibold tabular-nums text-slate-900">
                {totalTransactions === undefined ? "—" : formatNumber.format(totalTransactions)}
              </dd>
            </div>
          </dl>
        </section>
      </div>

      <CashflowAnalytics
        transactions={transactions}
        transactionLimit={transactionLimit}
        totalTransactions={totalTransactions}
        loading={historyLoading}
        error={historyError}
      />

      <section className="rounded-2xl border border-slate-200 bg-white px-4 py-5 shadow-sm sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <h2 className="text-lg font-semibold text-slate-900">Giao dịch gần đây</h2>
          <Link to="/transactions" className="inline-flex items-center gap-1.5 text-sm font-semibold text-blue-700 hover:underline">
            Xem tất cả <ArrowRight aria-hidden="true" size={16} />
          </Link>
        </div>
        {historyLoading ? (
          <p role="status" className="py-7 text-center text-sm text-slate-600">Đang tải giao dịch...</p>
        ) : historyError ? (
          <div className="mt-4"><LoadError message={historyError} /></div>
        ) : transactions.length ? (
          <ul className="divide-y divide-slate-100">
            {transactions.slice(0, recentLimit).map((tx) => (
              <RecentTransaction key={tx.id} transaction={tx} isIncoming={tx.isIncoming} />
            ))}
          </ul>
        ) : (
          <p className="py-7 text-center text-sm text-slate-600">Chưa có giao dịch nào được ghi nhận.</p>
        )}
      </section>
    </div>
  );
}
