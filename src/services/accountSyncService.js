/**
 * @file accountSyncService.js
 * @brief 按账户局部覆盖同步、AI 截图识别、文本快录及 IBKR Flex XML 解析服务
 * @details 支持将多平台持仓按所属账户（account）进行 Diff 对比与增量同步，避免跨账户误覆盖
 */

/** @brief 默认账户名称 */
export const DEFAULT_ACCOUNT = '默认账户';

/** @brief 常用券商与理财平台预设列表 */
export const PRESET_ACCOUNTS = [
    'IBKR',
    '东吴证券',
    '平安证券',
    '同花顺',
    '富途',
    '长桥',
    '东方财富',
    '支付宝',
    '招商银行',
    '微信理财通',
    '默认账户'
];

/**
 * @brief 规范化所属账户名称
 * @param {string} account 原始账户名称
 * @return {string} 去除首尾空白后的账户名，空值回退为“默认账户”
 */
export function normalizeAccountName(account) {
    const trimmed = String(account || '').trim();
    return trimmed || DEFAULT_ACCOUNT;
}

/**
 * @brief 规范化用于匹配 Diff 的证券代码
 * @param {string|null} symbol 原始股票代码
 * @param {string} market 所属市场
 * @return {string|null} 统一格式的匹配代码
 */
export function normalizeSymbolKey(symbol, market = '') {
    if (!symbol) return null;
    const raw = String(symbol).trim().toUpperCase();
    if (!raw) return null;

    if (market === '港股' || /^\d{1,5}\.HK$/.test(raw)) {
        const digits = raw.replace(/\.HK$/i, '').replace(/\D/g, '');
        return digits ? `${digits.padStart(5, '0')}.HK` : raw;
    }

    if (market === 'A股' || /^\d{6}(\.(SS|SZ|SH|SHH|SHZ))?$/.test(raw)) {
        const digits = raw.slice(0, 6);
        if (/^\d{6}$/.test(digits)) {
            if (raw.endsWith('.SZ') || raw.endsWith('.SHZ')) return `${digits}.SZ`;
            if (raw.endsWith('.SS') || raw.endsWith('.SH') || raw.endsWith('.SHH')) return `${digits}.SS`;
            return digits.startsWith('6') ? `${digits}.SS` : `${digits}.SZ`;
        }
    }

    return raw.replace(/\.(US|OQ|N)$/i, '');
}

/**
 * @brief 生成同一账户内资产的唯一匹配键
 * @param {Object} item 资产对象
 * @return {string} 唯一匹配键
 */
export function buildAssetMatchKey(item) {
    const market = item.market || '美股';
    const symKey = normalizeSymbolKey(item.symbol, market);
    if (symKey) {
        return `SYM:${symKey}`;
    }
    const nameKey = String(item.name || '').trim().toLowerCase();
    return `NAME:${market}::${nameKey}`;
}

/**
 * @brief 解码常见 XML 实体字符
 * @param {string} text XML 文本
 * @return {string} 解码后的文本
 */
function decodeXmlEntities(text) {
    return String(text || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
}

/**
 * @brief 解析 XML 标签属性字典
 * @param {string} attrString 标签属性片段
 * @return {Object<string, string>} 属性键值对象
 */
function parseXmlAttributes(attrString) {
    const attrs = {};
    const regex = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
    let match;
    while ((match = regex.exec(attrString)) !== null) {
        attrs[match[1]] = decodeXmlEntities(match[2]);
    }
    return attrs;
}

/**
 * @brief 解析 IBKR Flex Query 返回的 XML 报表为标准资产列表
 * @details 自动提取 OpenPosition（合并同代码多笔 Lot）与 CashReportCurrency 多币种现金余额
 * @param {string} xmlText IBKR Flex XML 原文
 * @param {string} [account='IBKR'] 目标所属账户
 * @return {Array<Object>} 标准化待同步资产列表
 */
export function parseIbkrFlexXml(xmlText, account = 'IBKR') {
    const targetAccount = normalizeAccountName(account);
    const items = [];
    const text = String(xmlText || '');

    // 1. 解析持仓明细 <OpenPosition ... />
    const posRegex = /<OpenPosition\b([^>]*?)\/?>/gi;
    let posMatch;
    while ((posMatch = posRegex.exec(text)) !== null) {
        const attrs = parseXmlAttributes(posMatch[1]);
        const quantity = parseFloat(attrs.position);
        if (!Number.isFinite(quantity) || Math.abs(quantity) < 1e-8) {
            continue;
        }

        const assetCategory = (attrs.assetCategory || '').toUpperCase();
        if (assetCategory === 'CASH') {
            continue;
        }

        const rawCurrency = (attrs.currency || 'USD').toUpperCase();
        const exchange = (attrs.listingExchange || '').toUpperCase();
        const rawSymbol = String(attrs.symbol || '').trim();
        const description = String(attrs.description || rawSymbol).trim();
        const markPrice = parseFloat(attrs.markPrice) || parseFloat(attrs.closePrice) || 0;

        let market = '美股';
        let currency = 'USD';
        let symbol = rawSymbol.replace(/\s+/g, '.').toUpperCase();

        if (rawCurrency === 'HKD' || exchange === 'SEHK') {
            market = '港股';
            currency = 'HKD';
            const digits = rawSymbol.replace(/\.HK$/i, '').replace(/\D/g, '');
            symbol = digits ? `${digits.padStart(5, '0')}.HK` : symbol;
        } else if (rawCurrency === 'CNH' || rawCurrency === 'CNY' || exchange === 'SEHKNTL' || exchange === 'SEHKSZSE') {
            market = 'A股';
            currency = 'CNY';
            const digits = rawSymbol.replace(/\D/g, '');
            if (digits.length === 6) {
                symbol = digits.startsWith('6') ? `${digits}.SS` : `${digits}.SZ`;
            }
        } else {
            market = '美股';
            currency = rawCurrency === 'HKD' || rawCurrency === 'CNY' ? rawCurrency : 'USD';
            symbol = symbol.replace(/\.US$/i, '');
        }

        let type = '股票';
        if (assetCategory === 'OPT') type = '期权';
        else if (assetCategory === 'FUND' || assetCategory === 'ETF') type = '基金';
        else if (assetCategory === 'BOND') {
            market = '国债';
            type = '债券';
        }

        const rawCostPrice = parseFloat(attrs.costBasisPrice);
        const rawUnrealizedPnl = parseFloat(attrs.fifoPnlUnrealized);

        items.push({
            name: symbol && description !== symbol ? `${symbol} - ${description}` : (description || symbol),
            symbol: symbol || null,
            market,
            currency,
            quantity: Math.round(quantity * 10000) / 10000,
            price: Math.round(markPrice * 10000) / 10000,
            type,
            account: targetAccount,
            source: 'ibkr',
            ...(Number.isFinite(rawCostPrice) && rawCostPrice > 0
                ? { costPrice: Math.round(rawCostPrice * 10000) / 10000 }
                : {}),
            ...(Number.isFinite(rawUnrealizedPnl)
                ? { unrealizedPnl: Math.round(rawUnrealizedPnl * 100) / 100 }
                : {})
        });
    }

    // 2. 解析多币种现金余额 <CashReportCurrency ... />
    const cashRegex = /<CashReportCurrency\b([^>]*?)\/?>/gi;
    let cashMatch;
    while ((cashMatch = cashRegex.exec(text)) !== null) {
        const attrs = parseXmlAttributes(cashMatch[1]);
        const rawCurr = (attrs.currency || '').toUpperCase();
        if (!rawCurr || rawCurr === 'BASE_SUMMARY') {
            continue;
        }

        const endingCash = parseFloat(attrs.endingCash ?? attrs.endingSettledCash);
        if (!Number.isFinite(endingCash) || Math.abs(endingCash) <= 0.01) {
            continue;
        }

        const currency = rawCurr === 'CNH' ? 'CNY' : (['USD', 'HKD', 'CNY'].includes(rawCurr) ? rawCurr : 'USD');
        items.push({
            name: `${targetAccount} ${rawCurr}现金`,
            symbol: null,
            market: '现金',
            currency,
            quantity: Math.round(endingCash * 100) / 100,
            price: 1,
            type: '现金',
            account: targetAccount,
            source: 'ibkr'
        });
    }

    return mergeIncomingItems(items, targetAccount);
}

/**
 * @brief 诊断 IBKR Flex XML 是否缺少必要区段或字段，并返回具体中文修复建议
 * @param {string} xmlText IBKR Flex XML 原文
 * @return {{ openPositionCount: number, cashReportCount: number, missingPositionField: boolean, missingMarkPriceField: boolean, message: string }} 诊断报告
 */
export function diagnoseIbkrFlexXml(xmlText) {
    const text = String(xmlText || '');
    const posMatches = [...text.matchAll(/<OpenPosition\b([^>]*?)\/?>/gi)];
    const cashMatches = [...text.matchAll(/<CashReportCurrency\b([^>]*?)\/?>/gi)];

    let missingPositionField = false;
    let missingMarkPriceField = false;

    if (posMatches.length > 0) {
        const firstAttrs = parseXmlAttributes(posMatches[0][1]);
        missingPositionField = firstAttrs.position === undefined;
        missingMarkPriceField = firstAttrs.markPrice === undefined && firstAttrs.closePrice === undefined;
    }

    const tips = [];
    if (posMatches.length === 0) {
        tips.push('未包含「未平仓仓位 (Open Positions)」区段');
    } else {
        if (missingPositionField) tips.push('「未平仓仓位」缺少数量字段（Position / Quantity）');
        if (missingMarkPriceField) tips.push('「未平仓仓位」缺少盯市价格字段（Mark Price）');
    }
    if (cashMatches.length === 0) {
        tips.push('未包含「现金报告 (Cash Report)」区段');
    }

    const message = posMatches.length > 0
        ? `已拉取 IBKR 报表（识别到 ${posMatches.length} 条持仓标签），但因字段缺失无法导入：${tips.join('；')}。请在 IBKR 查询编辑中补勾对应字段后保存重试。`
        : `已拉取 IBKR 报表，但未检测到持仓或现金数据：${tips.join('；')}。`;

    return {
        openPositionCount: posMatches.length,
        cashReportCount: cashMatches.length,
        missingPositionField,
        missingMarkPriceField,
        message
    };
}

/**
 * @brief 零 Key 快速文本/表格持仓解析器
 * @details 支持逗号、制表符或空格分隔的多行持仓（如“AAPL 100 225.5”、“00700.HK 腾讯控股 500 400”、“招行现金 50000”）
 * @param {string} text 多行持仓文本
 * @param {string} [account='默认账户'] 目标所属账户
 * @return {Array<Object>} 解析后的标准化资产列表
 */
export function parseQuickHoldingsText(text, account = DEFAULT_ACCOUNT) {
    const targetAccount = normalizeAccountName(account);
    const lines = String(text || '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    const items = [];

    for (const line of lines) {
        if (/^(代码|名称|股票|资产|symbol|name|ticker)/i.test(line)) {
            continue;
        }

        const tokens = /[,\t]/.test(line)
            ? line.split(/[,\t]+/).map(t => t.trim()).filter(Boolean)
            : line.split(/\s+/).filter(Boolean);

        if (tokens.length < 2) continue;

        let symbol = null;
        let market = null;
        let currency = null;
        const nameTokens = [];
        const numericTokens = [];

        for (const token of tokens) {
            if (/%$/.test(token)) continue;
            const cleanedNum = token.replace(/,/g, '');
            if (/^-?\d+(\.\d+)?$/.test(cleanedNum) && !/^\d{6}$/.test(cleanedNum) && !/^\d{5}$/.test(cleanedNum)) {
                numericTokens.push(parseFloat(cleanedNum));
                continue;
            }

            if (!symbol && /^\d{6}(\.(SS|SZ|SH|SHH|SHZ))?$/i.test(token)) {
                const digits = token.slice(0, 6);
                market = 'A股';
                currency = 'CNY';
                symbol = normalizeSymbolKey(token, 'A股');
                if (digits !== token) nameTokens.push(digits);
                continue;
            }

            if (!symbol && /^\d{4,5}\.HK$/i.test(token)) {
                market = '港股';
                currency = 'HKD';
                symbol = normalizeSymbolKey(token, '港股');
                continue;
            }

            if (!symbol && /^[A-Za-z][A-Za-z0-9.\-]{0,6}$/.test(token) && !/^(CNY|USD|HKD|RMB)$/i.test(token)) {
                market = '美股';
                currency = 'USD';
                symbol = normalizeSymbolKey(token, '美股');
                continue;
            }

            if (/^(CNY|RMB|人民币)$/i.test(token)) {
                currency = 'CNY';
                continue;
            }
            if (/^(USD|美元)$/i.test(token)) {
                currency = 'USD';
                continue;
            }
            if (/^(HKD|港币)$/i.test(token)) {
                currency = 'HKD';
                continue;
            }

            // 如果是形如 600519 或 00700 但后面已经有数量，可能是数字型股票代码，否则当作数量
            if (/^\d{5,6}$/.test(cleanedNum) && !symbol && tokens.length >= 3) {
                if (cleanedNum.length === 6) {
                    market = 'A股';
                    currency = 'CNY';
                    symbol = normalizeSymbolKey(cleanedNum, 'A股');
                } else {
                    market = '港股';
                    currency = 'HKD';
                    symbol = `${cleanedNum}.HK`;
                }
                continue;
            }

            if (/^-?\d+(\.\d+)?$/.test(cleanedNum)) {
                numericTokens.push(parseFloat(cleanedNum));
            } else {
                nameTokens.push(token);
            }
        }

        if (numericTokens.length === 0) continue;

        const quantity = numericTokens[0];
        if (!Number.isFinite(quantity) || quantity <= 0) continue;

        const rawName = nameTokens.join(' ').trim();
        const isCash = !symbol && (/现金|活期|余额|存款|cash/i.test(rawName) || numericTokens.length === 1);
        const isBond = !symbol && /国债|债|bond/i.test(rawName);

        if (isBond) {
            market = '国债';
            currency = currency || 'CNY';
        } else if (isCash) {
            market = '现金';
            currency = currency || 'CNY';
        } else {
            market = market || '美股';
            currency = currency || (market === 'A股' ? 'CNY' : (market === '港股' ? 'HKD' : 'USD'));
        }

        const price = numericTokens.length >= 2
            ? numericTokens[1]
            : (market === '现金' || market === '国债' ? 1 : 0);

        const displayName = rawName
            ? (symbol && !rawName.toUpperCase().includes(symbol) ? `${symbol} - ${rawName}` : rawName)
            : (symbol || `${targetAccount} 资产`);

        items.push({
            name: displayName,
            symbol,
            market,
            currency,
            quantity,
            price: Number.isFinite(price) ? price : 0,
            type: market === '现金' ? '现金' : (market === '国债' ? '债券' : '股票'),
            account: targetAccount
        });
    }

    return mergeIncomingItems(items, targetAccount);
}

/**
 * @brief 合并同一批待导入列表中相同标的的持仓数量
 * @param {Array<Object>} items 原始待导入条目
 * @param {string} targetAccount 目标所属账户
 * @return {Array<Object>} 合并去重后的标准化条目
 */
export function mergeIncomingItems(items = [], targetAccount = DEFAULT_ACCOUNT) {
    const account = normalizeAccountName(targetAccount);
    const mergedMap = new Map();

    for (const raw of items) {
        if (!raw) continue;
        const market = raw.market || '美股';
        const currency = raw.currency || (market === 'A股' ? 'CNY' : (market === '港股' ? 'HKD' : 'USD'));
        const symbol = normalizeSymbolKey(raw.symbol, market);
        const quantity = Number(raw.quantity) || 0;
        const price = Number(raw.price) || 0;
        if (quantity <= 0) continue;

        const rawCostPrice = Number(raw.costPrice);
        const rawUnrealizedPnl = Number(raw.unrealizedPnl);

        const normalized = {
            name: String(raw.name || symbol || '未命名资产').trim(),
            symbol,
            market,
            currency,
            quantity: Math.round(quantity * 10000) / 10000,
            price: Math.round(price * 10000) / 10000,
            type: raw.type || (market === '现金' ? '现金' : (market === '国债' ? '债券' : '股票')),
            account,
            ...(raw.source ? { source: raw.source } : {}),
            ...(Number.isFinite(rawCostPrice) && rawCostPrice > 0
                ? { costPrice: Math.round(rawCostPrice * 10000) / 10000 }
                : {}),
            ...(Number.isFinite(rawUnrealizedPnl)
                ? { unrealizedPnl: Math.round(rawUnrealizedPnl * 100) / 100 }
                : {})
        };

        const key = buildAssetMatchKey(normalized);
        if (!mergedMap.has(key)) {
            mergedMap.set(key, normalized);
        } else {
            const existing = mergedMap.get(key);
            existing.quantity = Math.round((existing.quantity + normalized.quantity) * 10000) / 10000;
            if (normalized.price > 0) existing.price = normalized.price;
            if (normalized.name.length > existing.name.length) existing.name = normalized.name;
        }
    }

    return Array.from(mergedMap.values());
}

/**
 * @brief 按指定所属账户计算新旧持仓 Diff（严格隔离其余账户）
 * @param {Array<Object>} existingAssets 当前云端全部持仓
 * @param {Array<Object>} incomingItems 新解析出的目标账户持仓
 * @param {string} account 目标所属账户名称
 * @return {{ account: string, added: Array, updated: Array, unchanged: Array, removed: Array }} Diff 对比结果
 */
export function computeAccountDiff(existingAssets = [], incomingItems = [], account = DEFAULT_ACCOUNT) {
    const targetAccount = normalizeAccountName(account);
    const scopedExisting = existingAssets.filter(
        asset => normalizeAccountName(asset.account) === targetAccount
    );
    const mergedIncoming = mergeIncomingItems(incomingItems, targetAccount);

    const existingMap = new Map();
    for (const asset of scopedExisting) {
        const key = buildAssetMatchKey(asset);
        existingMap.set(key, asset);
    }

    // 当同步 IBKR 时，支持平滑接管此前录入在“默认账户”中的同代码历史持仓，避免重复
    const defaultAccountBySymMap = new Map();
    if (targetAccount === 'IBKR') {
        for (const asset of existingAssets) {
            if (normalizeAccountName(asset.account) === DEFAULT_ACCOUNT && asset.symbol) {
                const symKey = buildAssetMatchKey(asset);
                if (!defaultAccountBySymMap.has(symKey)) {
                    defaultAccountBySymMap.set(symKey, asset);
                }
            }
        }
    }

    const added = [];
    const updated = [];
    const unchanged = [];
    const matchedKeys = new Set();
    const migratedIds = new Set();
    const incomingKeys = new Set(mergedIncoming.map(buildAssetMatchKey));

    for (const incoming of mergedIncoming) {
        const key = buildAssetMatchKey(incoming);
        let oldAsset = existingMap.get(key);
        let migratedFromDefault = false;

        if (!oldAsset && targetAccount === 'IBKR' && incoming.symbol) {
            const defaultCandidate = defaultAccountBySymMap.get(key);
            if (defaultCandidate) {
                oldAsset = defaultCandidate;
                migratedFromDefault = true;
            }
        }

        if (!oldAsset) {
            added.push(incoming);
            continue;
        }

        if (migratedFromDefault) {
            migratedIds.add(oldAsset.id);
        } else {
            matchedKeys.add(key);
        }
        const qtyChanged = Math.abs((Number(oldAsset.quantity) || 0) - incoming.quantity) > 0.0001;
        const priceChanged = incoming.price > 0 && Math.abs((Number(oldAsset.price) || 0) - incoming.price) > 0.001;
        const nameChanged = String(oldAsset.name || '').trim() !== incoming.name;

        const nextPayload = {
            ...incoming,
            price: incoming.price > 0 ? incoming.price : (Number(oldAsset.price) || 0)
        };

        if (migratedFromDefault || qtyChanged || priceChanged || nameChanged) {
            updated.push({ existing: oldAsset, incoming: nextPayload });
        } else {
            unchanged.push({ existing: oldAsset, incoming: nextPayload });
        }
    }

    const removed = scopedExisting.filter(asset => !matchedKeys.has(buildAssetMatchKey(asset)));

    // 美股持仓全部以 IBKR 为准：同步 IBKR 时一并清理“默认账户”中已清仓的旧美股记录
    if (targetAccount === 'IBKR') {
        for (const asset of existingAssets) {
            if (
                normalizeAccountName(asset.account) === DEFAULT_ACCOUNT
                && asset.market === '美股'
                && !migratedIds.has(asset.id)
                && !incomingKeys.has(buildAssetMatchKey(asset))
            ) {
                removed.push(asset);
            }
        }
    }

    return {
        account: targetAccount,
        added,
        updated,
        unchanged,
        removed
    };
}

/**
 * @brief 将上传或粘贴的图片文件压缩为 Base64 JPEG
 * @param {File|Blob} file 图片文件对象
 * @return {Promise<{ mimeType: string, data: string }>} Base64 图像载荷
 */
function compressImageToBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error('无法解析图片格式'));
            img.onload = () => {
                const maxSide = 1600;
                let { width, height } = img;
                if (width > maxSide || height > maxSide) {
                    const ratio = Math.min(maxSide / width, maxSide / height);
                    width = Math.round(width * ratio);
                    height = Math.round(height * ratio);
                }

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);

                const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
                const base64 = dataUrl.split(',')[1];
                resolve({ mimeType: 'image/jpeg', data: base64 });
            };
            img.src = reader.result;
        };
        reader.readAsDataURL(file);
    });
}

/**
 * @brief 调用 Gemini Vision API 从多张持仓截图中智能提取持仓列表
 * @param {Array<File|Blob>} files 截图文件数组
 * @param {string} account 目标所属账户
 * @param {string} geminiApiKey 用户的 Gemini API Key
 * @return {Promise<Array<Object>>} 识别并标准化后的持仓列表
 */
export async function parseHoldingsFromImages(files = [], account = DEFAULT_ACCOUNT, geminiApiKey = '') {
    if (!files || files.length === 0) {
        throw new Error('请先粘贴或选择至少一张持仓截图');
    }
    const apiKey = String(geminiApiKey || '').trim();
    if (!apiKey) {
        throw new Error('请先填写 Gemini API Key（可在 Google AI Studio 免费申请）');
    }

    const encodedImages = await Promise.all(Array.from(files).map(compressImageToBase64));

    const prompt = [
        '请识别以下券商或理财软件持仓截图中的所有资产记录（包括股票、ETF/基金、期权、现金余额、国债），仅返回一个合法 JSON 数组，不要包含任何解释性文字。',
        '每个元素必须包含以下字段：',
        '- name: 资产名称（如“贵州茅台”、“腾讯控股”、“AAPL - Apple”）',
        '- symbol: 标准证券代码（A股6位如 600519.SS 或 000001.SZ；港股5位如 00700.HK；美股大写如 AAPL；现金或无代码填 null）',
        '- market: 仅限以下之一："A股"、"美股"、"港股"、"现金"、"国债"',
        '- currency: 仅限以下之一："CNY"、"USD"、"HKD"',
        '- quantity: 持仓股数/份数（纯数字；如果是现金余额，quantity 填金额数字）',
        '- price: 当前单价/现价（纯数字；如果是现金，price 填 1）',
        '- type: 资产类型（如“股票”、“基金”、“现金”、“债券”）',
        '请严格保证数字准确，忽略涨跌幅、总盈亏、表头等汇总信息。'
    ].join('\n');

    const parts = [
        { text: prompt },
        ...encodedImages.map(img => ({
            inline_data: {
                mime_type: img.mimeType,
                data: img.data
            }
        }))
    ];

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
                temperature: 0.1,
                responseMimeType: 'application/json'
            }
        })
    });

    if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        throw new Error(`Gemini 识别请求失败 (${response.status}): ${errBody.slice(0, 160)}`);
    }

    const result = await response.json();
    const rawText = result?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const cleanedJson = rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

    let parsed;
    try {
        parsed = JSON.parse(cleanedJson);
    } catch (e) {
        throw new Error('AI 返回格式无法解析为 JSON，请重试或换一张更清晰的截图');
    }

    if (!Array.isArray(parsed)) {
        throw new Error('AI 未能提取出持仓列表');
    }

    return mergeIncomingItems(parsed, account);
}

/**
 * @brief 将计算出的账户 Diff 应用到资产服务
 * @param {Object} diff computeAccountDiff 返回的 Diff 对象
 * @param {Object} options 执行选项
 * @param {boolean} [options.removeMissing=false] 是否删除该账户中未出现的旧持仓
 * @param {Object} options.assetService 资产 CRUD 服务实例
 * @return {Promise<{ addedCount: number, updatedCount: number, removedCount: number }>} 实际变更统计
 */
export async function applyAccountDiff(diff, { removeMissing = false, assetService }) {
    let addedCount = 0;
    let updatedCount = 0;
    let removedCount = 0;

    for (const item of diff.added) {
        await assetService.add(item);
        addedCount += 1;
    }

    for (const { existing, incoming } of diff.updated) {
        await assetService.update(existing.id, {
            ...existing,
            ...incoming
        });
        updatedCount += 1;
    }

    if (removeMissing) {
        for (const oldAsset of diff.removed) {
            await assetService.delete(oldAsset.id);
            removedCount += 1;
        }
    }

    return { addedCount, updatedCount, removedCount };
}
