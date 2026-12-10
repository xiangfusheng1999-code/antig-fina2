/**
 * @file dongwuStatementParser.js
 * @brief 东吴证券「单户对账单.xlsx」零依赖解析、去重入库与四道硬护栏核对模块
 * @details 原生支持浏览器与 Node ESM 环境（基于 DecompressionStream 解压 XLSX XML），
 *          自动提取资产汇总、当前持仓、资金明细、证券交割明细，并执行资金余额连续性、
 *          跨表勾稽、净值守恒与个股盈亏守恒四道数学护栏校验。
 */
import { daysBetweenDates } from './snapshotCalculator.js';

const DONGWU_TOLERANCE = 0.02;

/**
 * @brief 从 ZIP 字节流定位并解压指定成员文件的 UTF-8 文本
 * @param {Uint8Array} bytes ZIP 原始字节数组
 * @param {Map<string, Object>} dirMap 中央目录索引映射
 * @param {string} targetPath 目标文件内部路径
 * @return {Promise<string|null>} 解压后的文本内容，不存在时返回 null
 */
async function readZipEntryText(bytes, dirMap, targetPath) {
    const entry = dirMap.get(targetPath);
    if (!entry) return null;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sig = view.getUint32(entry.localHeaderOffset, true);
    if (sig !== 0x04034b50) {
        throw new Error(`XLSX 本地文件头签名无效: ${targetPath}`);
    }

    const nameLen = view.getUint16(entry.localHeaderOffset + 26, true);
    const extraLen = view.getUint16(entry.localHeaderOffset + 28, true);
    const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
    const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);

    let rawBytes;
    if (entry.method === 0) {
        rawBytes = compressed;
    } else if (entry.method === 8) {
        if (typeof DecompressionStream !== 'function') {
            throw new Error('当前运行环境不支持 DecompressionStream(deflate-raw)，无法解析 XLSX');
        }
        const stream = new ReadableStream({
            start(controller) {
                controller.enqueue(compressed);
                controller.close();
            }
        }).pipeThrough(new DecompressionStream('deflate-raw'));
        const ab = await new Response(stream).arrayBuffer();
        rawBytes = new Uint8Array(ab);
    } else {
        throw new Error(`不支持的 XLSX 压缩算法: method=${entry.method}`);
    }

    return new TextDecoder('utf-8').decode(rawBytes);
}

/**
 * @brief 解析 ZIP 中央目录索引（避免依赖第三方解压库）
 * @param {Uint8Array} bytes XLSX 文件字节数组
 * @return {Map<string, Object>} 路径到条目元信息的映射
 */
function parseZipCentralDirectory(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocdOffset = -1;
    const minOffset = Math.max(0, bytes.length - 65557);

    for (let i = bytes.length - 22; i >= minOffset; i--) {
        if (
            bytes[i] === 0x50 &&
            bytes[i + 1] === 0x4b &&
            bytes[i + 2] === 0x05 &&
            bytes[i + 3] === 0x06
        ) {
            eocdOffset = i;
            break;
        }
    }

    if (eocdOffset < 0) {
        throw new Error('无效的 XLSX 文件：未找到 ZIP 结束标志');
    }

    const entryCount = view.getUint16(eocdOffset + 10, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    const decoder = new TextDecoder('utf-8');
    const dirMap = new Map();

    let pos = cdOffset;
    for (let i = 0; i < entryCount; i++) {
        if (view.getUint32(pos, true) !== 0x02014b50) {
            throw new Error('无效的 XLSX 文件：中央目录条目损坏');
        }
        const method = view.getUint16(pos + 10, true);
        const compressedSize = view.getUint32(pos + 20, true);
        const uncompressedSize = view.getUint32(pos + 24, true);
        const fileNameLen = view.getUint16(pos + 28, true);
        const extraLen = view.getUint16(pos + 30, true);
        const commentLen = view.getUint16(pos + 32, true);
        const localHeaderOffset = view.getUint32(pos + 42, true);
        const fileName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + fileNameLen));

        dirMap.set(fileName, {
            fileName,
            method,
            compressedSize,
            uncompressedSize,
            localHeaderOffset
        });

        pos += 46 + fileNameLen + extraLen + commentLen;
    }

    return dirMap;
}

/**
 * @brief 解码 XML 常见实体与十进制/十六进制字符引用
 * @param {string} str 原始 XML 文本片段
 * @return {string} 解码后的纯文本
 */
function decodeXmlEntities(str) {
    return String(str || '')
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, '\'')
        .replace(/&amp;/g, '&');
}

/**
 * @brief 解析 XML 字符串表（xl/sharedStrings.xml）
 * @param {string|null} xml 字符串表 XML 文本
 * @return {Array<string>} 共享字符串数组
 */
function parseSharedStrings(xml) {
    if (!xml) return [];
    const list = [];
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let siMatch;
    while ((siMatch = siRegex.exec(xml)) !== null) {
        const cleaned = siMatch[1].replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, '');
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let text = '';
        let tMatch;
        while ((tMatch = tRegex.exec(cleaned)) !== null) {
            text += decodeXmlEntities(tMatch[1]);
        }
        list.push(text);
    }
    return list;
}

/**
 * @brief 解析 XLSX 第一张工作表的全部非空行
 * @param {ArrayBuffer|Uint8Array} input XLSX 二进制内容
 * @return {Promise<Array<{rowNum: number, cols: Object<string, string>}>>} 按行号排列的列映射列表
 */
export async function parseXlsxFirstSheetRows(input) {
    const bytes = input instanceof Uint8Array
        ? input
        : new Uint8Array(input);
    const dirMap = parseZipCentralDirectory(bytes);

    let sheetPath = 'xl/worksheets/sheet1.xml';
    if (!dirMap.has(sheetPath)) {
        for (const key of dirMap.keys()) {
            if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(key)) {
                sheetPath = key;
                break;
            }
        }
    }

    const [sharedXml, sheetXml] = await Promise.all([
        readZipEntryText(bytes, dirMap, 'xl/sharedStrings.xml'),
        readZipEntryText(bytes, dirMap, sheetPath)
    ]);

    if (!sheetXml) {
        throw new Error('XLSX 中未找到工作表 XML');
    }

    const sharedStrings = parseSharedStrings(sharedXml);
    const rows = [];

    const rowRegex = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
    let rowMatch;
    while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
        const rAttr = rowMatch[1];
        const rNumMatch = /\br="(\d+)"/.exec(rAttr);
        const rowNum = rNumMatch ? Number(rNumMatch[1]) : rows.length + 1;
        const cols = {};

        const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
        let cellMatch;
        while ((cellMatch = cellRegex.exec(rowMatch[2])) !== null) {
            const cAttrs = cellMatch[1];
            const cBody = cellMatch[2] || '';
            const refMatch = /\br="([A-Z]+)\d+"/.exec(cAttrs);
            if (!refMatch) continue;
            const colLetter = refMatch[1];
            const typeMatch = /\bt="([^"]+)"/.exec(cAttrs);
            const cellType = typeMatch ? typeMatch[1] : 'n';

            let val = '';
            if (cellType === 'inlineStr') {
                const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
                let tMatch;
                while ((tMatch = tRegex.exec(cBody)) !== null) {
                    val += decodeXmlEntities(tMatch[1]);
                }
            } else {
                const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cBody);
                if (vMatch) {
                    const rawVal = decodeXmlEntities(vMatch[1]);
                    if (cellType === 's') {
                        val = sharedStrings[Number(rawVal)] ?? '';
                    } else {
                        val = rawVal;
                    }
                }
            }

            const trimmed = String(val || '').trim();
            if (trimmed !== '') {
                cols[colLetter] = trimmed;
            }
        }

        if (Object.keys(cols).length > 0) {
            rows.push({ rowNum, cols });
        }
    }

    return rows;
}

/**
 * @brief 将数值四舍五入至指定小数位
 * @param {number|string} value 原始值
 * @param {number} [decimals=6] 保留小数位
 * @return {number} 舍入后的浮点数
 */
function roundNumber(value, decimals = 6) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    const factor = 10 ** decimals;
    return Math.round(num * factor) / factor;
}

/**
 * @brief 解析数值（兼容千分位与空值）
 * @param {string|number|null|undefined} raw 原始值
 * @return {number} 数值
 */
function parseNumeric(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
    const text = String(raw ?? '').replace(/,/g, '').trim();
    if (!text || text === '--') return 0;
    const num = parseFloat(text);
    return Number.isFinite(num) ? num : 0;
}

/**
 * @brief 将东吴表格中的日期值（含科学计数法如 2.019053E7）标准化为 YYYY-MM-DD
 * @param {string|number} raw 原始单元格日期
 * @return {string|null} YYYY-MM-DD 格式字符串，无法解析返回 null
 */
function normalizeDongwuDate(raw) {
    const str = String(raw ?? '').trim();
    if (!str) return null;

    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;

    const cnMatch = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(str);
    if (cnMatch) {
        return `${cnMatch[1]}-${String(cnMatch[2]).padStart(2, '0')}-${String(cnMatch[3]).padStart(2, '0')}`;
    }

    const num = Number(str);
    if (Number.isFinite(num) && num >= 19900101 && num <= 20991231) {
        const digits = String(Math.round(num));
        if (digits.length === 8) {
            return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
        }
    }

    return null;
}

/**
 * @brief 计算 128 位确定性 FNV-1a 指纹（与 IBKR 解析器保持一致）
 * @param {string} input 待签名规范串
 * @return {string} 32 位十六进制指纹
 */
function computeDeterministicHash128(input) {
    const text = String(input || '');
    let h1 = 0xcbf29ce484222325n;
    let h2 = 0x9e3779b97f4a7c15n;
    const mask64 = 0xffffffffffffffffn;
    const prime1 = 0x100000001b3n;
    const prime2 = 0xbf58476d1ce4e5b9n;

    for (let i = 0; i < text.length; i++) {
        const code = BigInt(text.charCodeAt(i));
        h1 = ((h1 ^ code) * prime1) & mask64;
        h2 = ((h2 ^ (code + BigInt(i + 1))) * prime2) & mask64;
    }

    return h1.toString(16).padStart(16, '0') + h2.toString(16).padStart(16, '0');
}

/**
 * @brief 为东吴流水构建幂等文档 ID（同日同键自动编号防覆盖）
 * @param {string} accountId 客户号
 * @param {string} category 流水类别
 * @param {string} date 发生日期 YYYY-MM-DD
 * @param {string} canonicalBody 业务规范串
 * @param {Map<string, number>} occurrenceMap 出现计数映射
 * @return {{ id: string, fingerprint: string, occurrenceIndex: number }} 唯一键信息
 */
function createDongwuLedgerId(accountId, category, date, canonicalBody, occurrenceMap) {
    const baseKey = `DONGWU|${accountId}|${category}|${date}|${canonicalBody}`;
    const occurrenceIndex = occurrenceMap.get(baseKey) || 0;
    occurrenceMap.set(baseKey, occurrenceIndex + 1);

    const fingerprint = computeDeterministicHash128(`${baseKey}|#${occurrenceIndex}`);
    const safeDate = (date || 'unknown').replace(/[^0-9-]/g, '') || 'unknown';
    return {
        id: `dongwu_${accountId}_${category}_${safeDate}_${fingerprint.slice(0, 16)}`,
        fingerprint,
        occurrenceIndex
    };
}

/**
 * @brief 根据表头行构建「中文字段名 -> 列字母」映射
 * @param {Object<string, string>} headerCols 表头行列映射
 * @return {Object<string, string>} 字段名到列字母字典
 */
function buildColumnMap(headerCols = {}) {
    const map = {};
    for (const [col, label] of Object.entries(headerCols)) {
        const clean = String(label || '').replace(/\s+/g, '').trim();
        if (clean && !(clean in map)) {
            map[clean] = col;
        }
    }
    return map;
}

/**
 * @brief 从数据行按候选列名取值
 * @param {Object<string, string>} rowCols 数据行
 * @param {Object<string, string>} colMap 列映射
 * @param {Array<string>} names 候选列名
 * @return {string} 字段值
 */
function pickByColNames(rowCols, colMap, names) {
    for (const name of names) {
        const clean = name.replace(/\s+/g, '').trim();
        const col = colMap[clean];
        if (col && rowCols[col] !== undefined) {
            return String(rowCols[col]).trim();
        }
    }
    return '';
}

/**
 * @brief 从文本摘要中提取 6 位证券代码
 * @param {string} text 摘要字符串
 * @return {string} 6 位代码或空串
 */
function extractStockCodeFromSummary(text) {
    const m = /(?:^|[^\d])(\d{6})(?:[^\d]|$)/.exec(String(text || ''));
    return m ? m[1] : '';
}

/**
 * @brief 解析东吴证券「单户对账单.xlsx」全部账期摘要、持仓、个股盈亏与幂等流水
 * @param {ArrayBuffer|Uint8Array} arrayBuffer XLSX 文件二进制数据
 * @param {Object} [options={}] 可选配置
 * @param {string} [options.fileName=''] 原始文件名
 * @return {Promise<Object>} 与 IBKR 结构兼容的标准化对账单对象
 */
export async function parseDongwuStatementXlsx(arrayBuffer, options = {}) {
    const rows = await parseXlsxFirstSheetRows(arrayBuffer);
    if (rows.length < 15) {
        throw new Error('东吴对账单行数过少，请确认上传的是「单户对账单.xlsx」');
    }

    let accountId = '';
    let generatedAt = '';
    let startDate = null;
    let endDate = null;

    // 定位各核心区段起止行下标
    let rmbHeaderIdx = -1;
    let hkdTotalIdx = -1;
    let usdTotalIdx = -1;
    let holdingsHeaderIdx = -1;
    let cashHeaderIdx = -1;
    let deliveryHeaderIdx = -1;

    for (let i = 0; i < rows.length; i++) {
        const joined = Object.values(rows[i].cols).join(' ');
        const firstCell = rows[i].cols.A || '';

        if (i < 12) {
            const custM = /客户号[:：]\s*([0-9A-Za-z]+)/.exec(joined);
            if (custM) accountId = custM[1];

            const printM = /打印日期[:：]\s*(\d{4}年\d{1,2}月\d{1,2}日)/.exec(joined);
            if (printM) generatedAt = normalizeDongwuDate(printM[1]) || generatedAt;

            const periodM = /资料日期[:：]\s*从\s*(\d{4}年\d{1,2}月\d{1,2}日)\s*到\s*(\d{4}年\d{1,2}月\d{1,2}日)/.exec(joined);
            if (periodM) {
                startDate = normalizeDongwuDate(periodM[1]);
                endDate = normalizeDongwuDate(periodM[2]);
            }
        }

        if (firstCell === '人民币资产汇总' && i + 1 < rows.length) {
            rmbHeaderIdx = i + 1;
        } else if (firstCell === '港币资产汇总' && i + 2 < rows.length) {
            hkdTotalIdx = i + 2;
        } else if (firstCell === '美元资产汇总' && i + 2 < rows.length) {
            usdTotalIdx = i + 2;
        } else if (firstCell === '证券持仓明细' && i + 1 < rows.length) {
            holdingsHeaderIdx = i + 1;
        } else if (firstCell === '资金明细' && i + 1 < rows.length) {
            cashHeaderIdx = i + 1;
        } else if (firstCell === '证券交割明细' && i + 1 < rows.length) {
            deliveryHeaderIdx = i + 1;
        }
    }

    if (rmbHeaderIdx < 0 || cashHeaderIdx < 0 || deliveryHeaderIdx < 0) {
        throw new Error('未能识别东吴证券对账单区段结构（缺少资产汇总/资金明细/证券交割明细）');
    }

    // 1. 解析人民币资产汇总
    const rmbColMap = buildColumnMap(rows[rmbHeaderIdx].cols);
    let endingCash = 0;
    let endingMarketValue = 0;
    let endingNav = 0;
    let endingLiability = 0;

    for (let i = rmbHeaderIdx + 1; i < rows.length; i++) {
        const cols = rows[i].cols;
        const itemName = pickByColNames(cols, rmbColMap, ['项目']);
        const assetVal = parseNumeric(pickByColNames(cols, rmbColMap, ['资产']));
        const liabVal = parseNumeric(pickByColNames(cols, rmbColMap, ['负债']));
        const netVal = parseNumeric(pickByColNames(cols, rmbColMap, ['汇总金额']));
        if (itemName === '合计') {
            endingNav = roundNumber(netVal || (assetVal - liabVal), 2);
            endingLiability = roundNumber(liabVal, 2);
            break;
        }
        if (itemName.includes('现金')) {
            endingCash = roundNumber(endingCash + assetVal, 2);
        } else if (itemName.includes('持仓')) {
            endingMarketValue = roundNumber(endingMarketValue + assetVal, 2);
        }
    }

    const hkdAssets = hkdTotalIdx >= 0 ? parseNumeric(rows[hkdTotalIdx]?.cols?.H) : 0;
    const usdAssets = usdTotalIdx >= 0 ? parseNumeric(rows[usdTotalIdx]?.cols?.H) : 0;

    // 2. 解析期末持仓明细
    const openPositions = [];
    const positionBySymbol = new Map();
    if (holdingsHeaderIdx >= 0) {
        const hMap = buildColumnMap(rows[holdingsHeaderIdx].cols);
        for (let i = holdingsHeaderIdx + 1; i < rows.length; i++) {
            const cols = rows[i].cols;
            const code = pickByColNames(cols, hMap, ['证券代码']);
            if (code === '合计' || cols.A === '资金明细') break;
            if (!code) continue;

            const name = pickByColNames(cols, hMap, ['证券名称']);
            const exchange = pickByColNames(cols, hMap, ['交易所']);
            const quantity = roundNumber(parseNumeric(pickByColNames(cols, hMap, ['当前持仓'])), 4);
            const avgCost = roundNumber(parseNumeric(pickByColNames(cols, hMap, ['持仓均价'])), 4);
            const marketValue = roundNumber(parseNumeric(pickByColNames(cols, hMap, ['最新市值'])), 2);
            const unrealizedPnl = roundNumber(parseNumeric(pickByColNames(cols, hMap, ['合计盈亏'])), 2);

            const pos = {
                symbol: code,
                name,
                exchange,
                quantity,
                avgCost,
                marketValue,
                unrealizedPnl
            };
            openPositions.push(pos);
            positionBySymbol.set(code, pos);
        }
    }

    // 3. 解析资金明细（逐行校验资金余额连续性 + 生成去重流水）
    const cashColMap = buildColumnMap(rows[cashHeaderIdx].cols);
    const cashByBiz = new Map();
    const dividendTaxByCode = new Map();
    const repoAnnualMap = new Map();
    const entries = [];
    const occurrenceMap = new Map();
    const balanceErrorSamples = [];

    let cashRowCount = 0;
    let cashFlowSum = 0;
    let prevBalance = 0;
    let balanceContinuityErrors = 0;
    let cashTotalReported = null;
    let unmatchedDividendTax = 0;
    let earliestTxDate = null;
    let latestTxDate = null;

    for (let i = cashHeaderIdx + 1; i < rows.length; i++) {
        const cols = rows[i].cols;
        const rawDate = pickByColNames(cols, cashColMap, ['发生日期']);
        if (rawDate === '合计') {
            cashTotalReported = roundNumber(parseNumeric(pickByColNames(cols, cashColMap, ['发生金额'])), 2);
            break;
        }
        if (cols.A === '证券交割汇总' || cols.A === '证券交割明细') break;

        const date = normalizeDongwuDate(rawDate);
        if (!date) continue;

        if (!earliestTxDate || date < earliestTxDate) earliestTxDate = date;
        if (!latestTxDate || date > latestTxDate) latestTxDate = date;

        const biz = pickByColNames(cols, cashColMap, ['业务名称']);
        const amount = roundNumber(parseNumeric(pickByColNames(cols, cashColMap, ['发生金额'])), 2);
        const balance = roundNumber(parseNumeric(pickByColNames(cols, cashColMap, ['资金余额'])), 2);
        const summary = pickByColNames(cols, cashColMap, ['摘要']);

        cashRowCount += 1;
        cashFlowSum = roundNumber(cashFlowSum + amount, 2);

        if (Math.abs((prevBalance + amount) - balance) > DONGWU_TOLERANCE) {
            balanceContinuityErrors += 1;
            if (balanceErrorSamples.length < 5) {
                balanceErrorSamples.push(`${date} ${biz}: ${prevBalance} + (${amount}) != ${balance}`);
            }
        }
        prevBalance = balance;

        if (!cashByBiz.has(biz)) cashByBiz.set(biz, { count: 0, sum: 0 });
        const bizStat = cashByBiz.get(biz);
        bizStat.count += 1;
        bizStat.sum = roundNumber(bizStat.sum + amount, 2);

        if (biz === '银行转证券' || biz === '证券转银行') {
            const canonical = `${biz}|${amount}|${balance}|${summary}`;
            const { id, fingerprint, occurrenceIndex } = createDongwuLedgerId(accountId, 'deposit', date, canonical, occurrenceMap);
            entries.push({
                id,
                fingerprint,
                occurrenceIndex,
                broker: 'DONGWU',
                account: '东吴证券',
                accountId,
                category: 'deposit_withdrawal',
                isExternalFlow: true,
                currency: 'CNY',
                date,
                description: summary ? `${biz} · ${summary}` : biz,
                amount,
                source: 'dongwu_statement_xlsx',
                sourceFile: options.fileName || ''
            });
        } else if (biz === '股票分红') {
            const sym = extractStockCodeFromSummary(summary);
            const canonical = `${sym}|${amount}|${summary}`;
            const { id, fingerprint, occurrenceIndex } = createDongwuLedgerId(accountId, 'dividend', date, canonical, occurrenceMap);
            entries.push({
                id,
                fingerprint,
                occurrenceIndex,
                broker: 'DONGWU',
                account: '东吴证券',
                accountId,
                category: 'dividend',
                isExternalFlow: false,
                currency: 'CNY',
                date,
                symbol: sym,
                description: summary || '股票分红',
                amount,
                source: 'dongwu_statement_xlsx',
                sourceFile: options.fileName || ''
            });
        } else if (biz === '股票分红扣税') {
            const sym = extractStockCodeFromSummary(summary);
            if (sym) {
                dividendTaxByCode.set(sym, roundNumber((dividendTaxByCode.get(sym) || 0) + amount, 2));
            } else {
                unmatchedDividendTax = roundNumber(unmatchedDividendTax + amount, 2);
            }
            const canonical = `${sym}|${amount}|${summary}`;
            const { id, fingerprint, occurrenceIndex } = createDongwuLedgerId(accountId, 'withholding_tax', date, canonical, occurrenceMap);
            entries.push({
                id,
                fingerprint,
                occurrenceIndex,
                broker: 'DONGWU',
                account: '东吴证券',
                accountId,
                category: 'withholding_tax',
                isExternalFlow: false,
                currency: 'CNY',
                date,
                symbol: sym,
                description: summary || '股票分红扣税',
                amount,
                source: 'dongwu_statement_xlsx',
                sourceFile: options.fileName || ''
            });
        } else if (biz === '季度结息') {
            const canonical = `${amount}|${summary}`;
            const { id, fingerprint, occurrenceIndex } = createDongwuLedgerId(accountId, 'interest', date, canonical, occurrenceMap);
            entries.push({
                id,
                fingerprint,
                occurrenceIndex,
                broker: 'DONGWU',
                account: '东吴证券',
                accountId,
                category: 'interest',
                isExternalFlow: false,
                currency: 'CNY',
                date,
                description: summary || '季度结息',
                amount,
                source: 'dongwu_statement_xlsx',
                sourceFile: options.fileName || ''
            });
        } else if (biz === '逆回购融券' || biz === '逆回购融券购回') {
            const year = date.slice(0, 4);
            if (!repoAnnualMap.has(year)) {
                repoAnnualMap.set(year, { net: 0, count: 0, lastDate: date });
            }
            const yrObj = repoAnnualMap.get(year);
            yrObj.net = roundNumber(yrObj.net + amount, 2);
            yrObj.count += 1;
            if (date > yrObj.lastDate) yrObj.lastDate = date;
        }
    }

    for (const [year, info] of Array.from(repoAnnualMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
        const canonical = `REPO_ANNUAL|${year}|${info.net}`;
        const { id, fingerprint, occurrenceIndex } = createDongwuLedgerId(accountId, 'repo_interest', info.lastDate, canonical, occurrenceMap);
        entries.push({
            id,
            fingerprint,
            occurrenceIndex,
            broker: 'DONGWU',
            account: '东吴证券',
            accountId,
            category: 'interest',
            subType: 'repo',
            isExternalFlow: false,
            currency: 'CNY',
            date: info.lastDate,
            description: `${year}年 国债逆回购净收益（含 ${info.count} 笔借出/购回，已扣佣金）`,
            amount: info.net,
            source: 'dongwu_statement_xlsx',
            sourceFile: options.fileName || ''
        });
    }

    // 4. 解析证券交割明细
    const delivColMap = buildColumnMap(rows[deliveryHeaderIdx].cols);
    const rawDeliveries = [];
    const deliveryByCat = new Map();

    for (let i = deliveryHeaderIdx + 1; i < rows.length; i++) {
        const cols = rows[i].cols;
        const rawDate = pickByColNames(cols, delivColMap, ['成交日期']);
        if (rawDate === '合计') break;
        const date = normalizeDongwuDate(rawDate);
        if (!date) continue;

        const exchange = pickByColNames(cols, delivColMap, ['交易所']);
        const cat = pickByColNames(cols, delivColMap, ['交易类别']);
        const symbol = pickByColNames(cols, delivColMap, ['证券代码']);
        const name = pickByColNames(cols, delivColMap, ['证券名称']);
        const qty = roundNumber(parseNumeric(pickByColNames(cols, delivColMap, ['成交数量'])), 4);
        const price = roundNumber(parseNumeric(pickByColNames(cols, delivColMap, ['成交价格'])), 4);
        const grossAmt = roundNumber(parseNumeric(pickByColNames(cols, delivColMap, ['成交金额'])), 2);
        const recv = roundNumber(parseNumeric(pickByColNames(cols, delivColMap, ['应收金额'])), 2);
        const comm = roundNumber(parseNumeric(pickByColNames(cols, delivColMap, ['佣金'])), 2);
        const stamp = roundNumber(parseNumeric(pickByColNames(cols, delivColMap, ['印花税'])), 2);
        const transferFee = roundNumber(parseNumeric(pickByColNames(cols, delivColMap, ['过户费'])), 2);
        const otherFee = roundNumber(parseNumeric(pickByColNames(cols, delivColMap, ['其他费用'])), 2);

        rawDeliveries.push({
            date, exchange, cat, symbol, name, qty, price, grossAmt, recv, comm, stamp, transferFee, otherFee
        });

        if (!deliveryByCat.has(cat)) {
            deliveryByCat.set(cat, { count: 0, recv: 0, comm: 0, stamp: 0, transfer: 0, other: 0 });
        }
        const stat = deliveryByCat.get(cat);
        stat.count += 1;
        stat.recv = roundNumber(stat.recv + recv, 2);
        stat.comm = roundNumber(stat.comm + comm, 2);
        stat.stamp = roundNumber(stat.stamp + stamp, 2);
        stat.transfer = roundNumber(stat.transfer + transferFee, 2);
        stat.other = roundNumber(stat.other + otherFee, 2);
    }

    // 4.1 识别可转债申购码与上市代码映射（如 072061 -> 128107）
    const ipoAliasMap = new Map();
    for (let i = 0; i < rawDeliveries.length; i++) {
        const curr = rawDeliveries[i];
        if (curr.cat !== '托管转入' || !curr.symbol) continue;
        for (let j = Math.max(0, i - 5); j <= Math.min(rawDeliveries.length - 1, i + 5); j++) {
            if (i === j) continue;
            const other = rawDeliveries[j];
            if (
                other.date === curr.date &&
                other.qty === curr.qty &&
                (other.cat === '调帐转出' || other.cat === '托管转出') &&
                other.symbol &&
                other.symbol !== curr.symbol
            ) {
                ipoAliasMap.set(other.symbol, curr.symbol);
            }
        }
    }

    const resolveSymbol = (code) => {
        let cur = String(code || '').trim();
        for (let hop = 0; hop < 5; hop++) {
            const next = ipoAliasMap.get(cur);
            if (!next || next === cur) break;
            cur = next;
        }
        return cur;
    };

    // 4.2 聚合个股盈亏明细 + 生成精简成交记录（存于 statement 文档内，避免数千笔零散写入）
    const stockMap = new Map();
    const tradeRecords = [];
    const tradeOccMap = new Map();

    const ensureStock = (code) => {
        if (!stockMap.has(code)) {
            stockMap.set(code, {
                symbol: code,
                name: '',
                netTradeCash: 0,
                dividends: 0,
                dividendTax: 0,
                comm: 0,
                otherFees: 0
            });
        }
        return stockMap.get(code);
    };

    let repoNetProfit = 0;
    let repoComm = 0;
    let stockNetTradeCash = 0;
    let stockCommTotal = 0;
    let stockOtherFeesTotal = 0;
    let totalDeliveryComm = 0;
    let totalDeliveryOtherFees = 0;

    for (const d of rawDeliveries) {
        totalDeliveryComm = roundNumber(totalDeliveryComm + d.comm, 2);
        const rowOtherFee = roundNumber(d.stamp + d.transferFee + d.otherFee, 2);
        totalDeliveryOtherFees = roundNumber(totalDeliveryOtherFees + rowOtherFee, 2);

        if (d.cat === '回购融券' || d.cat === '逆回购购回') {
            repoNetProfit = roundNumber(repoNetProfit + d.recv, 2);
            repoComm = roundNumber(repoComm + d.comm, 2);
            continue;
        }

        const code = resolveSymbol(d.symbol);
        if (!code) continue;

        if (d.cat === '买入' || d.cat === '卖出' || d.cat === '缴中签款') {
            const st = ensureStock(code);
            st.netTradeCash = roundNumber(st.netTradeCash + d.recv, 2);
            st.comm = roundNumber(st.comm + d.comm, 2);
            st.otherFees = roundNumber(st.otherFees + rowOtherFee, 2);
            if (d.name && !/^\d+$/.test(d.name)) {
                if (!st.name || (!d.name.startsWith('DR') && !d.name.startsWith('XR'))) {
                    st.name = d.name;
                }
            }

            stockNetTradeCash = roundNumber(stockNetTradeCash + d.recv, 2);
            stockCommTotal = roundNumber(stockCommTotal + d.comm, 2);
            stockOtherFeesTotal = roundNumber(stockOtherFeesTotal + rowOtherFee, 2);

            const tradeBody = `${d.cat}|${code}|${d.qty}|${d.price}|${d.recv}`;
            const { id } = createDongwuLedgerId(accountId, 'trade', d.date, tradeBody, tradeOccMap);
            const signedQty = d.cat === '卖出' ? -Math.abs(d.qty) : Math.abs(d.qty);
            tradeRecords.push({
                id,
                date: d.date,
                symbol: code,
                name: d.name || st.name || code,
                side: d.cat,
                assetClass: d.exchange || 'A股',
                quantity: signedQty,
                tradePrice: d.price,
                commission: roundNumber(-(d.comm + rowOtherFee), 2),
                realizedPnl: 0,
                currency: 'CNY'
            });
        } else if (d.cat === '红利') {
            const st = ensureStock(code);
            st.dividends = roundNumber(st.dividends + d.recv, 2);
            if (d.name && !/^\d+$/.test(d.name) && !st.name) {
                st.name = d.name;
            }
        }
    }

    // 4.3 合并分红扣税与当前持仓市值
    for (const [rawCode, taxAmt] of dividendTaxByCode.entries()) {
        const code = resolveSymbol(rawCode);
        const st = ensureStock(code);
        st.dividendTax = roundNumber(st.dividendTax + taxAmt, 2);
    }
    for (const [code, pos] of positionBySymbol.entries()) {
        const st = ensureStock(code);
        if (pos.name) st.name = pos.name;
    }

    const stockPerformance = [];
    for (const st of stockMap.values()) {
        const pos = positionBySymbol.get(st.symbol);
        const currentQty = pos ? pos.quantity : 0;
        const mv = pos ? pos.marketValue : 0;
        const unrealizedPnl = pos ? pos.unrealizedPnl : 0;
        const totalPnl = roundNumber(st.netTradeCash + mv + st.dividends + st.dividendTax, 2);
        const realizedPnl = roundNumber((st.netTradeCash + mv) - unrealizedPnl, 2);
        const commissions = roundNumber(-(st.comm + st.otherFees), 2);
        const netDividends = roundNumber(st.dividends + st.dividendTax, 2);

        stockPerformance.push({
            symbol: st.symbol,
            name: st.name || st.symbol,
            currentQty,
            mtmPosition: 0,
            mtmTransaction: 0,
            mtmTotal: totalPnl,
            realizedPnl,
            unrealizedPnl,
            commissions,
            netDividends
        });
    }
    stockPerformance.sort((a, b) => b.mtmTotal - a.mtmTotal);

    // 5. 构建严格守恒的 NAV 拆解摘要
    const depositsSum = (cashByBiz.get('银行转证券')?.sum || 0) + (cashByBiz.get('证券转银行')?.sum || 0);
    const depositsWithdrawals = roundNumber(depositsSum, 2);
    const dividends = roundNumber(cashByBiz.get('股票分红')?.sum || 0, 2);
    const withholdingTax = roundNumber(cashByBiz.get('股票分红扣税')?.sum || 0, 2);
    const quarterlyInterest = roundNumber(cashByBiz.get('季度结息')?.sum || 0, 2);
    const interest = roundNumber(quarterlyInterest + repoNetProfit + repoComm, 2);
    const commissions = roundNumber(-totalDeliveryComm, 2);
    const otherFees = roundNumber(-totalDeliveryOtherFees, 2);
    const markToMarket = roundNumber(stockNetTradeCash + endingMarketValue + stockCommTotal + stockOtherFeesTotal, 2);

    const periodStart = startDate || earliestTxDate || endDate || generatedAt;
    const periodEnd = endDate || latestTxDate || generatedAt;

    return {
        broker: 'DONGWU',
        account: '东吴证券',
        accountId: accountId || 'UNKNOWN',
        baseCurrency: 'CNY',
        generatedAt,
        period: {
            startDate: periodStart,
            endDate: periodEnd
        },
        summary: {
            beginningNav: 0,
            endingNav,
            endingLiability,
            twrPct: null,
            beginningCash: 0,
            endingCash,
            endingCashByCurrency: { CNY: endingCash },
            navChange: {
                markToMarket,
                depositsWithdrawals,
                dividends,
                withholdingTax,
                accruedDividendsChange: 0,
                interest,
                accruedInterestChange: 0,
                otherFees,
                commissions,
                fxTranslation: 0
            },
            stockPerformance,
            fxMtmTotal: 0
        },
        openPositions,
        tradeRecords,
        entries,
        auditMeta: {
            fileName: options.fileName || '',
            cashRowCount,
            deliveryRowCount: rawDeliveries.length,
            cashFlowSum,
            cashTotalReported,
            finalBalance: prevBalance,
            balanceContinuityErrors,
            balanceErrorSamples,
            hkdAssets,
            usdAssets,
            endingMarketValue,
            repoNetProfit,
            repoComm,
            quarterlyInterest,
            unmatchedDividendTax,
            cashByBiz: Object.fromEntries(cashByBiz.entries()),
            deliveryByCat: Object.fromEntries(deliveryByCat.entries()),
            ipoAliasMap: Object.fromEntries(ipoAliasMap.entries())
        }
    };
}

/**
 * @brief 对东吴证券单户对账单执行四道数学硬护栏校验
 * @details 1. 资金流水逐笔余额连续性与合计守恒；2. 资金明细与证券交割明细跨表金额勾稽；
 *          3. 净投入+各项收益=期末官方总资产的净值守恒；4. 全量个股盈亏+息费汇总守恒。
 * @param {Array<Object>} statements 解析后的东吴对账单数组
 * @return {{ passed: boolean, checks: Array<Object>, errors: Array<string>, warnings: Array<string> }} 校验报告
 */
export function validateDongwuStatements(statements = []) {
    const checks = [];
    const errors = [];
    const warnings = [];

    if (!Array.isArray(statements) || statements.length === 0) {
        return { passed: false, checks, errors: ['未提供任何东吴对账单数据'], warnings };
    }

    const sorted = [...statements].sort((a, b) =>
        String(a.period?.endDate || '').localeCompare(String(b.period?.endDate || ''))
    );

    for (const stmt of sorted) {
        const meta = stmt.auditMeta || {};
        const sum = stmt.summary || {};
        const nc = sum.navChange || {};
        const tag = `东吴(${stmt.period?.startDate}~${stmt.period?.endDate})`;

        // 护栏 1：资金明细逐行余额连续 + 现金流水和 == 官方期末证券现金资产
        const balOk = (meta.balanceContinuityErrors || 0) === 0;
        checks.push({
            name: `${tag} 资金明细逐笔余额连续 (${meta.cashRowCount || 0}行)`,
            expected: 0,
            actual: meta.balanceContinuityErrors || 0,
            diff: meta.balanceContinuityErrors || 0,
            ok: balOk
        });
        if (!balOk) {
            errors.push(`${tag} 资金余额存在 ${meta.balanceContinuityErrors} 处断层：${(meta.balanceErrorSamples || []).join('；')}`);
        }

        const cashDiff = roundNumber((meta.cashFlowSum || 0) - (sum.endingCash || 0), 2);
        const cashOk = Math.abs(cashDiff) <= DONGWU_TOLERANCE;
        checks.push({
            name: `${tag} 现金流水累计与期末现金资产守恒`,
            expected: roundNumber(sum.endingCash, 2),
            actual: roundNumber(meta.cashFlowSum, 2),
            diff: cashDiff,
            ok: cashOk
        });
        if (!cashOk) {
            errors.push(`${tag} 现金累计(${meta.cashFlowSum}) 与期末现金(${sum.endingCash}) 不一致`);
        }

        // 护栏 2：资金明细 vs 证券交割明细跨表金额勾稽
        const cashBiz = meta.cashByBiz || {};
        const delivCat = meta.deliveryByCat || {};
        const crossPairs = [
            ['买入交割勾稽', cashBiz['证券买入清算']?.sum || 0, delivCat['买入']?.recv || 0],
            ['卖出交割勾稽', cashBiz['证券卖出清算']?.sum || 0, delivCat['卖出']?.recv || 0],
            ['逆回购融券勾稽', cashBiz['逆回购融券']?.sum || 0, delivCat['回购融券']?.recv || 0],
            ['逆回购购回勾稽', cashBiz['逆回购融券购回']?.sum || 0, delivCat['逆回购购回']?.recv || 0],
            ['股票分红勾稽', cashBiz['股票分红']?.sum || 0, delivCat['红利']?.recv || 0],
            ['新股/发债中签扣款勾稽', cashBiz['发行中签扣款']?.sum || 0, delivCat['缴中签款']?.recv || 0]
        ];
        for (const [label, cVal, dVal] of crossPairs) {
            const diff = roundNumber(cVal - dVal, 2);
            const ok = Math.abs(diff) <= DONGWU_TOLERANCE;
            checks.push({
                name: `${tag} ${label}`,
                expected: roundNumber(cVal, 2),
                actual: roundNumber(dVal, 2),
                diff,
                ok
            });
            if (!ok) {
                errors.push(`${tag} ${label}失败：资金明细=${cVal}，交割明细=${dVal}`);
            }
        }

        // 护栏 3：总净值分项守恒（净投入 + 市值变动 + 分红扣税 + 净息 - 佣金税费 = 官方总资产）
        const expectedEndingNav = roundNumber(
            (sum.beginningNav || 0) +
            (nc.depositsWithdrawals || 0) +
            (nc.markToMarket || 0) +
            (nc.dividends || 0) +
            (nc.withholdingTax || 0) +
            (nc.interest || 0) +
            (nc.commissions || 0) +
            (nc.otherFees || 0),
            2
        );
        const navDiff = roundNumber(expectedEndingNav - (sum.endingNav || 0), 2);
        const navOk = Math.abs(navDiff) <= DONGWU_TOLERANCE;
        checks.push({
            name: `${tag} 净投入与分项收益总资产守恒`,
            expected: roundNumber(sum.endingNav, 2),
            actual: expectedEndingNav,
            diff: navDiff,
            ok: navOk
        });
        if (!navOk) {
            errors.push(`${tag} 总资产不守恒：官方=${sum.endingNav}，分项合计=${expectedEndingNav}`);
        }

        // 护栏 4：全量个股盈亏合计 + 逆回购净收益 + 季度结息 = 账户真实总收益
        const stockTotal = roundNumber(
            (sum.stockPerformance || []).reduce((acc, item) => acc + (Number(item.mtmTotal) || 0), 0),
            2
        );
        const attributedProfit = roundNumber(
            stockTotal +
            (meta.repoNetProfit || 0) +
            (meta.quarterlyInterest || 0) +
            (meta.unmatchedDividendTax || 0),
            2
        );
        const officialProfit = roundNumber((sum.endingNav || 0) - (sum.beginningNav || 0) - (nc.depositsWithdrawals || 0), 2);
        const attrDiff = roundNumber(attributedProfit - officialProfit, 2);
        const attrOk = Math.abs(attrDiff) <= DONGWU_TOLERANCE;
        checks.push({
            name: `${tag} 个股盈亏排行+息费归因守恒`,
            expected: officialProfit,
            actual: attributedProfit,
            diff: attrDiff,
            ok: attrOk
        });
        if (!attrOk) {
            errors.push(`${tag} 个股归因总盈亏(${attributedProfit}) 与官方总收益(${officialProfit}) 存在差额 ${attrDiff}`);
        }

        if ((meta.hkdAssets || 0) !== 0 || (meta.usdAssets || 0) !== 0) {
            warnings.push(`${tag} 存在非零港币/美元汇总资产（HKD=${meta.hkdAssets}, USD=${meta.usdAssets}），当前按人民币汇总口径核对`);
        }
        if ((sum.endingLiability || 0) !== 0) {
            warnings.push(`${tag} 存在负债余额 ${sum.endingLiability} 元，请核对信用负债`);
        }
    }

    // 多份东吴对账单区间重叠提示（支持全量导出覆盖旧区间）
    for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        const curr = sorted[i];
        const pStart = prev.period?.startDate;
        const pEnd = prev.period?.endDate;
        const cStart = curr.period?.startDate;
        const cEnd = curr.period?.endDate;
        if (cStart && pEnd && cStart <= pEnd) {
            const isSuperset = cStart <= pStart && cEnd >= pEnd;
            if (isSuperset) {
                warnings.push(`检测到全量区间 (${cStart}~${cEnd}) 完整覆盖旧账单 (${pStart}~${pEnd})，汇总时将自动去重保留全量账单`);
            } else {
                const overlapDays = daysBetweenDates(cStart, pEnd) + 1;
                warnings.push(`东吴账单存在 ${overlapDays} 天日期重叠 (${pStart}~${pEnd} vs ${cStart}~${cEnd})，流水条目将自动指纹去重`);
            }
        }
    }

    return {
        passed: errors.length === 0,
        checks,
        errors,
        warnings
    };
}
