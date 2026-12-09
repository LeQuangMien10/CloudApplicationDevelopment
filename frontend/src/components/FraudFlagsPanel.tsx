import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api, ApiError } from "../services/api";

type FlagStatus = "open" | "confirmed" | "dismissed";
type ReviewStatus = Exclude<FlagStatus, "open">;

interface FlagAccount {
  id: string;
  accountNumber: string;
}

interface FraudFlag {
  id: string;
  ruleCode: string;
  score: number;
  status: FlagStatus;
  createdAt: string;
  transaction: {
    id: string;
    amount: string;
    createdAt: string;
    from: FlagAccount;
    to: FlagAccount;
  };
  reviewedBy: { id: string; fullName: string } | null;
  reviewedAt: string | null;
  note: string | null;
}

interface FlagPage {
  items: FraudFlag[];
  total: number;
  page: number;
  limit: number;
}

type FlagQuery = { status: FlagStatus | ""; page: number };
type FlagResult = { query: FlagQuery } & ({ data: FlagPage } | { error: string });
type Review = { flag: FraudFlag; status: ReviewStatus };
type Notice = { kind: "success" | "error"; message: string };

const endpoint = "/operator/fraud-flags";
const pageSize = 20;
const maxNoteLength = 500;
const numberFormat = new Intl.NumberFormat("vi-VN");
const ruleLabels = new Map([
  ["LARGE_AMOUNT", "Giao dịch giá trị lớn"],
  ["HIGH_VELOCITY", "Tần suất cao"],
  ["NEW_PAYEE_LARGE", "Chuyển lớn tới người nhận mới"],
  ["DRAIN_ACCOUNT", "Rút cạn số dư"],
  ["ML_ANOMALY", "Bất thường AI"],
]);
const statusBadges = {
  open: { label: "Chờ xử lý", color: "bg-amber-50 text-amber-800" },
  confirmed: { label: "Xác nhận gian lận", color: "bg-rose-50 text-rose-800" },
  dismissed: { label: "Đã bỏ qua", color: "bg-emerald-50 text-emerald-800" },
};
const columns = ["Tạo cảnh báo", "Quy tắc", "Điểm", "Giao dịch", "Trạng thái", "Thông tin xử lý"];
const cellClass = "px-4 py-3 align-top";
const badgeClass = "inline-block rounded-full px-2.5 py-1 text-xs font-semibold";
const secondaryButton = "inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";

function formatDate(value: string) {
  return new Date(value).toLocaleString("vi-VN");
}

function formatVnd(value: string) {
  const [whole, decimals = ""] = value.split(".");
  const fraction = decimals.replace(/0+$/, "");
  return numberFormat.format(BigInt(whole)) + (fraction ? "," + fraction : "") + " ₫";
}

function groupAccountNumber(value: string) {
  return value.replace(/(\d{4})(?=\d)/g, "$1 ");
}

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError && error.status ? error.message || fallback : fallback;
}

function conflictMessage(details: unknown) {
  if (details && typeof details === "object" && "status" in details) {
    const { status } = details;
    if (status === "confirmed" || status === "dismissed") {
      return "Cảnh báo đã được xử lý. Trạng thái hiện tại: " + statusBadges[status].label + ".";
    }
    if (typeof status === "string" && status) {
      return "Cảnh báo đã được xử lý. Trạng thái hiện tại: " + status + ".";
    }
  }
  return "Cảnh báo đã được xử lý. Danh sách đang được tải lại.";
}

function ReviewDialog({ review, pending, requestError, onClose, onSubmit }: {
  review: Review;
  pending: boolean;
  requestError?: string;
  onClose: () => void;
  onSubmit: (note: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [note, setNote] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const trimmed = note.trim();
  const required = review.status === "dismissed";
  const noteError = trimmed.length > maxNoteLength
    ? "Ghi chú không được vượt quá 500 ký tự."
    : submitted && required && !trimmed ? "Nhập lý do bỏ qua cảnh báo." : "";

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setSubmitted(true);
    if (trimmed.length > maxNoteLength || (required && !trimmed)) return;
    onSubmit(trimmed);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={id + "-title"}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/60"
    >
      <form onSubmit={submit} noValidate className="space-y-4 p-5 sm:p-6">
        <header>
          <h2 id={id + "-title"} className="text-lg font-semibold">
            {required ? "Bỏ qua cảnh báo" : "Xác nhận gian lận"}
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {ruleLabels.get(review.flag.ruleCode) ?? review.flag.ruleCode} · {formatVnd(review.flag.transaction.amount)}
          </p>
        </header>
        <div className="space-y-1.5">
          <label htmlFor={id + "-note"} className="block text-sm font-medium text-slate-700">
            Ghi chú {required ? "(bắt buộc)" : "(không bắt buộc)"}
          </label>
          <textarea
            id={id + "-note"}
            rows={4}
            required={required}
            disabled={pending}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            aria-invalid={Boolean(noteError)}
            aria-describedby={id + "-count" + (noteError ? " " + id + "-error" : "")}
            className="block w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm focus:outline-2 focus:outline-blue-600 disabled:bg-slate-100"
          />
          <p id={id + "-count"} className={"text-right text-xs tabular-nums " + (trimmed.length > maxNoteLength ? "text-rose-700" : "text-slate-600")}>
            {trimmed.length}/{maxNoteLength} ký tự
          </p>
          {noteError && <p id={id + "-error"} role="alert" className="text-sm text-rose-700">{noteError}</p>}
          {requestError && <p role="alert" className="text-sm text-rose-700">{requestError}</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>{pending ? "Đóng" : "Hủy"}</button>
          <button type="submit" disabled={pending} className="rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60">
            {pending ? "Đang lưu…" : required ? "Bỏ qua" : "Xác nhận gian lận"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function FraudFlagsPanel({ canReview, defaultStatus = "" }: {
  canReview: boolean;
  /** Operator mở thẳng hàng chờ xử lý (open), Auditor xem tất cả */
  defaultStatus?: FlagQuery["status"];
}) {
  const filterId = useId();
  const [query, setQuery] = useState<FlagQuery>({ status: defaultStatus, page: 1 });
  const [result, setResult] = useState<FlagResult | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const current = result?.query === query ? result : null;
  const data = current && "data" in current ? current.data : null;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const visibleColumns = canReview ? [...columns, "Thao tác"] : columns;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api.get<FlagPage>(endpoint, {
      params: { page: query.page, limit: pageSize, ...(query.status ? { status: query.status } : {}) },
      signal,
    }).then(({ data }) => {
      if (signal.aborted) return;
      const lastPage = Math.max(1, Math.ceil(data.total / data.limit));
      if (query.page > lastPage) {
        setQuery((active) => active === query ? { ...query, page: lastPage } : active);
        return;
      }
      setResult({ query, data });
    }).catch((error: unknown) => {
      if (!signal.aborted) setResult({ query, error: apiMessage(error, "Không thể tải danh sách cảnh báo. Vui lòng thử lại.") });
    });
    return () => controller.abort();
  }, [query]);

  function startReview(flag: FraudFlag, status: ReviewStatus) {
    setNotice(null);
    setReview({ flag, status });
  }

  async function submitReview(note: string) {
    if (!canReview || !review || pending) return;
    const { flag, status } = review;
    setPending(true);
    setNotice(null);
    try {
      await api.patch<FraudFlag>(endpoint + "/" + flag.id, { status, ...(note ? { note } : {}) });
      setReview(null);
      setNotice({ kind: "success", message: status === "confirmed" ? "Đã xác nhận gian lận." : "Đã bỏ qua cảnh báo." });
      setQuery((active) => ({ ...active }));
    } catch (error: unknown) {
      if (error instanceof ApiError && error.code === "FRAUD_FLAG_ALREADY_REVIEWED") {
        setReview(null);
        setNotice({ kind: "error", message: conflictMessage(error.details) });
        setQuery((active) => ({ ...active }));
      } else {
        setNotice({ kind: "error", message: apiMessage(error, "Không thể lưu kết quả xử lý. Vui lòng thử lại.") });
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor={filterId} className="text-sm font-semibold text-slate-700">Trạng thái cảnh báo</label>
        <select
          id={filterId}
          value={query.status}
          onChange={(event) => setQuery({ status: event.target.value as FlagQuery["status"], page: 1 })}
          className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-2 focus:outline-blue-600"
        >
          <option value="">Tất cả</option>
          <option value="open">Chờ xử lý (open)</option>
          <option value="confirmed">Xác nhận gian lận (confirmed)</option>
          <option value="dismissed">Đã bỏ qua (dismissed)</option>
        </select>
      </div>

      {notice && !review && (
        <p role={notice.kind === "error" ? "alert" : "status"} className={"rounded-xl px-4 py-3 text-sm " + (notice.kind === "error" ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-800")}>
          {notice.message}
        </p>
      )}

      <div aria-busy={!current} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Danh sách cảnh báo bất thường</caption>
            <thead className="bg-slate-50 text-slate-700">
              <tr>
                {visibleColumns.map((column) => <th key={column} scope="col" className="whitespace-nowrap px-4 py-3 font-semibold">{column}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-900">
              {data?.items.length ? data.items.map((flag) => {
                const badge = statusBadges[flag.status];
                const scoreColor = flag.score >= 80 ? "bg-rose-50 text-rose-800"
                  : flag.score >= 50 ? "bg-amber-50 text-amber-800" : "bg-slate-100 text-slate-700";
                return (
                  <tr key={flag.id} className="hover:bg-slate-50">
                    <td className={cellClass + " whitespace-nowrap text-xs text-slate-600"}>
                      <time dateTime={flag.createdAt}>{formatDate(flag.createdAt)}</time>
                    </td>
                    <td className={cellClass}>
                      <span className={badgeClass + " bg-blue-50 text-blue-800"}>
                        {ruleLabels.get(flag.ruleCode) ?? flag.ruleCode}
                      </span>
                    </td>
                    <td className={cellClass}><span className={badgeClass + " tabular-nums " + scoreColor}>{flag.score}</span></td>
                    <td className={cellClass + " space-y-1 whitespace-nowrap"}>
                      <div className="font-semibold tabular-nums">{formatVnd(flag.transaction.amount)}</div>
                      <div className="font-mono text-xs text-slate-700">
                        {groupAccountNumber(flag.transaction.from.accountNumber)} → {groupAccountNumber(flag.transaction.to.accountNumber)}
                      </div>
                      <time dateTime={flag.transaction.createdAt} className="text-xs text-slate-600">{formatDate(flag.transaction.createdAt)}</time>
                    </td>
                    <td className={cellClass}>
                      <span className={badgeClass + " whitespace-nowrap " + badge.color}>{badge.label}</span>
                    </td>
                    <td className={cellClass + " max-w-64 min-w-40 space-y-1"}>
                      {flag.status !== "open" ? (
                        <>
                          {flag.reviewedBy && <div className="font-medium">{flag.reviewedBy.fullName}</div>}
                          {flag.reviewedAt && <time dateTime={flag.reviewedAt} className="text-xs text-slate-600">{formatDate(flag.reviewedAt)}</time>}
                          {flag.note && <p className="whitespace-pre-wrap [overflow-wrap:anywhere] text-xs text-slate-700">{flag.note}</p>}
                        </>
                      ) : "—"}
                    </td>
                    {canReview && (
                      <td className={cellClass + " whitespace-nowrap"}>
                        {flag.status === "open" && (
                          <div className="flex flex-col items-start gap-2">
                            <button type="button" disabled={pending} onClick={() => startReview(flag, "confirmed")} className={secondaryButton + " text-rose-800"}>
                              Xác nhận gian lận
                            </button>
                            <button type="button" disabled={pending} onClick={() => startReview(flag, "dismissed")} className={secondaryButton}>Bỏ qua</button>
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                );
              }) : (
                <tr>
                  <td colSpan={visibleColumns.length} className="px-4 py-8 text-center text-slate-600">
                    {current && "error" in current ? (
                      <div className="space-y-3">
                        <p role="alert" className="text-rose-700">{current.error}</p>
                        <button type="button" onClick={() => setQuery((active) => ({ ...active }))} className={secondaryButton}>Thử lại</button>
                      </div>
                    ) : !current ? <span role="status">Đang tải cảnh báo…</span> : "Không tìm thấy cảnh báo."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {data && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
            <span>{numberFormat.format(data.total)} cảnh báo</span>
            <div className="flex items-center gap-2">
              <button type="button" aria-label="Trang trước" disabled={data.page <= 1} onClick={() => setQuery({ ...query, page: data.page - 1 })} className={secondaryButton}>
                <ChevronLeft size={17} aria-hidden="true" />
              </button>
              <span className="tabular-nums">Trang {data.page} / {totalPages}</span>
              <button type="button" aria-label="Trang sau" disabled={data.page >= totalPages} onClick={() => setQuery({ ...query, page: data.page + 1 })} className={secondaryButton}>
                <ChevronRight size={17} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>

      {canReview && review && (
        <ReviewDialog
          review={review}
          pending={pending}
          requestError={notice?.kind === "error" ? notice.message : undefined}
          onClose={() => setReview(null)}
          onSubmit={submitReview}
        />
      )}
    </div>
  );
}
