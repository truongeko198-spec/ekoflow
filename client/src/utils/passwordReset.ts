// Đánh dấu phiên vừa vào bằng "Quên mật khẩu" (OTP email), để hộp đổi mật khẩu bắt buộc
// không hỏi mật khẩu cũ. Máy chủ vẫn tự kiểm tra phiên trước khi cho đổi.
export const PASSWORD_RESET_FLAG = 'ekoflow.passwordResetViaOtp';

export function isPasswordResetSession(): boolean {
  try {
    return window.sessionStorage.getItem(PASSWORD_RESET_FLAG) === '1';
  } catch {
    return false;
  }
}

export function setPasswordResetSession(active: boolean): void {
  try {
    if (active) window.sessionStorage.setItem(PASSWORD_RESET_FLAG, '1');
    else window.sessionStorage.removeItem(PASSWORD_RESET_FLAG);
  } catch {
    // sessionStorage có thể bị chặn; bỏ qua
  }
}
