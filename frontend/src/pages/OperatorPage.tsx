import { useState, type FormEvent } from "react";
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  LockKeyhole,
  LockKeyholeOpen,
  Search,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import { FraudFlagsPanel } from "../components/FraudFlagsPanel";
import { OperatorDepositPanel } from "../components/OperatorDepositPanel";
import { api, ApiError } from "../services/api";

type AccountStatus = "active" | "frozen" | "closed";
type ModifiableStatus = Exclude<AccountStatus, "closed">;

interface OperatorAccount {
  id: string;
  accountNumber: string;
  fullName: string | null;
  status: AccountStatus;
  isSystem: boolean;
  balance?: string;
  currency?: string;
}

interface UpdatedAccountStatus {
  id: string;
  accountNumber: string;
  status: AccountStatus;
  updatedAt: string;
}

type UpdateAccountStatusBody =
  | { status: "frozen"; reason: string }
  | { status: "active"; reason?: string };

interface Confirmation {
  status: ModifiableStatus;
  reason: string;
  submitted: boolean;
  requestError?: string;
}

const accountNumberPattern = /^[0-9]{12}$/;
const numberFormat = new Intl.NumberFormat("vi-VN");
const maximumReasonLength = 500;
const reasonTooLong = "Lý do không được vượt quá 500 ký tự.";
const systemNotice = "Tài khoản hệ thống không thể thay đổi trạng thái";
const closedNotice = "Tài khoản đã đóng";
const statusBadges = {
  active: { label: "Đang hoạt động", color: "bg-emerald-50 text-emerald-800" },
  frozen: { label: "Đang khóa", color: "bg-rose-50 text-rose-800" },
  closed: { label: "Đã đóng", color: "bg-slate-100 text-slate-700" },
};

const tabs = [
  { id: "accounts", label: "Tra cứu & Khóa/Mở tài khoản", icon: Search },
  { id: "fraud", label: "Xử lý cảnh báo (F6)", icon: ShieldAlert },
  { id: "deposit", label: "Nạp tiền mô phỏng", icon: Wallet },
] as const;

function groupAccountNumber(value: string) {
  return value.replace(/(\d{4})(?=\d)/g, "$1 ");
}

function formatBalance(balance?: string, currency?: string) {
  if (!currency || !balance || !/^-?\d+(?:\.\d+)?$/.test(balance)) return "—";
  const [whole, decimals = ""] = balance.replace(/^-/, "").split(".");
  const fraction = decimals.replace(/0+$/, "");
  const sign = balance.startsWith("-") ? "−" : "";
  const unit = currency === "VND" ? "₫" : currency;
  return `${sign}${numberFormat.format(BigInt(whole))}${fraction ? `,${fraction}` : ""} ${unit}`;
}

function accountError(error: unknown, fallback: string) {
  if (error instanceof ApiError) {
    if (error.code === "ACCOUNT_NOT_FOUND" || error.status === 404) return "Không tìm thấy tài khoản.";
    if (error.code === "CANNOT_MODIFY_SYSTEM_ACCOUNT") return systemNotice;
    if (error.code === "ACCOUNT_CLOSED") return closedNotice;
    if (error.code === "FORBIDDEN" || error.status === 403) return "Bạn không có quyền thực hiện thao tác này.";
    if (error.status !== undefined && error.message) return error.message;
  }
  return fallback;
}

export function OperatorPage() {
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("accounts");
  const [accountNumber, setAccountNumber] = useState("");
  const [account, setAccount] = useState<OperatorAccount | null>(null);
  const [lookupError, setLookupError] = useState("");
  const [success, setSuccess] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [pending, setPending] = useState<"lookup" | "update" | null>(null);

  const immutableNotice = account?.isSystem ? systemNotice : account?.status === "closed" ? closedNotice : null;
  const nextStatus = account?.status === "frozen" ? "active" : "frozen";
  const actionLabel = nextStatus === "frozen" ? "Khóa tài khoản" : "Mở khóa tài khoản";
  const statusBadge = account ? statusBadges[account.status] : null;
  const trimmedReason = confirmation?.reason.trim() ?? "";
  const reasonLength = Array.from(trimmedReason).length;
  const reasonError = reasonLength > maximumReasonLength
    ? reasonTooLong
    : confirmation?.submitted && confirmation.status === "frozen" && reasonLength === 0
      ? "Nhập lý do khóa tài khoản."
      : "";

  function editAccountNumber(value: string) {
    setAccountNumber(value.replace(/\D/g, "").slice(0, 12));
    setLookupError("");
    setSuccess("");
    setAccount(null);
    setConfirmation(null);
  }

  async function lookupAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    setLookupError("");
    setSuccess("");
    setAccount(null);
    setConfirmation(null);
    if (!accountNumberPattern.test(accountNumber)) {
      setLookupError("Số tài khoản phải gồm đúng 12 chữ số.");
      return;
    }

    setPending("lookup");
    try {
      const { data } = await api.get<OperatorAccount>("/operator/accounts", {
        params: { accountNumber },
      });
      setAccount(data);
    } catch (error: unknown) {
      setLookupError(accountError(error, "Không thể tra cứu tài khoản. Vui lòng thử lại."));
    } finally {
      setPending(null);
    }
  }

  async function updateStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || !confirmation || pending || immutableNotice) return;

    setConfirmation({ ...confirmation, submitted: true, requestError: undefined });
    if (reasonLength > maximumReasonLength || (confirmation.status === "frozen" && !trimmedReason)) {
      return;
    }

    const body: UpdateAccountStatusBody = confirmation.status === "frozen"
      ? { status: "frozen", reason: trimmedReason }
      : trimmedReason ? { status: "active", reason: trimmedReason } : { status: "active" };

    setPending("update");
    try {
      const { data } = await api.patch<UpdatedAccountStatus>(
        `/operator/accounts/${account.id}/status`,
        body,
      );
      setAccount({ ...account, status: data.status });
      setConfirmation(null);
      setSuccess(data.status === "frozen" ? "Đã khóa tài khoản." : "Đã mở khóa tài khoản.");
    } catch (error: unknown) {
      setConfirmation({
        ...confirmation,
        submitted: true,
        requestError: accountError(error, "Không thể cập nhật trạng thái tài khoản. Vui lòng thử lại."),
      });
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-7 sm:px-6 sm:py-9 lg:px-8">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Quản lý tài khoản</h1>
        <p className="mt-1 text-sm text-slate-600">Tra cứu tài khoản, cập nhật trạng thái, xử lý cảnh báo và nạp tiền mô phỏng.</p>
      </header>

      <div
        role="tablist"
        aria-label="Chức năng quản lý tài khoản"
        className="grid gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm sm:grid-cols-3"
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
          document.getElementById("operator-tab-" + next)?.focus();
        }}
      >
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={"operator-tab-" + id}
            aria-controls={"operator-panel-" + id}
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            className="flex items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-slate-700 hover:bg-slate-100 aria-selected:bg-slate-900 aria-selected:text-white"
          >
            <Icon aria-hidden="true" size={17} className="shrink-0" />
            {label}
          </button>
        ))}
      </div>

      <div
        id="operator-panel-accounts"
        role="tabpanel"
        aria-labelledby="operator-tab-accounts"
        hidden={tab !== "accounts"}
        className={tab === "accounts" ? "grid items-start gap-6 lg:grid-cols-12" : "hidden"}
      >
        <section aria-labelledby="operator-lookup-title" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 lg:col-span-5">
          <h2 id="operator-lookup-title" className="text-lg font-semibold text-slate-900">Tra cứu tài khoản</h2>
          <form onSubmit={lookupAccount} className="mt-4 space-y-4">
            <div>
              <label htmlFor="operator-account-number" className="mb-1.5 block text-sm font-medium text-slate-700">
                Số tài khoản (12 chữ số)
              </label>
              <input
                id="operator-account-number"
                type="text"
                inputMode="numeric"
                maxLength={12}
                autoComplete="off"
                value={accountNumber}
                onChange={(event) => editAccountNumber(event.target.value)}
                onPaste={(event) => {
                  // Chuẩn hóa trước khi maxLength có thể cắt chuỗi có dấu phân cách.
                  event.preventDefault();
                  const digits = event.clipboardData.getData("text").replace(/\D/g, "");
                  if (!digits) return;
                  const { value, selectionStart, selectionEnd } = event.currentTarget;
                  editAccountNumber(value.slice(0, selectionStart ?? value.length) + digits +
                    value.slice(selectionEnd ?? value.length));
                }}
                disabled={pending !== null}
                aria-invalid={Boolean(lookupError)}
                aria-describedby={lookupError ? "operator-lookup-error" : undefined}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm text-slate-900 focus:outline-2 focus:outline-blue-600 disabled:bg-slate-50"
              />
              {lookupError && (
                <p id="operator-lookup-error" role="alert" className="mt-2 flex items-start gap-2 text-sm text-rose-700">
                  <AlertCircle aria-hidden="true" size={16} className="mt-0.5 shrink-0" /> {lookupError}
                </p>
              )}
            </div>
            <button type="submit" disabled={pending !== null} className="inline-flex items-center gap-2 rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60">
              <Search aria-hidden="true" size={17} />
              {pending === "lookup" ? "Đang tra cứu…" : "Tra cứu"}
            </button>
          </form>
        </section>

        {account && statusBadge ? (
          <section aria-labelledby="operator-account-title" className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-7">
            <header className="bg-gradient-to-br from-slate-900 via-slate-800 to-blue-950 p-5 text-white sm:p-6">
              <h2 id="operator-account-title" className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                <CreditCard aria-hidden="true" size={19} className="text-blue-300" /> Tài khoản thanh toán
              </h2>
              <p className="mt-3 font-mono text-lg tracking-wider sm:text-xl">{groupAccountNumber(account.accountNumber)}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusBadge.color}`}>{statusBadge.label}</span>
                {account.isSystem && (
                  <span className="rounded-full bg-blue-300/15 px-2.5 py-1 text-xs font-semibold text-blue-100">Tài khoản hệ thống</span>
                )}
              </div>
            </header>

            <div className="space-y-4 p-5 sm:p-6">
              <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-slate-600">Chủ tài khoản</dt>
                  <dd className="mt-1 break-words font-semibold text-slate-900">{account.fullName ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-slate-600">Số dư khả dụng</dt>
                  <dd className="mt-1 break-words font-semibold tabular-nums text-slate-900">{formatBalance(account.balance, account.currency)}</dd>
                </div>
              </dl>

              {success && (
                <p role="status" className="flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">
                  <CheckCircle2 aria-hidden="true" size={17} className="shrink-0" /> {success}
                </p>
              )}

              {immutableNotice && (
                <p className="flex items-center gap-2 rounded-xl bg-slate-100 p-3 text-sm text-slate-700">
                  <AlertCircle aria-hidden="true" size={17} className="shrink-0" /> {immutableNotice}
                </p>
              )}

              {!confirmation ? (
                <button
                  type="button"
                  disabled={Boolean(immutableNotice) || pending !== null}
                  onClick={() => {
                    setSuccess("");
                    setConfirmation({ status: nextStatus, reason: "", submitted: false });
                  }}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {nextStatus === "frozen" ? <LockKeyhole aria-hidden="true" size={17} /> : <LockKeyholeOpen aria-hidden="true" size={17} />}
                  {account.status === "closed" ? "Thay đổi trạng thái" : actionLabel}
                </button>
              ) : (
                <form onSubmit={updateStatus} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <h3 className="font-semibold text-slate-900">Xác nhận {confirmation.status === "frozen" ? "khóa" : "mở khóa"} tài khoản</h3>
                  <label htmlFor="operator-reason" className="block text-sm font-medium text-slate-700">
                    Lý do {confirmation.status === "frozen" ? "(bắt buộc)" : "(không bắt buộc)"}
                  </label>
                  <textarea
                    id="operator-reason"
                    rows={3}
                    value={confirmation.reason}
                    disabled={pending === "update"}
                    aria-required={confirmation.status === "frozen"}
                    aria-invalid={Boolean(reasonError)}
                    aria-describedby={reasonError ? "operator-reason-count operator-reason-error" : "operator-reason-count"}
                    onChange={(event) => setConfirmation({ ...confirmation, reason: event.target.value, requestError: undefined })}
                    className="block w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:outline-2 focus:outline-blue-600 disabled:bg-slate-100"
                  />
                  <p id="operator-reason-count" className={`text-right text-xs tabular-nums ${reasonLength > maximumReasonLength ? "text-rose-700" : "text-slate-600"}`}>
                    {reasonLength}/{maximumReasonLength} ký tự
                  </p>
                  {reasonError && <p id="operator-reason-error" role="alert" className="text-sm text-rose-700">{reasonError}</p>}
                  {confirmation.requestError && <p role="alert" className="text-sm text-rose-700">{confirmation.requestError}</p>}
                  <div className="flex flex-wrap justify-end gap-2">
                    <button type="button" disabled={pending === "update"} onClick={() => setConfirmation(null)} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60">
                      Hủy
                    </button>
                    <button type="submit" disabled={pending === "update"} className={`rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60 ${confirmation.status === "frozen" ? "bg-rose-700 hover:bg-rose-800" : "bg-blue-700 hover:bg-blue-800"}`}>
                      {pending === "update" ? "Đang cập nhật…" : "Xác nhận"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </section>
        ) : (
          <div role="status" className="rounded-2xl border border-dashed border-slate-300 px-5 py-8 text-center text-sm text-slate-600 lg:col-span-7">
            {pending === "lookup" ? "Đang tìm thông tin tài khoản…" : "Kết quả tra cứu sẽ hiển thị tại đây."}
          </div>
        )}
      </div>
      <section id="operator-panel-fraud" role="tabpanel" aria-labelledby="operator-tab-fraud" hidden={tab !== "fraud"}>
        {tab === "fraud" && <FraudFlagsPanel canReview={true} defaultStatus="open" />}
      </section>
      <section id="operator-panel-deposit" role="tabpanel" aria-labelledby="operator-tab-deposit" hidden={tab !== "deposit"}>
        <OperatorDepositPanel />
      </section>
    </div>
  );
}
