/**
 * Password Manager Service
 * Uses a fixed password "9015" for all users
 */

const SESSION_KEY = 'app_unlocked';
const FIXED_PASSWORD = '9015'; // Fixed password for all users

/**
 * Hash a password using SHA-256
 * @param {string} password - Plain text password
 * @returns {Promise<string>} - Hex encoded hash
 */
async function hashPassword(password) {
    const encoder = new TextEncoder();
    const data = encoder.encode(password);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// Pre-computed hash of "9015"
let FIXED_PASSWORD_HASH = null;

/**
 * Initialize the fixed password hash
 */
async function initPasswordHash() {
    if (!FIXED_PASSWORD_HASH) {
        FIXED_PASSWORD_HASH = await hashPassword(FIXED_PASSWORD);
    }
    return FIXED_PASSWORD_HASH;
}

/**
 * Check if a password has been set (always true for fixed password)
 * @returns {boolean}
 */
export function hasPassword() {
    return true;
}

/**
 * Verify password against fixed password
 * @param {string} password - Password to verify
 * @returns {Promise<boolean>}
 */
export async function verifyPassword(password) {
    await initPasswordHash();
    const hash = await hashPassword(password);
    return hash === FIXED_PASSWORD_HASH;
}

/**
 * Check if the app is currently unlocked
 * @returns {boolean}
 */
export function isUnlocked() {
    return sessionStorage.getItem(SESSION_KEY) === 'true';
}

/**
 * Unlock the app with password
 * @param {string} password - Password to unlock
 * @returns {Promise<boolean>} - True if unlocked successfully
 */
export async function unlock(password) {
    const isValid = await verifyPassword(password);
    if (isValid) {
        sessionStorage.setItem(SESSION_KEY, 'true');
        // Dispatch unlock event for UI updates
        window.dispatchEvent(new CustomEvent('app:unlocked'));
        return true;
    }
    return false;
}

/**
 * Lock the app
 */
export function lock() {
    sessionStorage.removeItem(SESSION_KEY);
    // Dispatch lock event for UI updates
    window.dispatchEvent(new CustomEvent('app:locked'));
}

// Removed setPassword, changePassword, resetPassword as we use fixed password
