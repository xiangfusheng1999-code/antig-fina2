/**
 * @file navbar.js
 * @brief 全局导航栏与图标库组件
 * @details 提供 Obsidian/Alabaster 双主题切换按钮与全局锁定状态指示器
 */
export const icons = {
  dashboard: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="3" width="7" height="7" rx="1"/>
    <rect x="14" y="3" width="7" height="7" rx="1"/>
    <rect x="14" y="14" width="7" height="7" rx="1"/>
    <rect x="3" y="14" width="7" height="7" rx="1"/>
  </svg>`,

  wallet: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/>
    <path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/>
    <path d="M18 12a2 2 0 0 0 0 4h4v-4Z"/>
  </svg>`,

  settings: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>
    <circle cx="12" cy="12" r="3"/>
  </svg>`,

  plus: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 12h14"/>
    <path d="M12 5v14"/>
  </svg>`,

  upload: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
    <polyline points="17 8 12 3 7 8"/>
    <line x1="12" x2="12" y1="3" y2="15"/>
  </svg>`,

  download: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
    <polyline points="7 10 12 15 17 10"/>
    <line x1="12" x2="12" y1="15" y2="3"/>
  </svg>`,

  edit: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>
    <path d="m15 5 4 4"/>
  </svg>`,

  trash: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 6h18"/>
    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/>
    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
    <line x1="10" x2="10" y1="11" y2="17"/>
    <line x1="14" x2="14" y1="11" y2="17"/>
  </svg>`,

  refresh: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/>
    <path d="M21 3v5h-5"/>
    <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/>
    <path d="M8 16H3v5"/>
  </svg>`,

  warning: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/>
    <path d="M12 9v4"/>
    <path d="M12 17h.01"/>
  </svg>`,

  close: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M18 6 6 18"/>
    <path d="m6 6 12 12"/>
  </svg>`,

  chart: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 3v18h18"/>
    <path d="m19 9-5 5-4-4-3 3"/>
  </svg>`,

  pieChart: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21.21 15.89A10 10 0 1 1 8 2.83"/>
    <path d="M22 12A10 10 0 0 0 12 2v10z"/>
  </svg>`,

  empty: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M2 12a5 5 0 0 0 5 5 8 8 0 0 1 5 2 8 8 0 0 1 5-2 5 5 0 0 0 5-5V7h-5a8 8 0 0 0-5 2 8 8 0 0 0-5-2H2Z"/>
    <path d="M6 11c1.5 0 3 .5 3 2-2 0-3 0-3-2Z"/>
    <path d="M18 11c-1.5 0-3 .5-3 2 2 0 3 0 3-2Z"/>
  </svg>`,

  lock: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
    <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
  </svg>`,

  unlock: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
    <path d="M7 11V7a5 5 0 0 1 9.9-1"/>
  </svg>`,

  sun: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="4"/>
    <path d="M12 2v2"/>
    <path d="M12 20v2"/>
    <path d="m4.93 4.93 1.41 1.41"/>
    <path d="m17.66 17.66 1.41 1.41"/>
    <path d="M2 12h2"/>
    <path d="M20 12h2"/>
    <path d="m6.34 17.66-1.41 1.41"/>
    <path d="m19.07 4.93-1.41 1.41"/>
  </svg>`,

  moon: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>
  </svg>`
};

/**
 * @brief 创建顶部导航栏组件
 * @param {string} [currentPage='dashboard'] 当前激活页面标识
 * @return {HTMLElement} 导航栏 DOM 元素
 */
export function createNavbar(currentPage = 'dashboard') {
  const nav = document.createElement('nav');
  nav.className = 'navbar';
  nav.innerHTML = `
    <div class="container navbar-content">
      <div class="navbar-brand">
        <div class="brand-mark">${icons.pieChart}</div>
        <div class="brand-text">
          <span class="brand-title">财务汇总</span>
          <span class="brand-tag">Wealth</span>
        </div>
      </div>
      <ul class="navbar-nav">
        <li>
          <a class="nav-link ${currentPage === 'dashboard' ? 'active' : ''}" data-page="dashboard">
            ${icons.dashboard}
            <span>总览</span>
          </a>
        </li>
        <li>
          <a class="nav-link ${currentPage === 'assets' ? 'active' : ''}" data-page="assets">
            ${icons.wallet}
            <span>资产管理</span>
          </a>
        </li>
        <li>
          <a class="nav-link ${currentPage === 'reconciliation' ? 'active' : ''}" data-page="reconciliation">
            ${icons.chart}
            <span>收益对账</span>
          </a>
        </li>
        <li>
          <a class="nav-link ${currentPage === 'settings' ? 'active' : ''}" data-page="settings">
            ${icons.settings}
            <span>设置</span>
          </a>
        </li>
      </ul>
      <div class="navbar-actions">
        <button class="icon-btn" id="theme-toggle-btn" title="切换浅色/深色主题" aria-label="切换主题">
          <span id="theme-icon">${icons.sun}</span>
        </button>
        <button class="lock-pill" id="lock-status-btn" title="锁定状态">
          <span id="lock-icon">${icons.lock}</span>
          <span class="lock-label" id="lock-label">已锁定</span>
        </button>
      </div>
    </div>
  `;

  setupThemeToggle(nav);
  setupLockStatusButton(nav);

  return nav;
}

/**
 * @brief 初始化深浅主题切换按钮逻辑
 * @param {HTMLElement} nav 导航栏 DOM 元素
 */
function setupThemeToggle(nav) {
  const btn = nav.querySelector('#theme-toggle-btn');
  const iconEl = nav.querySelector('#theme-icon');
  if (!btn || !iconEl) return;

  const syncIcon = () => {
    const isLight = document.documentElement.dataset.theme === 'light';
    iconEl.innerHTML = isLight ? icons.moon : icons.sun;
    btn.title = isLight ? '切换到 Obsidian 深色主题' : '切换到 Alabaster 浅色主题';
  };

  syncIcon();

  btn.addEventListener('click', () => {
    const isLight = document.documentElement.dataset.theme === 'light';
    const nextTheme = isLight ? 'dark' : 'light';
    document.documentElement.dataset.theme = nextTheme;
    try {
      localStorage.setItem('fina-theme', nextTheme);
    } catch (e) {
      // 忽略存储限制
    }
    syncIcon();
    window.dispatchEvent(new CustomEvent('app:theme-changed', { detail: nextTheme }));
  });
}

/**
 * @brief 初始化锁定状态胶囊按钮
 * @param {HTMLElement} nav 导航栏 DOM 元素
 */
function setupLockStatusButton(nav) {
  const btn = nav.querySelector('#lock-status-btn');
  const iconEl = nav.querySelector('#lock-icon');
  const labelEl = nav.querySelector('#lock-label');

  import('../services/passwordManager.js').then(({ isUnlocked, lock }) => {
    import('../components/unlockDialog.js').then(({ showUnlockDialog }) => {
      const updateIcon = () => {
        const unlocked = isUnlocked();
        iconEl.innerHTML = unlocked ? icons.unlock : icons.lock;
        if (labelEl) labelEl.textContent = unlocked ? '已解锁' : '已锁定';
        btn.title = unlocked ? '点击锁定' : '点击解锁';
        btn.classList.toggle('unlocked', unlocked);
      };

      updateIcon();

      window.addEventListener('app:locked', updateIcon);
      window.addEventListener('app:unlocked', updateIcon);

      btn.addEventListener('click', () => {
        if (isUnlocked()) {
          lock();
        } else {
          showUnlockDialog(() => {});
        }
      });
    });
  });
}

/**
 * @brief 获取市场徽章对应的 CSS 类名
 * @param {string} market 市场名称
 * @return {string} 徽章样式类名
 */
export function getMarketBadgeClass(market) {
  const classes = {
    'A股': 'badge-a-share',
    '美股': 'badge-us-stock',
    '港股': 'badge-hk-stock',
    '现金及等价物': 'badge-cash',
    '现金': 'badge-cash',
    '现金等价物': 'badge-cash',
    '国债': 'badge-cash'
  };
  return classes[market] || 'badge-primary';
}
