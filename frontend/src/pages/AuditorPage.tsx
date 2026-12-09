import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  AlertCircle, Check, ChevronLeft, ChevronRight, ClipboardList, Copy, FileCheck2,
  RefreshCw, Search, ShieldAlert, X,
} from "lucide-react";
import { FraudFlagsPanel } from "../components/FraudFlagsPanel";
import { api, ApiError } from "../services/api";
import { useAuthStore } from "../stores/useAuthStore";

const auditActions = new Map([
  ["auth_register", { label: "Đăng ký tài khoản", color: "bg-sky-50 text-sky-800" }],
  ["auth_login_success", { label: "Đăng nhập thành công", color: "bg-emerald-50 text-emerald-800" }],
  ["auth_login_failed", { label: "Đăng nhập thất bại", color: "bg-amber-50 text-amber-800" }],
  ["auth_login_locked", { label: "Khóa đăng nhập", color: "bg-rose-50 text-rose-800" }],
  ["user_locked", { label: "Khóa người dùng", color: "bg-rose-50 text-rose-800" }],
  ["user_unlocked", { label: "Mở khóa người dùng", color: "bg-blue-50 text-blue-800" }],
  ["account_frozen", { label: "Khóa tài khoản", color: "bg-rose-50 text-rose-800" }],
  ["account_unfrozen", { label: "Mở khóa tài khoản", color: "bg-blue-50 text-blue-800" }],
  ["transfer_completed", { label: "Chuyển tiền thành công", color: "bg-emerald-50 text-emerald-800" }],
  ["transfer_failed", { label: "Chuyển tiền thất bại", color: "bg-amber-50 text-amber-800" }],
  ["reconciliation_run", { label: "Chạy đối soát", color: "bg-indigo-50 text-indigo-800" }],
  ["transaction_timed_out", { label: "Giao dịch quá hạn", color: "bg-amber-50 text-amber-800" }],
]);

const actorRoleLabels = new Map([
  ["customer", "Khách hàng"],
  ["operator", "Giao dịch viên"],
  ["auditor", "Kiểm toán viên"],
  ["admin", "Quản trị viên"],
  ["system", "Hệ thống"],
]);

const targetTypeLabels = new Map([
  ["user", "Người dùng"],
  ["account", "Tài khoản"],
  ["transaction", "Giao dịch"],
  ["fraud_flag", "Cảnh báo"],
  ["reconciliation_report", "Báo cáo đối soát"],
]);

interface AuditLog {
  id: string;
  actorId: string | null;
  actorRole: string | null;
  action: string;
  targetType: "user" | "account" | "transaction" | "fraud_flag" | "reconciliation_report" | null;
  targetId: string | null;
  requestId: string;
  ip: string | null;
  createdAt: string;
  metadata: Record<string, unknown>;
}

type ReportStatus = "ok" | "mismatch";

interface AccountMismatch {
  accountId: string;
  accountNumber: string;
  balance: string;
  ledgerBalance: string;
  lastBalanceAfter: string | null;
}

interface TransactionMismatch {
  transactionId: string;
  type: string;
  status: string;
  amount: string;
  entryCount: number;
  problem: "ledger_missing_or_unbalanced" | "ledger_on_not_completed" | "stuck_processing";
}

interface ReconciliationReport {
  id: string;
  runAt: string;
  trigger: "scheduled" | "manual";
  triggeredBy: string | null;
  status: ReportStatus;
  accountsChecked: number;
  mismatchedAccounts: number;
  transactionsChecked: number;
  invalidTransactions: number;
  totalBalance: string;
  durationMs: number;
  details: {
    accountMismatches: AccountMismatch[];
    transactionMismatches: TransactionMismatch[];
    truncated: boolean;
  };
}

interface PageResponse<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

interface PageRequest {
  filters: Record<string, string>;
  page: number;
}

type LoadResult<T> =
  | { state: "loading" }
  | { state: "ready"; data: T }
  | { state: "error"; message: string };

const pageSize = 20;
const initialRequest: PageRequest = { filters: {}, page: 1 };
const emptyAuditDraft = { action: "", requestId: "", actorId: "", from: "", to: "" };
const uuidPattern = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;
const reportPath = "/reconciliation/reports";
const numberFormat = new Intl.NumberFormat("vi-VN");
const reportLabels: Record<ReportStatus, string> = { ok: "Khớp", mismatch: "Sai lệch" };
const triggerLabels = { scheduled: "Định kỳ", manual: "Thủ công" };
const inputClass = "mt-1.5 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:outline-2 focus:outline-blue-600";
const primaryButton = "inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60";
const secondaryButton = "inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40";
const detailButton = "whitespace-nowrap rounded-lg px-2 py-1.5 font-semibold text-blue-700 hover:bg-blue-50";
const cellClass = "px-4 py-3 align-top";
const dateCellClass = `${cellClass} whitespace-nowrap text-xs tabular-nums text-slate-600`;

function formatDate(timestamp: string) {
  return new Date(timestamp).toLocaleString("vi-VN");
}

function formatVnd(value: string | null) {
  if (value === null) return "—";
  const [whole, decimal = ""] = value.replace(/^-/, "").split(".");
  const fraction = decimal.replace(/0+$/, "");
  const sign = value.startsWith("-") ? "−" : "";
  return `${sign}${numberFormat.format(BigInt(whole))}${fraction ? `,${fraction}` : ""} ₫`;
}

function shortenId(id: string, limit: number) {
  return id.length > limit ? `${id.slice(0, limit)}…` : id;
}

function formatAuditSummary(log: AuditLog) {
  const { metadata } = log;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return "—";

  const summary: string[] = [];
  const { amount, reason, email, accountNumber, status } = metadata;
  const money = typeof amount === "string" || typeof amount === "number" ? String(amount).trim() : "";
  if (/^-?\d+(?:\.\d{1,2})?$/.test(money)) summary.push(formatVnd(money));
  if (typeof reason === "string" && reason.trim()) summary.push(`Lý do: ${reason.trim()}`);
  if (typeof email === "string" && email.trim()) summary.push(`Email: ${email.trim()}`);
  if (typeof accountNumber === "string" && accountNumber.trim()) summary.push(`STK: ${accountNumber.trim()}`);
  if (status === "ok" || status === "mismatch") summary.push(`Kết quả: ${reportLabels[status]}`);
  return summary.join(" · ") || "—";
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError && error.status ? error.message || fallback : fallback;
}

function auditFilters(draft: typeof emptyAuditDraft): Record<string, string> {
  const filters: Record<string, string> = {};
  const action = draft.action.trim();
  const requestId = draft.requestId.trim();
  const actorId = draft.actorId.trim();
  if (action) filters.action = action;
  if (requestId.length > 64) throw new Error("Request ID không được vượt quá 64 ký tự.");
  if (requestId) filters.requestId = requestId;
  if (actorId) {
    if (!uuidPattern.test(actorId)) throw new Error("Actor ID phải là UUID hợp lệ.");
    filters.actorId = actorId;
  }

  for (const key of ["from", "to"] as const) {
    const value = draft[key].trim();
    if (!value) continue;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error("Thời gian lọc không hợp lệ.");
    filters[key] = date.toISOString();
  }
  if (filters.from && filters.to && filters.from > filters.to) {
    throw new Error("Thời gian kết thúc phải từ thời gian bắt đầu trở đi.");
  }
  return filters;
}

function usePaginatedList<T>(endpoint: string, request: PageRequest): LoadResult<PageResponse<T>> {
  const [result, setResult] = useState<{ request: PageRequest; value: LoadResult<PageResponse<T>> } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api.get<PageResponse<T>>(endpoint, {
      params: { ...request.filters, page: request.page, limit: pageSize },
      signal,
    }).then(({ data }) => {
      if (!signal.aborted) setResult({ request, value: { state: "ready", data } });
    }).catch((error: unknown) => {
      if (!signal.aborted) setResult({
        request,
        value: { state: "error", message: errorMessage(error, "Không thể tải danh sách. Vui lòng thử lại.") },
      });
    });
    return () => controller.abort();
  }, [endpoint, request]);

  return result?.request === request ? result.value : { state: "loading" };
}

function Notice({ message, error = false }: { message: string; error?: boolean }) {
  return (
    <p role={error ? "alert" : "status"} className={`flex items-start gap-2 rounded-xl p-3 text-sm ${error ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-800"}`}>
      {error ? <AlertCircle aria-hidden="true" size={17} className="shrink-0" /> : <Check aria-hidden="true" size={17} className="shrink-0" />}
      {message}
    </p>
  );
}

function DataTable({ caption, columns, children }: {
  caption: string;
  columns: readonly string[];
  children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-slate-200 bg-slate-50 text-slate-700">
          <tr>
            {columns.map((column) => <th key={column} scope="col" className="whitespace-nowrap px-4 py-3 font-semibold">{column}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 text-slate-900">{children}</tbody>
      </table>
    </div>
  );
}

function PagedTable<T extends { id: string }>({
  result, page, onPageChange, caption, columns, emptyMessage, renderCells,
}: {
  result: LoadResult<PageResponse<T>>;
  page: number;
  onPageChange: (page: number) => void;
  caption: string;
  columns: readonly string[];
  emptyMessage: string;
  renderCells: (item: T) => ReactNode;
}) {
  const data = result.state === "ready" ? result.data : null;
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));

  return (
    <section aria-busy={result.state === "loading"} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <DataTable caption={caption} columns={columns}>
        {data?.items.length ? (
          data.items.map((item) => <tr key={item.id} className="hover:bg-slate-50">{renderCells(item)}</tr>)
        ) : (
          <tr>
            <td colSpan={columns.length} className="px-4 py-8 text-center text-sm text-slate-600">
              {result.state === "error" ? <Notice message={result.message} error />
                : result.state === "loading" ? <span role="status">Đang tải dữ liệu…</span>
                  : emptyMessage}
            </td>
          </tr>
        )}
      </DataTable>
      {data && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
          <span>{numberFormat.format(data.total)} kết quả</span>
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Trang trước" className={secondaryButton} disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
              <ChevronLeft aria-hidden="true" size={17} />
            </button>
            <span className="tabular-nums">Trang {page} / {totalPages}</span>
            <button type="button" aria-label="Trang sau" className={secondaryButton} disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>
              <ChevronRight aria-hidden="true" size={17} />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function DetailDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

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

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-4xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/60"
    >
      <div>
        <header className="flex items-center justify-between gap-3 bg-gradient-to-br from-slate-900 via-slate-800 to-blue-950 px-5 py-4 text-white sm:px-6">
          <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
          <button type="button" aria-label="Đóng chi tiết" onClick={onClose} className="rounded-lg p-2 text-slate-200 hover:bg-white/10">
            <X aria-hidden="true" size={20} />
          </button>
        </header>
        <div className="space-y-5 p-5 sm:p-6">{children}</div>
      </div>
    </dialog>
  );
}

function ActionBadge({ action }: { action: AuditLog["action"] }) {
  return <span className="inline-block max-w-full break-all rounded-lg bg-blue-50 px-2.5 py-1 font-mono text-xs text-blue-800">{action}</span>;
}

function LocalizedActionBadge({ action }: { action: string }) {
  const { label, color } = auditActions.get(action) ?? { label: action, color: "bg-slate-100 text-slate-700" };
  return <span className={`inline-block break-words rounded-lg px-2.5 py-1 text-xs font-semibold ${color}`}>{label}</span>;
}

function CompactRequestId({ requestId }: { requestId: string }) {
  const [feedback, setFeedback] = useState<{ copied: boolean } | null>(null);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copyRequestId() {
    try {
      await navigator.clipboard.writeText(requestId);
      setFeedback({ copied: true });
    } catch {
      setFeedback({ copied: false });
    }
  }

  if (!requestId) return "—";

  return (
    <>
      <div className="flex items-center gap-1 whitespace-nowrap">
        <span className="rounded-md bg-slate-100 px-2 py-1 font-mono text-xs text-slate-700">{shortenId(requestId, 8)}</span>
        <button
          type="button"
          aria-label={`Sao chép Request ID ${shortenId(requestId, 8)}`}
          onClick={() => void copyRequestId()}
          className="rounded-lg p-1.5 text-blue-700 hover:bg-blue-50"
        >
          {feedback?.copied ? <Check aria-hidden="true" size={15} /> : <Copy aria-hidden="true" size={15} />}
        </button>
      </div>
      <p role="status" className="mt-1 text-xs text-slate-600">
        {feedback && (feedback.copied ? "Đã chép" : "Không thể sao chép")}
      </p>
    </>
  );
}

function AuditLogDetail({ log, onClose }: { log: AuditLog; onClose: () => void }) {
  const [copyFeedback, setCopyFeedback] = useState<{ copied: boolean } | null>(null);
  useEffect(() => {
    if (!copyFeedback) return;
    const timer = window.setTimeout(() => setCopyFeedback(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copyFeedback]);

  async function copyRequestId() {
    try {
      await navigator.clipboard.writeText(log.requestId);
      setCopyFeedback({ copied: true });
    } catch {
      setCopyFeedback({ copied: false });
    }
  }

  const fields = [
    ["Mã audit log", log.id], ["Thời gian", formatDate(log.createdAt)],
    ["Vai trò tác nhân", log.actorRole], ["Actor ID", log.actorId],
    ["Loại đối tượng", log.targetType], ["Target ID", log.targetId],
    ["Địa chỉ IP", log.ip],
  ];
  return (
    <DetailDialog title="Chi tiết nhật ký kiểm toán" onClose={onClose}>
      <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-slate-600">Hành động</dt>
          <dd className="mt-1"><ActionBadge action={log.action} /></dd>
        </div>
        {fields.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-slate-600">{label}</dt>
            <dd className="mt-1 break-words font-medium text-slate-900">{value ?? "—"}</dd>
          </div>
        ))}
        <div className="min-w-0 sm:col-span-2">
          <dt className="text-slate-600">Request ID</dt>
          <dd className="mt-1 flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-all font-mono text-xs">{log.requestId || "—"}</span>
            {log.requestId && (
              <button type="button" aria-label="Sao chép Request ID" onClick={() => void copyRequestId()} className="rounded-lg p-2 text-blue-700 hover:bg-blue-50">
                {copyFeedback?.copied ? <Check aria-hidden="true" size={17} /> : <Copy aria-hidden="true" size={17} />}
              </button>
            )}
          </dd>
          <dd role="status" className="text-xs text-slate-600">
            {copyFeedback && (copyFeedback.copied ? "Đã sao chép" : "Không thể sao chép")}
          </dd>
        </div>
      </dl>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-slate-900">Metadata</h3>
        <pre className="max-h-64 overflow-auto rounded-xl bg-slate-950 p-4 text-xs text-slate-100">{JSON.stringify(log.metadata, null, 2)}</pre>
      </div>
    </DetailDialog>
  );
}

function AuditLogsTab() {
  const [draft, setDraft] = useState(emptyAuditDraft);
  const [request, setRequest] = useState(initialRequest);
  const [filterError, setFilterError] = useState("");
  const [selected, setSelected] = useState<AuditLog | null>(null);
  const result = usePaginatedList<AuditLog>("/audit-logs", request);

  function changeFilter(key: keyof typeof emptyAuditDraft, value: string) {
    setDraft((current) => ({ ...current, [key]: value }));
    setFilterError("");
  }

  function submitFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      setRequest({ filters: auditFilters(draft), page: 1 });
      setFilterError("");
    } catch (error: unknown) {
      setFilterError(error instanceof Error ? error.message : "Bộ lọc không hợp lệ.");
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={submitFilters} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="text-sm font-medium text-slate-700">
            Hành động
            <select name="action" value={draft.action} onChange={(event) => changeFilter("action", event.target.value)} className={inputClass}>
              <option value="">Tất cả</option>
              {Array.from(auditActions, ([action, { label, color }]) => (
                <option key={action} value={action} className={color}>{label}</option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium text-slate-700">
            Request ID
            <input name="requestId" value={draft.requestId} onChange={(event) => changeFilter("requestId", event.target.value)} maxLength={64} placeholder="Nhập Request ID..." className={inputClass} />
          </label>
          <label className="text-sm font-medium text-slate-700">
            ID người thực hiện (UUID)
            <input name="actorId" value={draft.actorId} onChange={(event) => changeFilter("actorId", event.target.value)} placeholder="Nhập UUID người thực hiện..." className={inputClass} />
          </label>
          {(["from", "to"] as const).map((key) => (
            <label key={key} className="text-sm font-medium text-slate-700">
              {key === "from" ? "Từ thời điểm" : "Đến thời điểm"}
              <input name={key} type="datetime-local" value={draft[key]} onChange={(event) => changeFilter(key, event.target.value)} className={inputClass} />
            </label>
          ))}
        </div>
        {filterError && <Notice message={filterError} error />}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={primaryButton}><Search aria-hidden="true" size={17} /> Tìm kiếm</button>
          <button type="button" className={secondaryButton} onClick={() => {
            setDraft(emptyAuditDraft);
            setFilterError("");
            setRequest({ filters: {}, page: 1 });
          }}>Đặt lại</button>
        </div>
      </form>
      <PagedTable
        result={result}
        page={request.page}
        onPageChange={(page) => setRequest((current) => ({ ...current, page }))}
        caption="Nhật ký kiểm toán"
        columns={["Thời gian", "Hành động", "Người thực hiện", "Đối tượng tác động", "Tóm tắt", "Request ID", "Thao tác"]}
        emptyMessage="Không tìm thấy nhật ký phù hợp."
        renderCells={(log) => (
          <>
            <td className={dateCellClass}>{formatDate(log.createdAt)}</td>
            <td className={cellClass}><LocalizedActionBadge action={log.action} /></td>
            <td className={cellClass}>
              <span className="block font-medium">{log.actorRole === null ? "Hệ thống" : actorRoleLabels.get(log.actorRole) ?? log.actorRole}</span>
              {log.actorId && <span className="font-mono text-xs text-slate-600">{shortenId(log.actorId, 12)}</span>}
            </td>
            <td className={cellClass}>
              <span className="block font-medium">{log.targetType === null ? "—" : targetTypeLabels.get(log.targetType) ?? log.targetType}</span>
              {log.targetId && <span className="font-mono text-xs text-slate-600">{shortenId(log.targetId, 14)}</span>}
            </td>
            <td className={`${cellClass} min-w-44 max-w-72 text-slate-700`}>
              <p className="line-clamp-2 break-words">{formatAuditSummary(log)}</p>
            </td>
            <td className={cellClass}><CompactRequestId requestId={log.requestId} /></td>
            <td className={cellClass}><button type="button" className={detailButton} onClick={() => setSelected(log)}>Chi tiết</button></td>
          </>
        )}
      />
      {selected && <AuditLogDetail key={selected.id} log={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}

function ReportBadge({ status }: { status: ReportStatus }) {
  const color = status === "ok" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800";
  return <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${color}`}>{reportLabels[status]}</span>;
}

function ReportDetailsContent({ report }: { report: ReconciliationReport }) {
  const accounts = report.details.accountMismatches ?? [];
  const transactions = report.details.transactionMismatches ?? [];
  const metrics = [
    ["Tài khoản kiểm tra", numberFormat.format(report.accountsChecked)],
    ["Tài khoản lệch", numberFormat.format(report.mismatchedAccounts)],
    ["Giao dịch kiểm tra", numberFormat.format(report.transactionsChecked)],
    ["Giao dịch lỗi", numberFormat.format(report.invalidTransactions)],
    ["Tổng số dư", formatVnd(report.totalBalance)],
    ["Thời lượng", `${numberFormat.format(report.durationMs)} ms`],
  ];

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-slate-600">
        <ReportBadge status={report.status} />
        <span>{triggerLabels[report.trigger]} · {formatDate(report.runAt)}</span>
        {report.triggeredBy && <span className="break-all font-mono text-xs">Admin: {report.triggeredBy}</span>}
      </div>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {metrics.map(([label, value]) => (
          <div key={label} className="min-w-0 rounded-xl border border-slate-100 bg-slate-50 p-3">
            <dt className="text-xs text-slate-600">{label}</dt>
            <dd className="mt-1 break-words text-sm font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      {report.details.truncated && (
        <p role="status" className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          <AlertCircle aria-hidden="true" size={17} className="shrink-0" />
          Chi tiết sai lệch được giới hạn tối đa 100 mục mỗi loại
        </p>
      )}

      <section className="space-y-2">
        <h3 className="font-semibold">Sai lệch tài khoản</h3>
        {accounts.length === 0 ? (
          <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">Không có tài khoản sai lệch trong báo cáo.</p>
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-200">
            <DataTable caption="Sai lệch tài khoản" columns={["Số tài khoản", "Số dư", "Số dư sổ cái", "Số dư sau bút toán cuối"]}>
              {accounts.map((account) => (
                <tr key={account.accountId} className="whitespace-nowrap tabular-nums">
                  <td className={`${cellClass} font-mono`}>{account.accountNumber}</td>
                  <td className={cellClass}>{formatVnd(account.balance)}</td>
                  <td className={cellClass}>{formatVnd(account.ledgerBalance)}</td>
                  <td className={cellClass}>{formatVnd(account.lastBalanceAfter)}</td>
                </tr>
              ))}
            </DataTable>
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h3 className="font-semibold">Sai lệch giao dịch</h3>
        {transactions.length === 0 ? (
          <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">Không có giao dịch sai lệch trong báo cáo.</p>
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-200">
            <DataTable caption="Sai lệch giao dịch" columns={["Mã giao dịch", "Loại", "Trạng thái", "Số tiền", "Số bút toán", "Vấn đề"]}>
              {transactions.map((transaction) => (
                <tr key={transaction.transactionId}>
                  <td className={`${cellClass} break-all font-mono text-xs`}>{transaction.transactionId}</td>
                  <td className={cellClass}>{transaction.type}</td>
                  <td className={cellClass}>{transaction.status}</td>
                  <td className={`${cellClass} whitespace-nowrap tabular-nums`}>{formatVnd(transaction.amount)}</td>
                  <td className={cellClass}>{transaction.entryCount}</td>
                  <td className={`${cellClass} break-all font-mono text-xs`}>{transaction.problem}</td>
                </tr>
              ))}
            </DataTable>
          </div>
        )}
      </section>
    </>
  );
}

function ReportDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const [result, setResult] = useState<LoadResult<ReconciliationReport>>({ state: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api.get<ReconciliationReport>(`${reportPath}/${encodeURIComponent(id)}`, { signal }).then(({ data }) => {
      if (!signal.aborted) setResult({ state: "ready", data });
    }).catch((error: unknown) => {
      if (!signal.aborted) setResult({ state: "error", message: errorMessage(error, "Không thể tải chi tiết báo cáo.") });
    });
    return () => controller.abort();
  }, [id]);

  return (
    <DetailDialog title="Chi tiết báo cáo đối soát" onClose={onClose}>
      {result.state === "loading" && <p role="status" className="text-sm text-slate-600">Đang tải báo cáo…</p>}
      {result.state === "error" && <Notice message={result.message} error />}
      {result.state === "ready" && <ReportDetailsContent report={result.data} />}
    </DetailDialog>
  );
}

function ReconciliationTab() {
  const canRun = useAuthStore((state) => state.user?.role === "admin");
  const [request, setRequest] = useState(initialRequest);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null);
  const result = usePaginatedList<ReconciliationReport>(reportPath, request);

  async function runReconciliation() {
    if (!canRun || running) return;
    setRunning(true);
    setFeedback(null);
    try {
      const { data } = await api.post<ReconciliationReport>("/reconciliation/run");
      setFeedback({ message: `Đã chạy đối soát. Kết quả: ${reportLabels[data.status]}.` });
      setRequest((current) => ({ ...current, page: 1 }));
    } catch (error: unknown) {
      const alreadyRunning = error instanceof ApiError &&
        (error.code === "RECONCILIATION_IN_PROGRESS" || error.status === 409);
      setFeedback({
        error: true,
        message: alreadyRunning
          ? "Đang có một lần đối soát khác chạy. Vui lòng thử lại sau."
          : errorMessage(error, "Không thể chạy đối soát. Vui lòng thử lại."),
      });
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <label className="w-full max-w-56 text-sm font-medium text-slate-700">
            Trạng thái
            <select name="status" value={request.filters.status ?? ""} onChange={(event) => {
              const status = event.target.value;
              setRequest({ filters: status ? { status } : {}, page: 1 });
            }} className={inputClass}>
              <option value="">Tất cả</option>
              <option value="ok">Khớp</option>
              <option value="mismatch">Sai lệch</option>
            </select>
          </label>
          {canRun && (
            <button type="button" onClick={() => void runReconciliation()} disabled={running} className={primaryButton}>
              <RefreshCw aria-hidden="true" size={17} className={running ? "motion-safe:animate-spin" : undefined} />
              {running ? "Đang chạy đối soát…" : "Chạy đối soát thủ công"}
            </button>
          )}
        </div>
        {feedback && <Notice message={feedback.message} error={feedback.error} />}
      </div>
      <PagedTable
        result={result}
        page={request.page}
        onPageChange={(page) => setRequest((current) => ({ ...current, page }))}
        caption="Báo cáo đối soát"
        columns={["Thời gian chạy", "Nguồn kích hoạt", "Trạng thái", "Tài khoản", "Giao dịch", "Tổng số dư", "Thời lượng", "Thao tác"]}
        emptyMessage="Không tìm thấy báo cáo phù hợp."
        renderCells={(report) => (
          <>
            <td className={dateCellClass}>{formatDate(report.runAt)}</td>
            <td className={`${cellClass} whitespace-nowrap`}>{triggerLabels[report.trigger]}</td>
            <td className={cellClass}><ReportBadge status={report.status} /></td>
            <td className={`${cellClass} whitespace-nowrap tabular-nums`}>{numberFormat.format(report.accountsChecked)} / {numberFormat.format(report.mismatchedAccounts)} lệch</td>
            <td className={`${cellClass} whitespace-nowrap tabular-nums`}>{numberFormat.format(report.transactionsChecked)} / {numberFormat.format(report.invalidTransactions)} lỗi</td>
            <td className={`${cellClass} whitespace-nowrap tabular-nums`}>{formatVnd(report.totalBalance)}</td>
            <td className={`${cellClass} whitespace-nowrap tabular-nums`}>{numberFormat.format(report.durationMs)} ms</td>
            <td className={cellClass}><button type="button" className={detailButton} onClick={() => setDetailId(report.id)}>Xem chi tiết</button></td>
          </>
        )}
      />
      {detailId && <ReportDetail key={detailId} id={detailId} onClose={() => setDetailId(null)} />}
    </div>
  );
}

const tabs = [
  { id: "logs", label: "Tra cứu Audit Log", icon: ClipboardList, render: () => <AuditLogsTab /> },
  { id: "reports", label: "Báo cáo Đối soát", icon: FileCheck2, render: () => <ReconciliationTab /> },
  { id: "fraud", label: "Cảnh báo bất thường", icon: ShieldAlert, render: () => <FraudFlagsPanel canReview={false} /> },
] as const;

export function AuditorPage() {
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("logs");
  return (
    <div className="mx-auto max-w-7xl space-y-5 px-4 py-7 sm:px-6 sm:py-9 lg:px-8">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Kiểm toán</h1>
        <p className="mt-1 text-sm text-slate-600">Tra cứu nhật ký, báo cáo đối soát và cảnh báo bất thường.</p>
      </header>
      <div
        role="tablist"
        aria-label="Chức năng kiểm toán"
        className="flex flex-wrap gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm"
        onKeyDown={(event) => {
          const currentIndex = tabs.findIndex(({ id }) => id === tab);
          let nextIndex: number;
          if (event.key === "Home") nextIndex = 0;
          else if (event.key === "End") nextIndex = tabs.length - 1;
          else if (event.key === "ArrowLeft") nextIndex = (currentIndex + tabs.length - 1) % tabs.length;
          else if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
          else return;
          const next = tabs[nextIndex].id;
          event.preventDefault();
          setTab(next);
          document.getElementById(`auditor-tab-${next}`)?.focus();
        }}
      >
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`auditor-tab-${id}`}
            aria-controls={`auditor-panel-${id}`}
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-100 aria-selected:bg-slate-900 aria-selected:text-white"
          >
            <Icon aria-hidden="true" size={18} /> {label}
          </button>
        ))}
      </div>
      {tabs.map(({ id, render }) => (
        <section key={id} role="tabpanel" id={`auditor-panel-${id}`} aria-labelledby={`auditor-tab-${id}`} hidden={tab !== id}>
          {tab === id && render()}
        </section>
      ))}
    </div>
  );
}
