/**
 * Main Application Entry Point
 */
import './styles/index.css';
import { createNavbar } from './components/navbar.js';
import { renderDashboard } from './pages/dashboard.js';
import { renderAssets } from './pages/assets.js';
import { renderReconciliation } from './pages/reconciliation.js';
import { renderSettings } from './pages/settings.js';
import { runStartupAutoRefresh } from './services/priceRefreshService.js';

// Current page state
let currentPage = 'dashboard';

/**
 * Initialize the application
 */
async function init() {
  const app = document.querySelector('#app');

  // Render initial layout
  app.innerHTML = '';
  app.appendChild(createNavbar(currentPage));

  const mainContent = document.createElement('main');
  mainContent.id = 'main-content';
  app.appendChild(mainContent);

  // Setup navigation
  setupNavigation();

  // Render initial page
  await navigateTo(currentPage);

  // 每次打开应用自动刷新一次最新行情、汇率并更新今日资产快照（异步不阻塞首屏）
  runStartupAutoRefresh();
}

/**
 * Setup navigation event handlers
 */
function setupNavigation() {
  // Click handler for nav links
  document.addEventListener('click', (e) => {
    const navLink = e.target.closest('.nav-link');
    if (navLink) {
      e.preventDefault();
      const page = navLink.dataset.page;
      if (page && page !== currentPage) {
        navigateTo(page);
      }
    }
  });

  // Custom navigation event
  window.addEventListener('navigate', (e) => {
    const page = e.detail;
    if (page && page !== currentPage) {
      navigateTo(page);
    }
  });
}

/**
 * Navigate to a page
 */
async function navigateTo(page) {
  currentPage = page;

  // Update navbar
  const navLinks = document.querySelectorAll('.nav-link');
  navLinks.forEach(link => {
    link.classList.toggle('active', link.dataset.page === page);
  });

  // Render page content
  const mainContent = document.querySelector('#main-content');
  mainContent.innerHTML = '<div class="page-loading"><div class="loading-spinner"></div><span class="text-secondary text-sm">正在加载资产视图...</span></div>';

  try {
    switch (page) {
      case 'dashboard':
        await renderDashboard(mainContent);
        break;
      case 'assets':
        await renderAssets(mainContent);
        break;
      case 'reconciliation':
        await renderReconciliation(mainContent);
        break;
      case 'settings':
        await renderSettings(mainContent);
        break;
      default:
        await renderDashboard(mainContent);
    }
  } catch (error) {
    console.error('Failed to render page:', error);
    mainContent.innerHTML = `
      <div class="page">
        <div class="container">
          <div class="alert alert-danger">
            加载页面失败: ${error.message}
          </div>
        </div>
      </div>
    `;
  }
}

// Start the app
init().catch(console.error);
