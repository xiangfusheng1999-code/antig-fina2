/**
 * 登录/注册页面组件
 */
import { signInWithEmail, signUpWithEmail, signInWithGoogle } from '../services/firebase.js';
import { icons } from './navbar.js';

export function renderAuthPage(container) {
  let mode = 'login';

  const render = () => {
    const title = mode === 'login' ? '登录' : '注册';
    const switchText = mode === 'login' ? '没有账号？去注册' : '已有账号？去登录';
    const submitText = mode === 'login' ? '登录' : '注册';

    container.innerHTML = `
      <div class="page auth-page">
        <div class="container auth-container">
          <div class="card auth-card">
            <div class="auth-header">
              <div class="auth-logo">${icons.pieChart}</div>
              <h1 class="auth-title">财务汇总</h1>
              <p class="auth-subtitle">登录后即可在多端同步使用</p>
            </div>

            <div class="auth-tabs">
              <button class="auth-tab ${mode === 'login' ? 'active' : ''}" data-mode="login">登录</button>
              <button class="auth-tab ${mode === 'signup' ? 'active' : ''}" data-mode="signup">注册</button>
            </div>

            <form class="auth-form" id="auth-form">
              <div class="form-group">
                <label class="form-label" for="auth-email">邮箱</label>
                <input class="form-input" id="auth-email" type="email" required placeholder="you@example.com">
              </div>
              <div class="form-group">
                <label class="form-label" for="auth-password">密码</label>
                <input class="form-input" id="auth-password" type="password" required minlength="6" placeholder="至少 6 位">
              </div>

              <div class="auth-error hidden" id="auth-error"></div>

              <button class="btn btn-primary btn-lg" type="submit" id="auth-submit">${submitText}</button>
            </form>

            <div class="auth-divider">
              <span>或</span>
            </div>

            <button class="btn btn-secondary btn-lg" id="google-login">
              ${icons.dashboard}
              使用 Google 登录
            </button>

            <button class="btn btn-ghost auth-switch" id="auth-switch">${switchText}</button>
          </div>
        </div>
      </div>
    `;

    const form = container.querySelector('#auth-form');
    const errorEl = container.querySelector('#auth-error');
    const submitBtn = container.querySelector('#auth-submit');
    const googleBtn = container.querySelector('#google-login');

    const setError = (message) => {
      if (!message) {
        errorEl.classList.add('hidden');
        errorEl.textContent = '';
        return;
      }
      errorEl.textContent = message;
      errorEl.classList.remove('hidden');
    };

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setError('');
      submitBtn.disabled = true;

      const email = container.querySelector('#auth-email').value.trim();
      const password = container.querySelector('#auth-password').value.trim();

      try {
        if (mode === 'login') {
          await signInWithEmail(email, password);
        } else {
          await signUpWithEmail(email, password);
        }
      } catch (error) {
        setError(error.message || '操作失败，请重试');
      } finally {
        submitBtn.disabled = false;
      }
    });

    googleBtn.addEventListener('click', async () => {
      setError('');
      googleBtn.disabled = true;
      try {
        await signInWithGoogle();
      } catch (error) {
        setError(error.message || 'Google 登录失败');
      } finally {
        googleBtn.disabled = false;
      }
    });

    container.querySelectorAll('.auth-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        mode = tab.dataset.mode;
        render();
      });
    });

    container.querySelector('#auth-switch').addEventListener('click', () => {
      mode = mode === 'login' ? 'signup' : 'login';
      render();
    });
  };

  render();
}
