/**
 * Unlock Dialog Component
 * Prompts user to enter the fixed password for protected features
 */
import { hasPassword, unlock, isUnlocked } from '../services/passwordManager.js';
import { icons } from './navbar.js';

/**
 * Show unlock dialog
 * @param {Function} onUnlock - Callback when successfully unlocked
 * @returns {HTMLElement} - Dialog element
 */
export function showUnlockDialog(onUnlock = null) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'unlock-dialog';

  overlay.innerHTML = `
    <div class="modal" style="max-width: 400px;">
      <div class="modal-header">
        <h3 class="modal-title">
          ${icons.settings}
          验证密码
        </h3>
        <button class="modal-close" id="unlock-close">
          ${icons.close}
        </button>
      </div>
      <div class="modal-body">
        <p class="text-secondary mb-4">
          此操作需要密码验证，请输入密码。
        </p>
        <form id="unlock-form" class="flex flex-col gap-4">
          <div class="form-group">
            <label class="form-label" for="unlock-password">
              密码
            </label>
            <input 
              type="password" 
              class="form-input" 
              id="unlock-password" 
              placeholder="请输入密码"
              autocomplete="current-password"
              required
            >
          </div>
          <div id="unlock-error" class="text-danger text-sm hidden"></div>
        </form>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="unlock-cancel">取消</button>
        <button class="btn btn-primary" id="unlock-submit">
          解锁
        </button>
      </div>
    </div>
  `;

  const form = overlay.querySelector('#unlock-form');
  const passwordInput = overlay.querySelector('#unlock-password');
  const errorEl = overlay.querySelector('#unlock-error');
  const submitBtn = overlay.querySelector('#unlock-submit');

  // Close dialog
  const closeDialog = () => {
    overlay.classList.remove('active');
    setTimeout(() => overlay.remove(), 200);
  };

  // Show error
  const showError = (message) => {
    errorEl.textContent = message;
    errorEl.classList.remove('hidden');
    passwordInput.focus();
  };

  // Hide error
  const hideError = () => {
    errorEl.classList.add('hidden');
  };

  // Handle submit
  const handleSubmit = async (e) => {
    e.preventDefault();
    hideError();

    const password = passwordInput.value;

    try {
      submitBtn.disabled = true;
      const success = await unlock(password);
      if (success) {
        closeDialog();
        if (onUnlock) onUnlock();
      } else {
        showError('密码不正确，请重试');
        submitBtn.disabled = false;
        passwordInput.value = '';
      }
    } catch (error) {
      showError('验证失败，请重试');
      submitBtn.disabled = false;
    }
  };

  // Event listeners
  overlay.querySelector('#unlock-close').addEventListener('click', closeDialog);
  overlay.querySelector('#unlock-cancel').addEventListener('click', closeDialog);
  overlay.querySelector('#unlock-submit').addEventListener('click', handleSubmit);
  form.addEventListener('submit', handleSubmit);

  // Clear error on input
  passwordInput.addEventListener('input', hideError);

  // Close on overlay click
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) {
      closeDialog();
    }
  });

  // Show modal
  document.body.appendChild(overlay);
  requestAnimationFrame(() => {
    overlay.classList.add('active');
    passwordInput.focus();
  });

  return overlay;
}

/**
 * Check if unlocked and show dialog if not
 * @param {Function} onUnlock - Callback when successfully unlocked
 * @returns {boolean} - True if already unlocked
 */
export function requireUnlock(onUnlock) {
  // Import at top of file, use directly
  const unlocked = isUnlocked();

  if (unlocked) {
    if (onUnlock) onUnlock();
    return true;
  }

  showUnlockDialog(onUnlock);
  return false;
}
