/**
 * @file smartSyncModal.js
 * @brief 智能持仓同步弹窗组件
 * @details 支持三种同步方式（截图 AI 识别、文本快录、IBKR Flex 一键拉取）、多券商自动识别及按所属账户 Diff 局部覆盖
 */
import { assetService, cloudSettingsService } from '../db/database.js';
import { formatCurrency } from '../services/exchangeRate.js';
import { icons } from './navbar.js';
import {
    PRESET_ACCOUNTS,
    DEFAULT_ACCOUNT,
    normalizeAccountName,
    parseAccountLabel,
    formatAccountName,
    extractAccountSuffix,
    parseQuickHoldingsText,
    parseIbkrFlexXml,
    diagnoseIbkrFlexXml,
    parseHoldingsFromImages,
    computeAccountDiff,
    computeMultiAccountDiffs,
    applyAccountDiff
} from '../services/accountSyncService.js';
import {
    parseIbkrActivityCsv,
    deduplicateLedgerEntries,
    validateIbkrStatements
} from '../services/ibkrStatementParser.js';
import {
    parseDongwuStatementXlsx,
    validateDongwuStatements
} from '../services/dongwuStatementParser.js';
import { ledgerService } from '../services/ledgerService.js';

const GEMINI_KEY_STORAGE = 'fina-gemini-api-key';
const IBKR_STORAGE = 'fina-ibkr-flex';

/**
 * @brief 读取本地保存的 Gemini API Key
 * @return {string} API Key 字符串
 */
function loadSavedGeminiKey() {
    try {
        return localStorage.getItem(GEMINI_KEY_STORAGE) || '';
    } catch (e) {
        return '';
    }
}

/**
 * @brief 读取本地保存的 IBKR Flex 凭据
 * @return {{ token: string, queryId: string }} 凭据对象
 */
function loadSavedIbkrCreds() {
    try {
        const raw = localStorage.getItem(IBKR_STORAGE);
        if (!raw) return { token: '', queryId: '' };
        const parsed = JSON.parse(raw);
        return {
            token: parsed?.token || '',
            queryId: parsed?.queryId || ''
        };
    } catch (e) {
        return { token: '', queryId: '' };
    }
}

/**
 * @brief 打开智能持仓同步弹窗
 * @param {Function|null} [onSynced=null] 同步完成后的刷新回调
 * @param {Object} [options={}] 弹窗配置选项
 * @param {'image'|'text'|'ibkr'} [options.initialTab='image'] 默认激活的标签页
 */
export function showSmartSyncModal(onSynced = null, options = {}) {
    const existing = document.querySelector('#smart-sync-modal');
    if (existing) existing.remove();

    const savedKey = loadSavedGeminiKey();
    const savedIbkr = loadSavedIbkrCreds();

    let activeTab = ['image', 'text', 'ibkr'].includes(options.initialTab) ? options.initialTab : 'image';
    let selectedFiles = [];
    let incomingItems = [];
    let currentDiffs = [];
    let cachedExistingAssets = null;
    let keyDirty = false;
    let pendingLedgerPayload = null;

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.id = 'smart-sync-modal';

    overlay.innerHTML = `
      <div class="modal modal-wide">
        <div class="modal-header">
          <h3 class="modal-title">
            ${icons.upload}
            智能同步持仓（按账户局部更新）
          </h3>
          <button class="modal-close" id="sync-modal-close">${icons.close}</button>
        </div>
        <div class="modal-body flex flex-col gap-4">
          <div id="sync-feedback" class="hidden"></div>

          <!-- 目标账户选择 + 方式切换 -->
          <div class="form-row" style="align-items: end;">
            <div class="sync-account-pair">
              <div class="form-group">
                <label class="form-label" for="sync-account-broker">目标券商 / 平台</label>
                <input type="text" class="form-input" id="sync-account-broker" list="sync-account-presets" value="${DEFAULT_ACCOUNT}" placeholder="如 IBKR / 东吴证券 / 平安证券">
                <datalist id="sync-account-presets">
                  ${PRESET_ACCOUNTS.map(acc => `<option value="${acc}"></option>`).join('')}
                </datalist>
              </div>
              <div class="form-group">
                <label class="form-label" for="sync-account-suffix">尾号（选填）</label>
                <input type="text" class="form-input font-mono" id="sync-account-suffix" maxlength="8" placeholder="3883 / 5801">
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">数据来源</label>
              <div class="segmented-control sync-tab-control" style="width: 100%;">
                <button type="button" class="segmented-btn active flex-1" data-sync-tab="image">截图 AI 识别</button>
                <button type="button" class="segmented-btn flex-1" data-sync-tab="text">文本快录</button>
                <button type="button" class="segmented-btn flex-1" data-sync-tab="ibkr">IBKR Flex</button>
              </div>
            </div>
          </div>

          <!-- Tab 1: 截图 AI 识别 -->
          <div id="sync-panel-image" class="flex flex-col gap-3">
            <div class="paste-dropzone" id="sync-paste-zone">
              <div class="font-medium text-sm">按 Ctrl+V 直接粘贴截图，或点击下方按钮选图</div>
              <div class="text-xs text-secondary mt-1">支持同花顺、东吴证券、平安证券、雪球、富途、长桥、东方财富、支付宝等截图（支持一次多张）</div>
              <label class="btn btn-secondary btn-sm btn-file-label mt-3" for="sync-image-input">
                ${icons.upload}
                <span>选择截图文件</span>
                <input type="file" id="sync-image-input" accept="image/*" multiple>
              </label>
            </div>
            <div id="sync-image-previews" class="image-preview-strip hidden"></div>
            <label class="flex items-center gap-2 text-xs text-secondary" style="cursor: pointer;">
              <input type="checkbox" id="sync-auto-detect-account" checked>
              自动识别每张截图顶部的券商名称与客户号尾号（多张不同券商截图时自动分账户更新）
            </label>
            <div class="form-row" style="align-items: end;">
              <div class="form-group">
                <label class="form-label" for="sync-gemini-key">
                  Google AI Studio API Key
                  <span class="text-xs text-secondary" id="sync-gemini-status">${savedKey ? '（已缓存本地，正在校验云端...）' : '（未配置）'}</span>
                </label>
                <input type="password" class="form-input" id="sync-gemini-key" value="${savedKey}" placeholder="粘贴 AIza... 或 AQ.... 开头的 Key（电脑/手机云端同步）">
              </div>
              <div class="flex justify-end gap-2">
                <button type="button" class="btn btn-secondary" id="sync-save-key-btn">保存 Key 到云端</button>
                <button type="button" class="btn btn-primary" id="sync-run-ai-btn">开始 AI 识别</button>
              </div>
            </div>
          </div>

          <!-- Tab 2: 文本/表格快录（免 Key） -->
          <div id="sync-panel-text" class="flex flex-col gap-3 hidden">
            <div class="form-group">
              <label class="form-label" for="sync-text-input">粘贴持仓文本（免 API Key，支持空格/逗号/Tab 分隔）</label>
              <textarea class="form-input" id="sync-text-input" rows="5" placeholder="示例（每行一条）：&#10;AAPL 100 225.5&#10;00700.HK 腾讯控股 500 400&#10;600519 贵州茅台 100 1500&#10;招行活期现金 85000"></textarea>
            </div>
            <div class="flex justify-end">
              <button type="button" class="btn btn-primary" id="sync-parse-text-btn">解析持仓并预览 Diff</button>
            </div>
          </div>

          <!-- Tab 3: IBKR Flex 官方一键同步 -->
          <div id="sync-panel-ibkr" class="flex flex-col gap-3 hidden">
            <div class="form-row">
              <div class="form-group">
                <label class="form-label" for="sync-ibkr-token">IBKR Flex Token</label>
                <input type="password" class="form-input" id="sync-ibkr-token" value="${savedIbkr.token}" placeholder="粘贴 IBKR Flex Web Service Token">
              </div>
              <div class="form-group">
                <label class="form-label" for="sync-ibkr-query">Flex Query ID</label>
                <input type="text" class="form-input" id="sync-ibkr-query" value="${savedIbkr.queryId}" placeholder="纯数字 Query ID，如 123456">
              </div>
            </div>
            <div class="flex justify-between items-center gap-3" style="flex-wrap: wrap;">
              <label class="flex items-center gap-2 text-xs text-secondary" style="cursor: pointer;">
                <input type="checkbox" id="sync-ibkr-remember" ${savedIbkr.token ? 'checked' : ''}>
                在本机浏览器记住凭据（不上传云端）
              </label>
              <div class="flex items-center gap-2" style="flex-wrap: wrap;">
                <label class="btn btn-secondary btn-sm btn-file-label" for="sync-ibkr-xml-file" title="如果已有从 IBKR 下载的 XML 报表可直接导入">
                  ${icons.upload}
                  <span>导入 IBKR XML 文件</span>
                  <input type="file" id="sync-ibkr-xml-file" accept=".xml,text/xml">
                </label>
                <label class="btn btn-secondary btn-sm btn-file-label" for="sync-ibkr-csv-files" title="上传 IBKR 活动报表 CSV 或东吴证券单户对账单 XLSX（自动校验连续性并去重写入云端账本）">
                  ${icons.upload}
                  <span>导入对账单 (IBKR CSV / 东吴 XLSX)</span>
                  <input type="file" id="sync-ibkr-csv-files" accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple>
                </label>
                <button type="button" class="btn btn-primary" id="sync-run-ibkr-btn">拉取 IBKR 最新持仓</button>
              </div>
            </div>
            <div id="ibkr-ledger-preview" class="hidden" style="border: 1px solid var(--color-border); border-radius: var(--radius-lg); padding: 12px; background: var(--color-background-tertiary);"></div>
          </div>

          <!-- 统一 Diff 预览区 -->
          <div id="sync-diff-section" class="hidden flex flex-col gap-3" style="border-top: 1px solid var(--color-border); padding-top: 14px;">
            <div class="flex justify-between items-center gap-2" style="flex-wrap: wrap;">
              <div class="flex items-center gap-2" id="sync-diff-badges"></div>
              <label class="flex items-center gap-2 text-xs text-secondary" style="cursor: pointer;">
                <input type="checkbox" id="sync-remove-missing">
                同步移除该账户中未出现的旧持仓（清仓）
              </label>
            </div>
            <div class="table-container" style="max-height: 240px; overflow-y: auto; border: 1px solid var(--color-border); border-radius: var(--radius-lg);">
              <table class="table">
                <thead>
                  <tr>
                    <th>状态</th>
                    <th>所属账户</th>
                    <th>资产名称 / 代码</th>
                    <th>市场</th>
                    <th class="text-right">新数量</th>
                    <th class="text-right">新单价</th>
                  </tr>
                </thead>
                <tbody id="sync-diff-body"></tbody>
              </table>
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="sync-cancel-btn">关闭</button>
          <button type="button" class="btn btn-primary hidden" id="sync-apply-btn">确认同步到账户</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('active'));

    const feedbackEl = overlay.querySelector('#sync-feedback');
    const accountBrokerInput = overlay.querySelector('#sync-account-broker');
    const accountSuffixInput = overlay.querySelector('#sync-account-suffix');
    const accountDatalist = overlay.querySelector('#sync-account-presets');
    const autoDetectChk = overlay.querySelector('#sync-auto-detect-account');

    /**
     * @brief 读取当前选中的标准目标账户名称（含尾号，如 IBKR(3883)）
     * @return {string} 标准化后的账户名称
     */
    const getSelectedTargetAccount = () => formatAccountName(
        accountBrokerInput.value,
        extractAccountSuffix(accountSuffixInput.value)
    );

    /**
     * @brief 根据完整账户字符串反向拆分填充“券商 + 尾号”两栏
     * @param {string} accountLabel 完整账户名
     */
    const setTargetAccountInputs = (accountLabel) => {
        const parsed = parseAccountLabel(accountLabel);
        accountBrokerInput.value = parsed.broker;
        accountSuffixInput.value = parsed.suffix;
    };

    // 异步补充云端已有的带尾号账户选项
    assetService.getAll().then(allAssets => {
        cachedExistingAssets = allAssets;
        if (!overlay.isConnected || !accountDatalist) return;
        const merged = Array.from(new Set([
            ...allAssets.map(a => normalizeAccountName(a.account)).filter(Boolean),
            ...PRESET_ACCOUNTS
        ]));
        accountDatalist.innerHTML = merged.map(acc => `<option value="${acc}"></option>`).join('');
    }).catch(() => {});
    const geminiKeyInput = overlay.querySelector('#sync-gemini-key');
    const geminiStatusEl = overlay.querySelector('#sync-gemini-status');
    const diffSection = overlay.querySelector('#sync-diff-section');
    const diffBadges = overlay.querySelector('#sync-diff-badges');
    const diffBody = overlay.querySelector('#sync-diff-body');
    const removeMissingChk = overlay.querySelector('#sync-remove-missing');
    const applyBtn = overlay.querySelector('#sync-apply-btn');
    const previewStrip = overlay.querySelector('#sync-image-previews');

    geminiKeyInput.addEventListener('input', () => {
        keyDirty = true;
    });

    // 异步拉取云端保存的 Gemini API Key（电脑与手机共享）
    cloudSettingsService.getGeminiApiKey().then(cloudKey => {
        if (!overlay.isConnected) return;
        if (cloudKey && !keyDirty) {
            geminiKeyInput.value = cloudKey;
            geminiStatusEl.textContent = '（云端已同步，电脑/手机通用）';
        } else if (!cloudKey && !geminiKeyInput.value.trim()) {
            geminiStatusEl.textContent = '（未配置）';
        }
    }).catch(() => {
        if (overlay.isConnected && savedKey) {
            geminiStatusEl.textContent = '（使用本地缓存）';
        }
    });

    let previewObjectUrls = [];

    /**
     * @brief 释放已生成的图片预览 ObjectURL，避免移动端长列表内存泄漏
     */
    const revokePreviewUrls = () => {
        for (const u of previewObjectUrls) {
            try {
                URL.revokeObjectURL(u);
            } catch {
                // 忽略释放异常
            }
        }
        previewObjectUrls = [];
    };

    const closeModal = () => {
        revokePreviewUrls();
        overlay.classList.remove('active');
        setTimeout(() => overlay.remove(), 200);
    };

    const showFeedback = (msg, type = 'primary') => {
        feedbackEl.className = `alert alert-${type}`;
        feedbackEl.textContent = msg;
        feedbackEl.classList.remove('hidden');
    };

    const hideFeedback = () => {
        feedbackEl.classList.add('hidden');
    };

    /**
     * @brief 渲染截图缩略图预览条
     */
    const renderImagePreviews = () => {
        revokePreviewUrls();
        if (selectedFiles.length === 0) {
            previewStrip.classList.add('hidden');
            previewStrip.innerHTML = '';
            return;
        }
        previewStrip.classList.remove('hidden');
        previewStrip.innerHTML = selectedFiles.map((file, idx) => {
            const url = URL.createObjectURL(file);
            previewObjectUrls.push(url);
            return `
              <div class="image-thumb-item">
                <img src="${url}" alt="持仓截图 ${idx + 1}">
                <button type="button" class="image-thumb-remove" data-remove-img="${idx}" title="移除">×</button>
              </div>
            `;
        }).join('');
    };

    /**
     * @brief 刷新 Diff 预览表格（强制向服务端拉取最新资产进行对比，支持多账户自动归并）
     * @param {boolean} [forceRefreshAssets=false] 是否强制重新拉取云端持仓
     */
    const refreshDiffPreview = async (forceRefreshAssets = false) => {
        if (!cachedExistingAssets || forceRefreshAssets) {
            cachedExistingAssets = await assetService.getAll();
        }
        const fallbackAccount = getSelectedTargetAccount();
        const isMultiAuto = activeTab === 'image' && autoDetectChk?.checked;

        currentDiffs = isMultiAuto
            ? computeMultiAccountDiffs(cachedExistingAssets, incomingItems, fallbackAccount)
            : [computeAccountDiff(cachedExistingAssets, incomingItems, fallbackAccount)];

        const targetAccounts = currentDiffs.map(d => d.account);
        const totalAdded = currentDiffs.reduce((s, d) => s + d.added.length, 0);
        const totalUpdated = currentDiffs.reduce((s, d) => s + d.updated.length, 0);
        const totalUnchanged = currentDiffs.reduce((s, d) => s + d.unchanged.length, 0);
        const totalRemoved = currentDiffs.reduce((s, d) => s + d.removed.length, 0);

        diffSection.classList.remove('hidden');
        applyBtn.classList.remove('hidden');
        applyBtn.textContent = targetAccounts.length > 1
            ? `确认同步 ${targetAccounts.length} 个账户（${targetAccounts.join(' / ')}）`
            : `确认同步到「${targetAccounts[0] || fallbackAccount}」`;

        diffBadges.innerHTML = `
          <span class="badge badge-danger">新增 ${totalAdded}</span>
          <span class="badge badge-warning">更新 ${totalUpdated}</span>
          <span class="badge badge-success">未变 ${totalUnchanged}</span>
          <span class="badge badge-primary">待清仓 ${totalRemoved}</span>
        `;

        const rowsHtml = [];
        currentDiffs.forEach((diff, diffIdx) => {
            diff.added.forEach((item, idx) => rowsHtml.push({ status: '新增', badge: 'badge-danger', account: diff.account, item, kind: 'added', diffIdx, idx, oldQty: null }));
            diff.updated.forEach(({ existing, incoming }, idx) => rowsHtml.push({ status: '更新', badge: 'badge-warning', account: diff.account, item: incoming, kind: 'updated', diffIdx, idx, oldQty: existing.quantity }));
            diff.unchanged.forEach(({ incoming }, idx) => rowsHtml.push({ status: '未变', badge: 'badge-success', account: diff.account, item: incoming, kind: 'unchanged', diffIdx, idx, oldQty: incoming.quantity }));
            if (removeMissingChk.checked) {
                diff.removed.forEach((item, idx) => rowsHtml.push({ status: '清仓移除', badge: 'badge-primary', account: diff.account, item, kind: 'removed', diffIdx, idx, oldQty: item.quantity }));
            }
        });

        if (rowsHtml.length === 0) {
            diffBody.innerHTML = '<tr><td colspan="6" class="text-center text-secondary">未解析到有效持仓记录</td></tr>';
            return;
        }

        diffBody.innerHTML = rowsHtml.map(row => {
            const isEditable = row.kind === 'added' || row.kind === 'updated';
            const subCode = row.item.symbol ? `<span class="text-xs text-secondary font-mono">${row.item.symbol}</span>` : '';
            const qtyHint = row.oldQty !== null && row.kind === 'updated'
                ? `<div class="text-xs text-secondary font-mono">原: ${row.oldQty}</div>`
                : '';

            return `
              <tr>
                <td><span class="badge ${row.badge}">${row.status}</span></td>
                <td><span class="badge badge-primary">${row.account}</span></td>
                <td>
                  <div class="font-medium">${row.item.name}</div>
                  ${subCode}
                </td>
                <td><span class="text-xs">${row.item.market} (${row.item.currency})</span></td>
                <td class="text-right">
                  ${isEditable
                    ? `<input type="number" step="any" class="form-input diff-inline-input" data-diff-idx="${row.diffIdx}" data-edit-field="quantity" data-edit-kind="${row.kind}" data-edit-idx="${row.idx}" value="${row.item.quantity}">`
                    : `<span class="font-mono">${row.item.quantity}</span>`}
                  ${qtyHint}
                </td>
                <td class="text-right">
                  ${isEditable
                    ? `<input type="number" step="any" class="form-input diff-inline-input" data-diff-idx="${row.diffIdx}" data-edit-field="price" data-edit-kind="${row.kind}" data-edit-idx="${row.idx}" value="${row.item.price}">`
                    : `<span class="font-mono">${formatCurrency(row.item.price, row.item.currency)}</span>`}
                </td>
              </tr>
            `;
        }).join('');
    };

    /**
     * @brief 切换当前激活的数据来源标签页
     * @param {'image'|'text'|'ibkr'} tabName 目标标签页
     */
    const activateTab = (tabName) => {
        activeTab = tabName;
        overlay.querySelectorAll('[data-sync-tab]').forEach(b => b.classList.toggle('active', b.dataset.syncTab === activeTab));
        overlay.querySelector('#sync-panel-image').classList.toggle('hidden', activeTab !== 'image');
        overlay.querySelector('#sync-panel-text').classList.toggle('hidden', activeTab !== 'text');
        overlay.querySelector('#sync-panel-ibkr').classList.toggle('hidden', activeTab !== 'ibkr');

        if (activeTab === 'ibkr') {
            const curBroker = accountBrokerInput.value.trim();
            if (!curBroker || curBroker === DEFAULT_ACCOUNT) {
                accountBrokerInput.value = 'IBKR';
            }
            removeMissingChk.checked = true;
        } else {
            removeMissingChk.checked = false;
        }

        if (incomingItems.length > 0) {
            refreshDiffPreview();
        }
    };

    // Tab 切换
    overlay.querySelectorAll('[data-sync-tab]').forEach(btn => {
        btn.addEventListener('click', () => activateTab(btn.dataset.syncTab));
    });
    activateTab(activeTab);

    // 关闭弹窗
    overlay.querySelector('#sync-modal-close')?.addEventListener('click', closeModal);
    overlay.querySelector('#sync-cancel-btn')?.addEventListener('click', closeModal);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeModal();
    });

    // 账户名称变更时自动拆填带尾号预设项，并即时重算 Diff
    accountBrokerInput.addEventListener('input', () => {
        if (/[（(]/.test(accountBrokerInput.value)) {
            const parsed = parseAccountLabel(accountBrokerInput.value);
            if (parsed.suffix) {
                accountBrokerInput.value = parsed.broker;
                accountSuffixInput.value = parsed.suffix;
            }
        }
        if (incomingItems.length > 0) {
            refreshDiffPreview();
        }
    });
    accountSuffixInput.addEventListener('input', () => {
        if (incomingItems.length > 0) {
            refreshDiffPreview();
        }
    });
    removeMissingChk.addEventListener('change', () => {
        if (incomingItems.length > 0) {
            refreshDiffPreview();
        }
    });
    autoDetectChk?.addEventListener('change', () => {
        if (incomingItems.length > 0) {
            refreshDiffPreview();
        }
    });

    // 支持直接粘贴截图（Ctrl+V）
    overlay.addEventListener('paste', (e) => {
        if (activeTab !== 'image') return;
        const items = Array.from(e.clipboardData?.items || []);
        const imageFiles = items
            .filter(item => item.type.startsWith('image/'))
            .map(item => item.getAsFile())
            .filter(Boolean);

        if (imageFiles.length > 0) {
            e.preventDefault();
            selectedFiles = [...selectedFiles, ...imageFiles];
            renderImagePreviews();
            showFeedback(`已从剪贴板添加 ${imageFiles.length} 张截图`, 'primary');
        }
    });

    // 选择文件上传截图
    overlay.querySelector('#sync-image-input').addEventListener('change', (e) => {
        const files = Array.from(e.target.files || []);
        if (files.length > 0) {
            selectedFiles = [...selectedFiles, ...files];
            renderImagePreviews();
        }
        e.target.value = '';
    });

    previewStrip.addEventListener('click', (e) => {
        const rmBtn = e.target.closest('[data-remove-img]');
        if (!rmBtn) return;
        const idx = Number(rmBtn.dataset.removeImg);
        selectedFiles = selectedFiles.filter((_, i) => i !== idx);
        renderImagePreviews();
    });

    // 保存 API Key 到云端
    overlay.querySelector('#sync-save-key-btn')?.addEventListener('click', async () => {
        hideFeedback();
        const apiKey = geminiKeyInput.value.trim();
        const btn = overlay.querySelector('#sync-save-key-btn');
        btn.disabled = true;
        btn.textContent = '保存中...';
        try {
            await cloudSettingsService.setGeminiApiKey(apiKey);
            keyDirty = false;
            geminiStatusEl.textContent = apiKey ? '（云端已同步，电脑/手机通用）' : '（已清空）';
            showFeedback(apiKey ? 'API Key 已保存到云端 Firestore，手机端打开即可直接使用' : '已清空云端 API Key', 'success');
        } catch (err) {
            showFeedback(`保存云端 Key 失败: ${err.message}`, 'danger');
        } finally {
            btn.disabled = false;
            btn.textContent = '保存 Key 到云端';
        }
    });

    // AI 截图识别
    overlay.querySelector('#sync-run-ai-btn').addEventListener('click', async () => {
        hideFeedback();
        const apiKey = geminiKeyInput.value.trim();
        if (apiKey) {
            cloudSettingsService.setGeminiApiKey(apiKey)
                .then(() => {
                    if (overlay.isConnected) {
                        geminiStatusEl.textContent = '（云端已同步，电脑/手机通用）';
                    }
                })
                .catch(() => {});
        }

        const btn = overlay.querySelector('#sync-run-ai-btn');
        btn.disabled = true;
        btn.textContent = 'AI 识别与代码匹配中...';
        try {
            incomingItems = await parseHoldingsFromImages(selectedFiles, getSelectedTargetAccount(), apiKey, {
                autoDetectAccount: Boolean(autoDetectChk?.checked),
                enrichSymbols: true
            });
            await refreshDiffPreview(true);
            const resolvedAccounts = [...new Set(currentDiffs.map(d => d.account))];
            showFeedback(`AI 成功识别 ${incomingItems.length} 项记录（将同步到：${resolvedAccounts.join('、')}），请点击下方「确认同步」`, 'success');
            diffSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (err) {
            showFeedback(err.message, 'danger');
        } finally {
            btn.disabled = false;
            btn.textContent = '开始 AI 识别';
        }
    });

    // 文本快录解析
    overlay.querySelector('#sync-parse-text-btn').addEventListener('click', async () => {
        hideFeedback();
        const text = overlay.querySelector('#sync-text-input').value;
        incomingItems = parseQuickHoldingsText(text, getSelectedTargetAccount());
        if (incomingItems.length === 0) {
            showFeedback('未解析到有效持仓行，请参照示例格式输入', 'warning');
            return;
        }
        await refreshDiffPreview(true);
        showFeedback(`已解析 ${incomingItems.length} 项持仓，请点击下方「确认同步」`, 'success');
        diffSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    // IBKR Flex 拉取
    overlay.querySelector('#sync-run-ibkr-btn').addEventListener('click', async () => {
        hideFeedback();
        const token = overlay.querySelector('#sync-ibkr-token').value.trim();
        const queryId = overlay.querySelector('#sync-ibkr-query').value.trim();
        const remember = overlay.querySelector('#sync-ibkr-remember').checked;

        if (!token || !queryId) {
            showFeedback('请填写完整的 IBKR Flex Token 和 Query ID', 'warning');
            return;
        }

        try {
            if (remember) {
                localStorage.setItem(IBKR_STORAGE, JSON.stringify({ token, queryId }));
            } else {
                localStorage.removeItem(IBKR_STORAGE);
            }
        } catch (e) {
            // 忽略存储异常
        }

        const btn = overlay.querySelector('#sync-run-ibkr-btn');
        btn.disabled = true;
        btn.textContent = '正在拉取 IBKR 报表...';

        try {
            const resp = await fetch('/api/ibkr/flex', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token, queryId })
            });
            const data = await resp.json();
            if (!resp.ok) {
                throw new Error(data?.error || `IBKR 拉取失败 (${resp.status})`);
            }
            incomingItems = parseIbkrFlexXml(data.xml, getSelectedTargetAccount());
            if (incomingItems.length === 0) {
                const diag = diagnoseIbkrFlexXml(data.xml);
                showFeedback(diag.message, 'warning');
                return;
            }
            if (incomingItems[0]?.account) {
                setTargetAccountInputs(incomingItems[0].account);
            }
            await refreshDiffPreview(true);
            showFeedback(`已从 IBKR 拉取 ${incomingItems.length} 项持仓与现金余额`, 'success');
            diffSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (err) {
            showFeedback(err.message, 'danger');
        } finally {
            btn.disabled = false;
            btn.textContent = '拉取 IBKR 最新持仓';
        }
    });

    // 本地直接导入从 IBKR 下载的 XML 文件（兜底）
    overlay.querySelector('#sync-ibkr-xml-file')?.addEventListener('change', async (e) => {
        hideFeedback();
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const xml = await file.text();
            incomingItems = parseIbkrFlexXml(xml, getSelectedTargetAccount());
            if (incomingItems.length === 0) {
                const diag = diagnoseIbkrFlexXml(xml);
                showFeedback(diag.message, 'warning');
                return;
            }
            if (incomingItems[0]?.account) {
                setTargetAccountInputs(incomingItems[0].account);
            }
            await refreshDiffPreview(true);
            showFeedback(`已从 XML 文件解析 ${incomingItems.length} 项持仓与现金余额`, 'success');
            diffSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (err) {
            showFeedback(`读取 XML 失败: ${err.message}`, 'danger');
        } finally {
            e.target.value = '';
        }
    });

    // 上传 IBKR CSV 或东吴证券 XLSX 对账单（支持多文件、日期重叠自动去重与硬护栏校验）
    const ledgerPreviewEl = overlay.querySelector('#ibkr-ledger-preview');
    overlay.querySelector('#sync-ibkr-csv-files')?.addEventListener('change', async (e) => {
        hideFeedback();
        const files = Array.from(e.target.files || []);
        if (files.length === 0) return;

        try {
            const ibkrStatements = [];
            const dongwuStatements = [];
            const rawEntries = [];

            for (const file of files) {
                const lowerName = String(file.name || '').toLowerCase();
                if (lowerName.endsWith('.xlsx')) {
                    const buf = await file.arrayBuffer();
                    const parsed = await parseDongwuStatementXlsx(buf, { fileName: file.name });
                    dongwuStatements.push(parsed);
                    rawEntries.push(...parsed.entries);
                } else {
                    const text = await file.text();
                    const parsed = parseIbkrActivityCsv(text, { fileName: file.name });
                    ibkrStatements.push(parsed);
                    rawEntries.push(...parsed.entries);
                }
            }

            const statements = [...ibkrStatements, ...dongwuStatements];
            if (statements.length === 0) {
                showFeedback('未解析到有效券商对账单', 'warning');
                return;
            }

            const checks = [];
            const errors = [];
            const warnings = [];
            if (ibkrStatements.length > 0) {
                const vIbkr = validateIbkrStatements(ibkrStatements);
                checks.push(...vIbkr.checks);
                errors.push(...vIbkr.errors);
                warnings.push(...vIbkr.warnings);
            }
            if (dongwuStatements.length > 0) {
                const vDw = validateDongwuStatements(dongwuStatements);
                checks.push(...vDw.checks);
                errors.push(...vDw.errors);
                warnings.push(...vDw.warnings);
            }

            const { entries, duplicateCount, totalInput } = deduplicateLedgerEntries(rawEntries);

            if (errors.length > 0) {
                pendingLedgerPayload = null;
                ledgerPreviewEl.classList.add('hidden');
                showFeedback(`护栏校验未通过，已拦截入库：${errors.join('；')}`, 'danger');
                return;
            }

            pendingLedgerPayload = { statements, entries };
            const summaryLine = statements
                .map(st => {
                    const sym = st.baseCurrency === 'CNY' ? '¥' : '$';
                    const dep = Number(st.summary?.navChange?.depositsWithdrawals || 0).toFixed(2);
                    const nav = Number(st.summary?.endingNav || 0).toFixed(2);
                    return `${st.account} 净投入 ${sym}${dep} / 期末净值 ${sym}${nav}`;
                })
                .join(' ｜ ');

            ledgerPreviewEl.classList.remove('hidden');
            ledgerPreviewEl.innerHTML = `
              <div class="flex justify-between items-center gap-2" style="flex-wrap: wrap;">
                <div class="text-sm">
                  <span class="badge badge-success">✓ 通过 ${checks.length} 项护栏校验</span>
                  <span class="ml-2">已解析 <strong>${statements.length}</strong> 份报表，原始流水 ${totalInput} 条，自动去重 ${duplicateCount} 条，净流水 <strong>${entries.length}</strong> 条</span>
                </div>
                <button type="button" class="btn btn-primary btn-sm" id="sync-save-ibkr-ledger-btn">确认幂等写入云端账本</button>
              </div>
              <div class="text-xs text-secondary mt-2">
                ${summaryLine}${warnings.length > 0 ? ` · ${warnings.join('；')}` : ''}
              </div>
            `;

            ledgerPreviewEl.querySelector('#sync-save-ibkr-ledger-btn')?.addEventListener('click', async (btnEv) => {
                if (!pendingLedgerPayload) return;
                const saveBtn = btnEv.currentTarget;
                saveBtn.disabled = true;
                saveBtn.textContent = '写入云端中...';
                try {
                    const res = await ledgerService.saveStatementsAndLedger(
                        pendingLedgerPayload.statements,
                        pendingLedgerPayload.entries
                    );
                    showFeedback(`已幂等写入云端账本：${res.statementCount} 份区间报表，${res.ledgerCount} 条流水`, 'success');
                    ledgerPreviewEl.classList.add('hidden');
                    pendingLedgerPayload = null;
                    if (onSynced) await onSynced(res);
                } catch (err) {
                    showFeedback(`写入云端账本失败: ${err.message}`, 'danger');
                    saveBtn.disabled = false;
                    saveBtn.textContent = '确认幂等写入云端账本';
                }
            });
        } catch (err) {
            showFeedback(`解析券商对账单失败: ${err.message}`, 'danger');
        } finally {
            e.target.value = '';
        }
    });

    // Diff 表格内微调数量或单价
    diffBody.addEventListener('input', (e) => {
        const input = e.target.closest('.diff-inline-input');
        if (!input || currentDiffs.length === 0) return;
        const { diffIdx, editField, editKind, editIdx } = input.dataset;
        const val = parseFloat(input.value);
        if (!Number.isFinite(val)) return;

        const targetDiff = currentDiffs[Number(diffIdx)];
        if (!targetDiff) return;
        const targetObj = editKind === 'added'
            ? targetDiff.added[Number(editIdx)]
            : targetDiff.updated[Number(editIdx)]?.incoming;
        if (targetObj) {
            targetObj[editField] = val;
        }
    });

    // 应用 Diff 到云端 Firestore
    applyBtn.addEventListener('click', async () => {
        if (currentDiffs.length === 0) return;
        applyBtn.disabled = true;
        applyBtn.textContent = '同步中...';
        try {
            const totalStats = { addedCount: 0, updatedCount: 0, removedCount: 0 };
            for (const diff of currentDiffs) {
                const stats = await applyAccountDiff(diff, {
                    removeMissing: removeMissingChk.checked,
                    assetService
                });
                totalStats.addedCount += stats.addedCount;
                totalStats.updatedCount += stats.updatedCount;
                totalStats.removedCount += stats.removedCount;
            }
            closeModal();
            if (onSynced) {
                await onSynced(totalStats);
            }
        } catch (err) {
            showFeedback(`同步写入失败: ${err.message}`, 'danger');
            applyBtn.disabled = false;
            const accNames = currentDiffs.map(d => d.account);
            applyBtn.textContent = accNames.length > 1
                ? `确认同步 ${accNames.length} 个账户（${accNames.join(' / ')}）`
                : `确认同步到「${accNames[0] || DEFAULT_ACCOUNT}」`;
        }
    });
}
