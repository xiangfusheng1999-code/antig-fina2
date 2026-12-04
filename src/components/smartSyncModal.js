/**
 * @file smartSyncModal.js
 * @brief 智能持仓同步弹窗组件
 * @details 支持三种极简同步方式（截图 AI 识别、文本快录、IBKR Flex 一键拉取）及按所属账户 Diff 局部覆盖
 */
import { assetService } from '../db/database.js';
import { formatCurrency } from '../services/exchangeRate.js';
import { icons } from './navbar.js';
import {
    PRESET_ACCOUNTS,
    DEFAULT_ACCOUNT,
    normalizeAccountName,
    parseQuickHoldingsText,
    parseIbkrFlexXml,
    diagnoseIbkrFlexXml,
    parseHoldingsFromImages,
    computeAccountDiff,
    applyAccountDiff
} from '../services/accountSyncService.js';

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
 */
export function showSmartSyncModal(onSynced = null) {
    const existing = document.querySelector('#smart-sync-modal');
    if (existing) existing.remove();

    const savedKey = loadSavedGeminiKey();
    const savedIbkr = loadSavedIbkrCreds();

    let activeTab = 'image';
    let selectedFiles = [];
    let incomingItems = [];
    let currentDiff = null;
    let cachedExistingAssets = null;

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
            <div class="form-group">
              <label class="form-label" for="sync-account-input">目标所属账户（仅更新该账户，绝不动其他平台）</label>
              <input type="text" class="form-input" id="sync-account-input" list="sync-account-presets" value="${DEFAULT_ACCOUNT}" placeholder="选择或输入账户名，如 IBKR / 富途 / 招行">
              <datalist id="sync-account-presets">
                ${PRESET_ACCOUNTS.map(acc => `<option value="${acc}"></option>`).join('')}
              </datalist>
            </div>
            <div class="form-group">
              <label class="form-label">数据来源</label>
              <div class="segmented-control" style="width: 100%; justify-content: space-between;">
                <button type="button" class="segmented-btn active flex-1" data-sync-tab="image">截图 AI 识别</button>
                <button type="button" class="segmented-btn flex-1" data-sync-tab="text">文本快录</button>
                <button type="button" class="segmented-btn flex-1" data-sync-tab="ibkr">IBKR Flex</button>
              </div>
            </div>
          </div>

          <!-- Tab 1: 截图 AI 识别 -->
          <div id="sync-panel-image" class="flex flex-col gap-3">
            <div class="paste-dropzone" id="sync-paste-zone" tabindex="0">
              <div class="font-medium text-sm">按 Ctrl+V 直接粘贴截图，或点击选择图片（支持多张）</div>
              <div class="text-xs text-secondary mt-1">支持雪球、富途、长桥、东方财富、支付宝、银行 App 持仓截图</div>
              <label class="btn btn-secondary btn-sm btn-file-label mt-3">
                ${icons.upload}
                <span>选择截图文件</span>
                <input type="file" id="sync-image-input" accept="image/*" multiple>
              </label>
            </div>
            <div id="sync-image-previews" class="image-preview-strip hidden"></div>
            <div class="form-row" style="align-items: end;">
              <div class="form-group">
                <label class="form-label" for="sync-gemini-key">Gemini API Key（仅存本地浏览器）</label>
                <input type="password" class="form-input" id="sync-gemini-key" value="${savedKey}" placeholder="粘贴 AIza... 开头 Key（免费额度即可）">
              </div>
              <div class="flex justify-end">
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
                <button type="button" class="btn btn-primary" id="sync-run-ibkr-btn">拉取 IBKR 最新持仓</button>
              </div>
            </div>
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
    const accountInput = overlay.querySelector('#sync-account-input');
    const diffSection = overlay.querySelector('#sync-diff-section');
    const diffBadges = overlay.querySelector('#sync-diff-badges');
    const diffBody = overlay.querySelector('#sync-diff-body');
    const removeMissingChk = overlay.querySelector('#sync-remove-missing');
    const applyBtn = overlay.querySelector('#sync-apply-btn');
    const previewStrip = overlay.querySelector('#sync-image-previews');

    const closeModal = () => {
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
        if (selectedFiles.length === 0) {
            previewStrip.classList.add('hidden');
            previewStrip.innerHTML = '';
            return;
        }
        previewStrip.classList.remove('hidden');
        previewStrip.innerHTML = selectedFiles.map((file, idx) => {
            const url = URL.createObjectURL(file);
            return `
              <div class="image-thumb-item">
                <img src="${url}" alt="持仓截图 ${idx + 1}">
                <button type="button" class="image-thumb-remove" data-remove-img="${idx}" title="移除">×</button>
              </div>
            `;
        }).join('');
    };

    /**
     * @brief 刷新 Diff 预览表格
     */
    const refreshDiffPreview = async () => {
        if (!cachedExistingAssets) {
            cachedExistingAssets = await assetService.getAll();
        }
        const targetAccount = normalizeAccountName(accountInput.value);
        currentDiff = computeAccountDiff(cachedExistingAssets, incomingItems, targetAccount);

        diffSection.classList.remove('hidden');
        applyBtn.classList.remove('hidden');
        applyBtn.textContent = `确认同步到「${targetAccount}」`;

        diffBadges.innerHTML = `
          <span class="badge badge-danger">新增 ${currentDiff.added.length}</span>
          <span class="badge badge-warning">更新 ${currentDiff.updated.length}</span>
          <span class="badge badge-success">未变 ${currentDiff.unchanged.length}</span>
          <span class="badge badge-primary">待清仓 ${currentDiff.removed.length}</span>
        `;

        const rowsHtml = [
            ...currentDiff.added.map((item, idx) => ({ status: '新增', badge: 'badge-danger', item, kind: 'added', idx, oldQty: null })),
            ...currentDiff.updated.map(({ existing, incoming }, idx) => ({ status: '更新', badge: 'badge-warning', item: incoming, kind: 'updated', idx, oldQty: existing.quantity })),
            ...currentDiff.unchanged.map(({ incoming }, idx) => ({ status: '未变', badge: 'badge-success', item: incoming, kind: 'unchanged', idx, oldQty: incoming.quantity })),
            ...(removeMissingChk.checked
                ? currentDiff.removed.map((item, idx) => ({ status: '清仓移除', badge: 'badge-primary', item, kind: 'removed', idx, oldQty: item.quantity }))
                : [])
        ];

        if (rowsHtml.length === 0) {
            diffBody.innerHTML = '<tr><td colspan="5" class="text-center text-secondary">未解析到有效持仓记录</td></tr>';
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
                <td>
                  <div class="font-medium">${row.item.name}</div>
                  ${subCode}
                </td>
                <td><span class="text-xs">${row.item.market} (${row.item.currency})</span></td>
                <td class="text-right">
                  ${isEditable
                    ? `<input type="number" step="any" class="form-input diff-inline-input" data-edit-field="quantity" data-edit-kind="${row.kind}" data-edit-idx="${row.idx}" value="${row.item.quantity}">`
                    : `<span class="font-mono">${row.item.quantity}</span>`}
                  ${qtyHint}
                </td>
                <td class="text-right">
                  ${isEditable
                    ? `<input type="number" step="any" class="form-input diff-inline-input" data-edit-field="price" data-edit-kind="${row.kind}" data-edit-idx="${row.idx}" value="${row.item.price}">`
                    : `<span class="font-mono">${formatCurrency(row.item.price, row.item.currency)}</span>`}
                </td>
              </tr>
            `;
        }).join('');
    };

    // Tab 切换
    overlay.querySelectorAll('[data-sync-tab]').forEach(btn => {
        btn.addEventListener('click', () => {
            activeTab = btn.dataset.syncTab;
            overlay.querySelectorAll('[data-sync-tab]').forEach(b => b.classList.toggle('active', b === btn));
            overlay.querySelector('#sync-panel-image').classList.toggle('hidden', activeTab !== 'image');
            overlay.querySelector('#sync-panel-text').classList.toggle('hidden', activeTab !== 'text');
            overlay.querySelector('#sync-panel-ibkr').classList.toggle('hidden', activeTab !== 'ibkr');

            if (activeTab === 'ibkr') {
                if (!accountInput.value.trim() || accountInput.value.trim() === DEFAULT_ACCOUNT) {
                    accountInput.value = 'IBKR';
                }
                removeMissingChk.checked = true;
            } else {
                removeMissingChk.checked = false;
            }

            if (incomingItems.length > 0) {
                refreshDiffPreview();
            }
        });
    });

    // 关闭弹窗
    overlay.querySelector('#sync-modal-close')?.addEventListener('click', closeModal);
    overlay.querySelector('#sync-cancel-btn')?.addEventListener('click', closeModal);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeModal();
    });

    // 账户名称变更时即时重算 Diff
    accountInput.addEventListener('input', () => {
        if (incomingItems.length > 0) {
            refreshDiffPreview();
        }
    });
    removeMissingChk.addEventListener('change', () => {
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

    // AI 截图识别
    overlay.querySelector('#sync-run-ai-btn').addEventListener('click', async () => {
        hideFeedback();
        const apiKey = overlay.querySelector('#sync-gemini-key').value.trim();
        try {
            localStorage.setItem(GEMINI_KEY_STORAGE, apiKey);
        } catch (e) {
            // 忽略存储异常
        }

        const btn = overlay.querySelector('#sync-run-ai-btn');
        btn.disabled = true;
        btn.textContent = 'AI 识别中...';
        try {
            incomingItems = await parseHoldingsFromImages(selectedFiles, accountInput.value, apiKey);
            await refreshDiffPreview();
            showFeedback(`AI 成功识别 ${incomingItems.length} 项持仓，请确认下方 Diff 后同步`, 'success');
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
        incomingItems = parseQuickHoldingsText(text, accountInput.value);
        if (incomingItems.length === 0) {
            showFeedback('未解析到有效持仓行，请参照示例格式输入', 'warning');
            return;
        }
        await refreshDiffPreview();
        showFeedback(`已解析 ${incomingItems.length} 项持仓，请确认下方 Diff`, 'success');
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
            incomingItems = parseIbkrFlexXml(data.xml, accountInput.value);
            if (incomingItems.length === 0) {
                const diag = diagnoseIbkrFlexXml(data.xml);
                showFeedback(diag.message, 'warning');
                return;
            }
            await refreshDiffPreview();
            showFeedback(`已从 IBKR 拉取 ${incomingItems.length} 项持仓与现金余额`, 'success');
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
            incomingItems = parseIbkrFlexXml(xml, accountInput.value);
            if (incomingItems.length === 0) {
                const diag = diagnoseIbkrFlexXml(xml);
                showFeedback(diag.message, 'warning');
                return;
            }
            await refreshDiffPreview();
            showFeedback(`已从 XML 文件解析 ${incomingItems.length} 项持仓与现金余额`, 'success');
        } catch (err) {
            showFeedback(`读取 XML 失败: ${err.message}`, 'danger');
        } finally {
            e.target.value = '';
        }
    });

    // Diff 表格内微调数量或单价
    diffBody.addEventListener('input', (e) => {
        const input = e.target.closest('.diff-inline-input');
        if (!input || !currentDiff) return;
        const { editField, editKind, editIdx } = input.dataset;
        const val = parseFloat(input.value);
        if (!Number.isFinite(val)) return;

        const targetObj = editKind === 'added'
            ? currentDiff.added[Number(editIdx)]
            : currentDiff.updated[Number(editIdx)]?.incoming;
        if (targetObj) {
            targetObj[editField] = val;
        }
    });

    // 应用 Diff 到云端 Firestore
    applyBtn.addEventListener('click', async () => {
        if (!currentDiff) return;
        applyBtn.disabled = true;
        applyBtn.textContent = '同步中...';
        try {
            const stats = await applyAccountDiff(currentDiff, {
                removeMissing: removeMissingChk.checked,
                assetService
            });
            closeModal();
            if (onSynced) {
                await onSynced(stats);
            }
        } catch (err) {
            showFeedback(`同步写入失败: ${err.message}`, 'danger');
            applyBtn.disabled = false;
            applyBtn.textContent = `确认同步到「${currentDiff.account}」`;
        }
    });
}
