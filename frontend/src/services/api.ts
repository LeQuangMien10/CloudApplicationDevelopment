import axios, { AxiosError } from 'axios';
import { useAuthStore } from '../stores/useAuthStore';

export interface ApiErrorResponse {
  code: string;
  message: string;
  requestId?: string;
  details?: unknown;
}

/** Lỗi đã có response từ server: giữ lại mã lỗi và HTTP status để màn hình xử lý theo từng loại. */
export class ApiError extends Error {
  code?: string;
  status?: number;

  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export const api = axios.create({
  // Prefix /api theo quy ước của nhóm
  baseURL: import.meta.env.VITE_API_URL || 'http://localhost:3000/api',
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 10000,
});

// Tự động gắn accessToken vào header
api.interceptors.request.use((config) => {
  const token = useAuthStore.getState().token;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Xử lý response & lỗi tập trung
api.interceptors.response.use(
  (response) => response,
  (error: AxiosError<ApiErrorResponse>) => {
    const requestUrl = error.config?.url;
    const isLoginRequest = requestUrl === '/auth/login';
    const errorCode = error.response?.data?.code;

    // Xử lý khi token hết hạn hoặc tài khoản bị khóa (401 USER_LOCKED)
    if (error.response?.status === 401 && !isLoginRequest) {
      // App và LoginPage tự xử lý lỗi hồ sơ để giữ thông báo trên form đăng nhập.
      if (requestUrl !== '/auth/me') {
        useAuthStore.getState().logout();
        window.location.href = '/login';
      }
      return Promise.reject(new Error(errorCode === 'USER_LOCKED' ? 'Tài khoản của bạn đã bị khóa' : 'Phiên đăng nhập đã hết hạn'));
    }

    // Xử lý thông báo khi gọi API chưa làm (501 NOT_IMPLEMENTED từ TV3/TV5)
    if (error.response?.status === 501) {
      return Promise.reject(new Error('Tính năng này đang được phát triển bởi Backend (501 NOT_IMPLEMENTED)'));
    }

    const message = error.response?.data?.message || error.message || 'Lỗi hệ thống';
    return Promise.reject(new ApiError(message, errorCode, error.response?.status));
  }
);
