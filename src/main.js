/**
 * Main Application Entry Point
 */
import './styles/index.css';
import { createNavbar } from './components/navbar.js';
import { renderDashboard } from './pages/dashboard.js';
import { renderAssets } from './pages/assets.js';
import { renderSettings } from './pages/settings.js';
import { renderAuthPage } from './components/authPage.js';
import { onAuthChange, signOutUser } from './services/firebase.js';

// Current page state
let currentPage = 'dashboard';
let currentUser = null;
let navigationBound = false;

/**
 * Initialize the application
 */
async function init() {
  const app = document.querySelector('#app');

  onAuthChange(async (user) => {
    currentUser = user;
    if (!currentUser) {
      app.innerHTML = '';
      renderAuthPage(app);
      return;
    }

    // Render initial layout
    app.innerHTML = '';
    const navbar = createNavbar(currentPage, currentUser);
    app.appendChild(navbar);

    const mainContent = document.createElement('main');
    mainContent.id = 'main-content';
    app.appendChild(mainContent);

    // Setup navigation
    if (!navigationBound) {
      setupNavigation();
      navigationBound = true;
    }

    navbar.querySelector('#logout-btn')?.addEventListener('click', async () => {
      await signOutUser();
    });

    // Render initial page
    await navigateTo(currentPage);
  });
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
  if (!currentUser) return;
  currentPage = page;

  // Update navbar
  const navLinks = document.querySelectorAll('.nav-link');
  navLinks.forEach(link => {
    link.classList.toggle('active', link.dataset.page === page);
  });

  // Render page content
  const mainContent = document.querySelector('#main-content');
  mainContent.innerHTML = '<div class="flex justify-center items-center" style="height: 50vh;"><div class="text-secondary">加载中...</div></div>';

  try {
    switch (page) {
      case 'dashboard':
        await renderDashboard(mainContent);
        break;
      case 'assets':
        await renderAssets(mainContent);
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
