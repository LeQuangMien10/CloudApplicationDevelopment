import { useEffect, useId, useRef, useState } from "react";
import { AlertCircle, Check, ChevronLeft, ChevronRight, Copy, History, X } from "lucide-react";
import { api } from "../services/api";
import { useAuthStore } from "../stores/useAuthStore";

interface TransactionParty {
  id: string;
  accountNumber: string;
  user: { id?: string; fullName: string } | null;
}

interface TransactionItem {
  id: string;
  type: "transfer" | "deposit";
  fromAccountId?: string;
  toAccountId: string;
  amount: string;
  description: string | null;
  status: string;
  createdAt: string;
  fromAccount?: TransactionParty | null;
  toAccount?: TransactionParty | null;
}

interface TransactionsResponse {
  transactions: TransactionItem[];
  total: number;
  page: number;
  limit: number;
}

type AccountState =
  | { status: "loading" }
  | { status: "ready"; id: string | null }
  | { status: "error"; message: string };

type HistoryState =
  | { status: "loading" }
  | { status: "ready"; transactions: TransactionItem[] }
  | { status: "error"; message: string };

type Direction = "all" | "incoming" | "outgoing";

interface DisplayTransaction {
  tx: TransactionItem;
  isIncoming: boolean;
  counterparty: TransactionParty | null | undefined;
}

const directions: { value: Direction; label: string }[] = [
  { value: "all", label: "Tất cả" },
  { value: "incoming", label: "Tiền vào" },
  { value: "outgoing", label: "Tiền ra" },
];

const pageSize = 10;
const numberFormat = new Intl.NumberFormat("vi-VN");
const statusBadges = {
  completed: { label: "Thành công", color: "bg-emerald-50 text-emerald-700" },
  processing: { label: "Đang xử lý", color: "bg-amber-50 text-amber-700" },
  failed: { label: "Thất bại", color: "bg-rose-50 text-rose-700" },
};

function StatusBadge({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  const { label, color } =
    normalized === "completed" || normalized === "processing" || normalized === "failed"
      ? statusBadges[normalized]
      : { label: status, color: "bg-slate-100 text-slate-600" };
  return <span className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ${color}`}>{label}</span>;
}

function formatAmount(value: string, incoming: boolean) {
  // Định dạng trực tiếp chuỗi numeric để giữ chính xác số tiền lớn.
  const [whole, fractional = ""] = value.split(".");
  const fraction = fractional.replace(/0+$/, "");
  return `${incoming ? "+" : "−"} ${numberFormat.format(BigInt(whole))}${fraction ? `,${fraction}` : ""} ₫`;
}

function formatDate(value: string) {
  return value ? new Date(value).toLocaleString("vi-VN") : "—";
}

function isIncomingTransaction(tx: TransactionItem, accountId: string | null, userId?: string) {
  const fromId = tx.fromAccount?.id ?? tx.fromAccountId;
  const toId = tx.toAccount?.id ?? tx.toAccountId;
  if (accountId && toId === accountId) return true;
  if (accountId && fromId === accountId) return false;

  if (userId && tx.fromAccount?.user?.id === userId) return fromId !== undefined && fromId === toId;
  return tx.type === "deposit" || (userId !== undefined && tx.toAccount?.user?.id === userId);
}

function Counterparty({ transaction }: { transaction: DisplayTransaction }) {
  const { tx, isIncoming, counterparty } = transaction;
  // Tài khoản quỹ thuộc user admin: không hiện tên admin cho khách
  const name = tx.type === "deposit" && isIncoming
    ? "Quỹ hệ thống"
    : counterparty?.user?.fullName || (isIncoming ? "Hệ thống" : null);
  const accountNumber = counterparty?.accountNumber;

  return (
    <>
      {(name || !accountNumber) && <span className="block break-words">{name || "—"}</span>}
      {accountNumber && <span className="block font-mono text-xs font-normal text-slate-600">{accountNumber}</span>}
    </>
  );
}

function ReceiptDialog({ transaction, onClose }: {
  transaction: DisplayTransaction;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [copyFeedback, setCopyFeedback] = useState<{ copied: boolean } | null>(null);
  const { tx, isIncoming } = transaction;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  useEffect(() => {
    if (!copyFeedback) return;
    const timeout = window.setTimeout(() => setCopyFeedback(null), 2000);
    return () => window.clearTimeout(timeout);
  }, [copyFeedback]);

  async function copyTransactionId() {
    try {
      await navigator.clipboard.writeText(tx.id);
      setCopyFeedback({ copied: true });
    } catch {
      setCopyFeedback({ copied: false });
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/60"
    >
      <div>
        <header className="bg-gradient-to-br from-slate-900 via-slate-800 to-blue-950 p-5 text-white sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 id={titleId} className="text-lg font-semibold">Chi tiết giao dịch</h2>
            <button
              type="button"
              aria-label="Đóng chi tiết giao dịch"
              onClick={onClose}
              className="rounded-lg p-2 text-slate-200 hover:bg-white/10"
            >
              <X aria-hidden="true" size={20} />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p className={`break-all text-2xl font-bold tabular-nums sm:text-3xl ${isIncoming ? "text-emerald-300" : "text-white"}`}>
              {formatAmount(tx.amount, isIncoming)}
            </p>
            <StatusBadge status={tx.status} />
          </div>
        </header>

        <dl className="divide-y divide-slate-100 px-5 py-2 text-sm sm:px-6">
          <div className="py-3">
            <dt className="text-slate-600">Mã giao dịch</dt>
            <dd className="mt-1 flex flex-wrap items-center gap-2 font-mono">
              <span className="min-w-0 break-all">{tx.id}</span>
              <button
                type="button"
                onClick={() => void copyTransactionId()}
                aria-label="Sao chép mã giao dịch"
                title="Sao chép mã giao dịch"
                className="rounded-lg p-2 text-blue-700 hover:bg-blue-50"
              >
                {copyFeedback?.copied ? <Check aria-hidden="true" size={17} /> : <Copy aria-hidden="true" size={17} />}
              </button>
            </dd>
            <dd role="status" className="min-h-4 text-xs text-slate-600">
              {copyFeedback && (copyFeedback.copied ? "Đã sao chép" : "Không thể sao chép")}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3 py-3">
            <dt className="text-slate-600">Loại giao dịch</dt>
            <dd className="font-medium">{tx.type === "deposit" ? "Nạp tiền" : "Chuyển khoản"}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-3 py-3">
            <dt className="shrink-0 text-slate-600">{isIncoming ? "Bên gửi" : "Bên nhận"}</dt>
            <dd className="min-w-0 text-right font-medium">
              <Counterparty transaction={transaction} />
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3 py-3">
            <dt className="text-slate-600">Thời gian</dt>
            <dd className="text-right">{formatDate(tx.createdAt)}</dd>
          </div>
          <div className="py-3">
            <dt className="text-slate-600">Nội dung</dt>
            <dd className="mt-1 whitespace-pre-wrap break-words">{tx.description || "—"}</dd>
          </div>
        </dl>
      </div>
    </dialog>
  );
}

export function HistoryPage() {
  const userId = useAuthStore((state) => state.user?.id);
  const [account, setAccount] = useState<AccountState>({ status: "loading" });
  const [history, setHistory] = useState<HistoryState>({ status: "loading" });
  const [total, setTotal] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [direction, setDirection] = useState<Direction>("all");
  const [selected, setSelected] = useState<DisplayTransaction | null>(null);
  const accountId = account.status === "ready" ? account.id : null;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api.get<{ id: string }[]>("/accounts/me", { signal })
      .then(({ data }) => {
        if (!signal.aborted) setAccount({ status: "ready", id: data[0]?.id ?? null });
      })
      .catch((error: unknown) => {
        if (!signal.aborted) setAccount({
          status: "error",
          message: error instanceof Error ? error.message : "Không thể tải thông tin tài khoản",
        });
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!accountId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api.get<TransactionsResponse>("/transactions", {
      params: { page, limit: pageSize, accountId },
      signal,
    })
      .then(({ data }) => {
        if (signal.aborted) return;
        setHistory({ status: "ready", transactions: data.transactions });
        setTotal(data.total);
      })
      .catch((error: unknown) => {
        if (!signal.aborted) setHistory({
          status: "error",
          message: error instanceof Error ? error.message : "Không thể tải lịch sử giao dịch",
        });
      });
    return () => controller.abort();
  }, [accountId, page]);

  const loading = account.status === "loading" || (accountId !== null && history.status === "loading");
  const error = account.status === "error" ? account.message : history.status === "error" ? history.message : null;
  const pageItems = history.status === "ready"
    ? history.transactions.map((tx): DisplayTransaction => {
        const isIncoming = isIncomingTransaction(tx, accountId, userId);
        return { tx, isIncoming, counterparty: isIncoming ? tx.fromAccount : tx.toAccount };
      })
    : [];
  const displayed = pageItems.filter(({ isIncoming }) => direction === "all" || isIncoming === (direction === "incoming"));
  const totalPages = Math.max(1, Math.ceil((total ?? 0) / pageSize));

  function goToPage(nextPage: number) {
    setHistory({ status: "loading" });
    setPage(nextPage);
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-7 sm:px-6 sm:py-9 lg:px-8">
      <header className="flex items-center gap-3">
        <span className="rounded-xl bg-blue-50 p-2.5 text-blue-700">
          <History aria-hidden="true" size={23} />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Lịch sử giao dịch</h1>
          {total !== null && <p className="mt-1 text-sm text-slate-600">Tổng số: {numberFormat.format(total)} giao dịch</p>}
        </div>
      </header>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:px-6">
          <div role="group" aria-label="Lọc giao dịch trên trang" className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
            {directions.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={direction === value}
                onClick={() => setDirection(value)}
                className="rounded-lg px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-white/70 aria-pressed:bg-white aria-pressed:text-blue-800 aria-pressed:shadow-sm"
              >
                {label}
              </button>
            ))}
          </div>
          {!loading && !error && (
            <p role="status" className="text-sm tabular-nums text-slate-600">
              Hiển thị {displayed.length}/{pageItems.length} giao dịch trên trang
            </p>
          )}
        </div>

        <div className="overflow-x-auto" aria-busy={loading}>
          <table className="w-full min-w-180 text-left text-sm">
            <thead className="border-y border-slate-100 bg-slate-50 text-slate-600">
              <tr>
                <th scope="col" className="px-4 py-3 font-semibold sm:pl-6">Đối tác</th>
                <th scope="col" className="px-4 py-3 font-semibold">Số tiền</th>
                <th scope="col" className="px-4 py-3 font-semibold">Nội dung</th>
                <th scope="col" className="px-4 py-3 font-semibold">Trạng thái</th>
                <th scope="col" className="px-4 py-3 font-semibold">Thời gian</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">Thao tác</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading || error || displayed.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-600">
                    {loading ? (
                      <span role="status">Đang tải lịch sử giao dịch...</span>
                    ) : error ? (
                      <span role="alert" className="inline-flex items-center gap-2 text-rose-700">
                        <AlertCircle aria-hidden="true" size={17} /> {error}
                      </span>
                    ) : direction === "all" ? "Chưa có giao dịch nào được ghi nhận."
                      : "Không có giao dịch phù hợp trên trang này."}
                  </td>
                </tr>
              ) : displayed.map((item) => {
                const { tx, isIncoming } = item;
                return (
                  <tr key={tx.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3.5 font-semibold text-slate-900 sm:pl-6">
                      <Counterparty transaction={item} />
                    </td>
                    <td className={`whitespace-nowrap px-4 py-3.5 font-semibold tabular-nums ${isIncoming ? "text-emerald-700" : "text-slate-900"}`}>
                      {formatAmount(tx.amount, isIncoming)}
                    </td>
                    <td className="max-w-48 truncate px-4 py-3.5 text-slate-600">{tx.description || "—"}</td>
                    <td className="px-4 py-3.5"><StatusBadge status={tx.status} /></td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-xs text-slate-600">{formatDate(tx.createdAt)}</td>
                    <td className="px-4 py-3.5 text-right sm:pr-6">
                      <button
                        type="button"
                        onClick={() => setSelected(item)}
                        aria-label={`Chi tiết giao dịch ${tx.id}`}
                        className="whitespace-nowrap rounded-lg px-2 py-1.5 text-sm font-semibold text-blue-700 hover:bg-blue-50"
                      >
                        Chi tiết
                      </button>
                      <p className="font-mono text-xs text-slate-500">{tx.id.slice(0, 8)}…</p>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 p-4 text-sm sm:px-6">
          <button
            type="button"
            onClick={() => goToPage(page - 1)}
            disabled={page <= 1 || loading}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronLeft aria-hidden="true" size={16} /> Trang trước
          </button>
          <span className="font-medium tabular-nums text-slate-600">Trang {page} / {totalPages}</span>
          <button
            type="button"
            onClick={() => goToPage(page + 1)}
            disabled={page >= totalPages || loading}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Trang sau <ChevronRight aria-hidden="true" size={16} />
          </button>
        </div>
      </section>
      {selected && <ReceiptDialog key={selected.tx.id} transaction={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
