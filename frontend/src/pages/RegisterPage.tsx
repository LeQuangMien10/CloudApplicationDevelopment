import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../services/api";
import { CheckCircle, Eye, EyeOff, Landmark } from "lucide-react";

const RESEND_COOLDOWN_SECONDS = 60;
const PHONE_PATTERN = /^(0|\+?84)\d{9}$/;
const fieldClass = "w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none";
const labelClass = "block text-sm font-medium text-slate-700 mb-1";
const submitClass = "w-full py-3 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white font-medium rounded-xl shadow transition";

function rateLimitMessage(error: ApiError): string {
  const seconds = error.retryAfter;
  return "Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau" +
    (seconds === undefined ? "." : " " + seconds + " giây.");
}

export const RegisterPage: React.FC = () => {
  const [phone, setPhone] = useState("");
  const [expiresIn, setExpiresIn] = useState<number | null>(null);
  const [otpCode, setOtpCode] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [pending, setPending] = useState<"otp" | "register" | null>(null);
  const [otpCooldown, setOtpCooldown] = useState<{ phone: string; until: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const strippedPhone = phone.replace(/\s/g, "");
  const phoneKey = strippedPhone.replace(/^(0|\+84)/, "84");
  const secondsLeft = Math.max(0, Math.ceil(((otpCooldown?.until ?? 0) - now) / 1000));
  const cooldown = otpCooldown?.phone === phoneKey ? secondsLeft : 0;
  const isCoolingDown = secondsLeft > 0;

  useEffect(() => {
    if (!isCoolingDown) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isCoolingDown]);

  useEffect(() => {
    if (!showPassword) return;
    const timer = window.setTimeout(() => setShowPassword(false), 3000);
    return () => window.clearTimeout(timer);
  }, [showPassword]);

  function startCooldown(seconds: number) {
    const requestedAt = Date.now();
    setNow(requestedAt);
    setOtpCooldown({ phone: phoneKey, until: requestedAt + seconds * 1000 });
  }

  function returnToPhone() {
    setExpiresIn(null);
    setOtpCode("");
    setShowPassword(false);
    setError("");
  }

  async function requestOtp() {
    if (pending || cooldown > 0) return;
    if (!PHONE_PATTERN.test(strippedPhone)) {
      setError("Nhập số điện thoại Việt Nam hợp lệ, ví dụ 0901234567 hoặc +84901234567.");
      return;
    }

    setPending("otp");
    setError("");
    try {
      const { data } = await api.post<{ expiresIn: number }>("/auth/otp/request", { phone: strippedPhone });
      setExpiresIn(data.expiresIn);
      setOtpCode("");
      startCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        if (err.retryAfter !== undefined) startCooldown(err.retryAfter);
        setError(rateLimitMessage(err));
      } else if (err instanceof ApiError && err.code === "PHONE_ALREADY_EXISTS") {
        setError("Số điện thoại này đã được đăng ký.");
      } else {
        setError(err instanceof Error ? err.message : "Không thể gửi mã OTP. Vui lòng thử lại.");
      }
    } finally {
      setPending(null);
    }
  }

  async function handleRegister(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();
    if (!/^\d{6}$/.test(otpCode)) {
      setError("Mã OTP phải gồm đúng 6 chữ số.");
      return;
    }
    if (trimmedName.length < 2 || trimmedName.length > 100) {
      setError("Họ và tên phải có từ 2 đến 100 ký tự.");
      return;
    }
    if (password.length < 8 || password.length > 72 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      setError("Mật khẩu phải có từ 8 đến 72 ký tự, gồm ít nhất một chữ cái và một chữ số.");
      return;
    }

    setPending("register");
    setError("");
    try {
      const { data } = await api.post<{ accountNumber?: string }>("/auth/register", {
        fullName: trimmedName,
        phone: strippedPhone,
        otpCode,
        password,
        ...(trimmedEmail ? { email: trimmedEmail } : {}),
      });
      setSuccess(data.accountNumber
        ? "Đăng ký thành công! Số tài khoản của bạn là " + data.accountNumber + "."
        : "Đăng ký thành công!");
      setPassword("");
      setOtpCode("");
      setShowPassword(false);
      setOtpCooldown(null);
    } catch (err) {
      if (err instanceof ApiError && err.code === "OTP_ATTEMPTS_EXCEEDED") {
        returnToPhone();
        setError("Mã OTP đã bị vô hiệu sau 5 lần nhập sai. Vui lòng yêu cầu mã mới.");
      } else if (err instanceof ApiError && err.code === "OTP_INVALID") {
        setError("Mã OTP không hợp lệ hoặc đã hết hạn. Kiểm tra lại mã hoặc yêu cầu mã mới.");
      } else if (err instanceof ApiError && err.code === "PHONE_ALREADY_EXISTS") {
        setError("Số điện thoại này đã được đăng ký.");
      } else if (err instanceof ApiError && err.code === "EMAIL_ALREADY_EXISTS") {
        setError("Email này đã được đăng ký. Hãy nhập email khác hoặc để trống.");
      } else if (err instanceof ApiError && err.status === 429) {
        setError(rateLimitMessage(err));
      } else {
        setError(err instanceof Error ? err.message : "Đăng ký không thành công. Vui lòng thử lại.");
      }
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-100 p-4">
      <div className="max-w-md w-full bg-white rounded-2xl shadow-lg p-8">
        <div className="flex justify-center mb-4">
          <div className="p-3 bg-blue-50 text-blue-600 rounded-2xl">
            <Landmark size={36} />
          </div>
        </div>
        <h2 className="text-2xl font-bold text-center text-slate-800 mb-6">
          Đăng ký tài khoản
        </h2>

        {error && (
          <div role="alert" className="mb-4 p-3.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-sm">
            {error}
          </div>
        )}

        {success ? (
          <div role="status" className="mb-4 p-3.5 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-xl text-sm flex items-center gap-2">
            <CheckCircle size={18} aria-hidden="true" className="shrink-0" />
            <span>{success}</span>
          </div>
        ) : expiresIn === null ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void requestOtp();
            }}
            noValidate
            className="space-y-4"
          >
            <div>
              <label htmlFor="register-phone" className={labelClass}>Số điện thoại</label>
              <input
                id="register-phone"
                type="tel"
                autoComplete="tel"
                required
                value={phone}
                disabled={pending !== null}
                onChange={(event) => setPhone(event.target.value)}
                placeholder="0901234567"
                className={fieldClass}
              />
            </div>
            <button type="submit" disabled={pending !== null || cooldown > 0} className={submitClass}>
              Gửi mã OTP{pending === "otp" ? "…" : cooldown > 0 ? " (" + cooldown + "s)" : ""}
            </button>
          </form>
        ) : (
          <form onSubmit={handleRegister} noValidate className="space-y-4">
            <div className="space-y-1 rounded-xl bg-blue-50 p-3.5 text-sm text-slate-700">
              <p>Mã OTP đã được gửi tới <strong>{strippedPhone}</strong>.</p>
              <p>Mã OTP có hiệu lực {expiresIn % 60 === 0 ? expiresIn / 60 + " phút" : expiresIn + " giây"}.</p>
              <button
                type="button"
                disabled={pending !== null}
                onClick={returnToPhone}
                className="font-medium text-blue-700 hover:underline disabled:opacity-50"
              >
                Đổi số điện thoại
              </button>
            </div>

            <div>
              <label htmlFor="register-otp" className={labelClass}>Mã OTP</label>
              <div className="flex flex-wrap gap-2">
                <input
                  id="register-otp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={otpCode}
                  disabled={pending !== null}
                  onChange={(event) => setOtpCode(event.target.value.replace(/\D/g, ""))}
                  className={fieldClass + " min-w-24 flex-1"}
                />
                <button
                  type="button"
                  disabled={pending !== null || cooldown > 0}
                  onClick={requestOtp}
                  className="rounded-xl border border-blue-200 px-3 py-2.5 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50"
                >
                  Gửi lại mã{pending === "otp" ? "…" : cooldown > 0 ? " (" + cooldown + "s)" : ""}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="register-name" className={labelClass}>Họ và tên</label>
              <input
                id="register-name"
                type="text"
                autoComplete="name"
                required
                minLength={2}
                maxLength={100}
                value={fullName}
                onChange={(event) => setFullName(event.target.value)}
                placeholder="Nguyễn Văn An"
                className={fieldClass}
              />
            </div>

            <div>
              <label htmlFor="register-email" className={labelClass}>Email (không bắt buộc)</label>
              <input
                id="register-email"
                type="email"
                autoComplete="email"
                maxLength={255}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="an@example.com"
                className={fieldClass}
              />
            </div>

            <div>
              <label htmlFor="register-password" className={labelClass}>Mật khẩu</label>
              <div className="relative">
                <input
                  id="register-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={72}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Ít nhất 8 ký tự, có chữ và số"
                  className={fieldClass + " pr-12 [&::-ms-reveal]:hidden"}
                />
                <button
                  type="button"
                  aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-1 right-1.5 grid w-9 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                >
                  {showPassword ? <EyeOff aria-hidden="true" size={18} /> : <Eye aria-hidden="true" size={18} />}
                </button>
              </div>
            </div>

            <button type="submit" disabled={pending !== null} className={submitClass}>
              {pending === "register" ? "Đang tạo tài khoản…" : "Tạo tài khoản ngay"}
            </button>
          </form>
        )}

        <p className="mt-6 text-center text-sm text-slate-500">
          {!success && "Đã có tài khoản? "}
          <Link to="/login" className="text-blue-600 hover:underline font-medium">
            {success ? "Đến trang đăng nhập" : "Đăng nhập"}
          </Link>
        </p>
      </div>
    </div>
  );
};
