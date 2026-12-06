import React, { useEffect, useRef, useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { useAuthStore, type User } from "../stores/useAuthStore";
import { api, ApiError } from "../services/api";
import { Eye, EyeOff, Landmark } from "lucide-react";

function getLoginError(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return error instanceof Error ? error.message : "Đăng nhập không thành công";
  }

  if (error.status === 423 || error.status === 429) {
    const message = error.status === 423
      ? "Đăng nhập tạm khóa do nhập sai mật khẩu nhiều lần."
      : "Bạn đã gửi quá nhiều yêu cầu đăng nhập.";
    const seconds = error.retryAfter;
    if (seconds === undefined) return `${message} Vui lòng thử lại sau.`;

    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    const wait = minutes === 0 ? `${seconds} giây`
      : remainder === 0 ? `${minutes} phút` : `${minutes} phút ${remainder} giây`;
    return `${message} Vui lòng thử lại sau ${wait}.`;
  }

  if (error.status === 401) {
    return error.code === "USER_LOCKED"
      ? "Tài khoản của bạn đã bị khóa."
      : "Email, số điện thoại hoặc mật khẩu không đúng.";
  }

  return error.message;
}

export const LoginPage: React.FC = () => {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const { setToken, setUser, logout } = useAuthStore();
  const navigate = useNavigate();
  const hidePasswordTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (hidePasswordTimer.current !== null) {
        window.clearTimeout(hidePasswordTimer.current);
      }
    };
  }, []);

  function togglePasswordVisibility() {
    if (hidePasswordTimer.current !== null) {
      window.clearTimeout(hidePasswordTimer.current);
      hidePasswordTimer.current = null;
    }

    const visible = !showPassword;
    setShowPassword(visible);
    if (visible) {
      hidePasswordTimer.current = window.setTimeout(() => {
        hidePasswordTimer.current = null;
        setShowPassword(false);
      }, 3000);
    }
  }

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    const trimmedIdentifier = identifier.trim();
    if (trimmedIdentifier.length < 3 || trimmedIdentifier.length > 255) {
      setError("Email hoặc số điện thoại phải có từ 3 đến 255 ký tự.");
      return;
    }
    if (password.length < 1 || password.length > 72) {
      setError("Mật khẩu phải có từ 1 đến 72 ký tự.");
      return;
    }

    setLoading(true);
    setError("");

    try {
      // 1. POST /api/auth/login
      const loginRes = await api.post<{ accessToken: string; expiresIn: number }>("/auth/login", {
        identifier: trimmedIdentifier,
        password,
      });
      const accessToken = loginRes.data.accessToken;

      if (!accessToken) {
        throw new Error("Không nhận được accessToken từ server");
      }
      setToken(accessToken);

      // 2. GET /api/auth/me
      let user: User;
      try {
        const meRes = await api.get<User>("/auth/me");
        user = meRes.data;
        setUser(user);
      } catch (err) {
        logout();
        setError(err instanceof Error ? err.message : "Không thể tải thông tin người dùng");
        return;
      }

      const destination = user.role === "operator" ? "/operator" : user.role === "auditor" ? "/auditor" : "/";
      navigate(destination);
    } catch (err: unknown) {
      setError(getLoginError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-100 p-4">
      <div className="max-w-md w-full bg-white rounded-2xl shadow-lg p-8">
        <div className="flex justify-center mb-4">
          <div className="p-3 bg-blue-50 text-blue-600 rounded-2xl">
            <Landmark size={36} />
          </div>
        </div>
        <h2 className="text-2xl font-bold text-center text-slate-800 mb-2">
          Đăng nhập Ngân hàng Số
        </h2>
        <p className="text-sm text-slate-500 text-center mb-6">
          Mô phỏng giao dịch ngân hàng số Cloud-native
        </p>

        {error && (
          <div role="alert" className="mb-4 p-3.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-sm">
            {error}
          </div>
        )}

        <form onSubmit={handleLogin} noValidate className="space-y-4">
          <div>
            <label htmlFor="login-identifier" className="block text-sm font-medium text-slate-700 mb-1">
              Email hoặc số điện thoại
            </label>
            <input
              id="login-identifier"
              type="text"
              autoComplete="username"
              required
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="an@example.com hoặc 0901234567"
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-sm font-medium text-slate-700 mb-1">
              Mật khẩu
            </label>
            <div className="relative">
              <input
                id="login-password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-xl border border-slate-300 py-2.5 pl-3.5 pr-12 focus:ring-2 focus:ring-blue-500 focus:outline-none [&::-ms-reveal]:hidden"
              />
              <button
                type="button"
                aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                onClick={togglePasswordVisibility}
                className="absolute inset-y-1 right-1.5 grid w-9 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                {showPassword ? <EyeOff aria-hidden="true" size={18} /> : <Eye aria-hidden="true" size={18} />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white font-medium rounded-xl shadow transition"
          >
            {loading ? "Đang xác thực..." : "Đăng nhập"}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-slate-500">
          Chưa có tài khoản?{" "}
          <Link
            to="/register"
            className="text-blue-600 hover:underline font-medium"
          >
            Đăng ký ngay
          </Link>
        </p>
      </div>
    </div>
  );
};
