/**
 * @file ibkrApiPlugin.js
 * @brief Vite 本地开发服务器 IBKR Flex Web Service 代理插件
 * @details 代理 POST /api/ibkr/flex 请求，完成 SendRequest -> 轮询 GetStatement，规避浏览器 CORS 限制
 */

/**
 * @brief 读取 HTTP 请求体 JSON
 * @param {import('http').IncomingMessage} req 请求对象
 * @return {Promise<Object>} 解析后的 JSON 对象
 */
async function readJsonBody(req) {
    let raw = '';
    for await (const chunk of req) {
        raw += chunk;
    }
    if (!raw) return {};
    return JSON.parse(raw);
}

/**
 * @brief 从 IBKR Flex XML 响应中提取指定标签文本
 * @param {string} xml XML 字符串
 * @param {string} tagName 标签名
 * @return {string} 提取结果
 */
function extractTag(xml, tagName) {
    const match = String(xml || '').match(new RegExp(`<${tagName}>([^<]*)</${tagName}>`, 'i'));
    return match ? match[1].trim() : '';
}

/**
 * @brief 执行两步 IBKR Flex Web Service 拉取（SendRequest -> 轮询 GetStatement）
 * @details 依次兼容 ndcdyn 与 gdcdyn 端点，并在 403 时提供清晰中文诊断提示
 * @param {string} token Flex Web Service Token
 * @param {string} queryId Flex Query ID
 * @return {Promise<string>} 完整 Flex XML 报表文本
 */
export async function fetchIbkrFlexStatement(token, queryId) {
    const headers = {
        'User-Agent': 'Java/1.8.0_202',
        'Accept': 'application/xml, text/xml, */*'
    };
    const sendBases = [
        'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest',
        'https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest'
    ];

    let sendXml = null;
    let lastHttpStatus = null;

    for (const sendBase of sendBases) {
        const sendUrl = `${sendBase}?t=${encodeURIComponent(token)}&q=${encodeURIComponent(queryId)}&v=3`;
        const sendResp = await fetch(sendUrl, { headers });
        if (sendResp.ok) {
            sendXml = await sendResp.text();
            break;
        }
        lastHttpStatus = sendResp.status;
    }

    if (!sendXml) {
        if (lastHttpStatus === 403) {
            throw new Error('IBKR 返回 HTTP 403（可能为云端机房 IP 被 IBKR 防火墙拦截，或 IBKR 后台限制了 IP）。请确认 IBKR「自主网络服务配置」未填写限制 IP，或直接使用下方「导入 IBKR XML 文件」/本地 npm run dev 一键拉取。');
        }
        throw new Error(`IBKR SendRequest HTTP ${lastHttpStatus || 500}`);
    }

    const status = extractTag(sendXml, 'Status');
    if (status !== 'Success') {
        const errCode = extractTag(sendXml, 'ErrorCode');
        const errMsg = extractTag(sendXml, 'ErrorMessage') || 'IBKR 请求失败';
        throw new Error(`IBKR 错误 (${errCode || 'UNKNOWN'}): ${errMsg}`);
    }

    const referenceCode = extractTag(sendXml, 'ReferenceCode');
    const baseGetUrl = extractTag(sendXml, 'Url')
        || 'https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement';

    if (!referenceCode) {
        throw new Error('IBKR 未返回有效的 ReferenceCode');
    }

    const getUrl = `${baseGetUrl}?t=${encodeURIComponent(token)}&q=${encodeURIComponent(referenceCode)}&v=3`;

    // 报表可能处于生成队列中（ErrorCode 1019），最多轮询 4 次
    for (let attempt = 0; attempt < 4; attempt++) {
        await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 1500 : 2000));
        const getResp = await fetch(getUrl, { headers });
        if (!getResp.ok) {
            if (getResp.status === 403) {
                throw new Error('IBKR GetStatement 返回 HTTP 403，请使用下方「导入 IBKR XML 文件」。');
            }
            throw new Error(`IBKR GetStatement HTTP ${getResp.status}`);
        }
        const statementText = await getResp.text();
        const errCode = extractTag(statementText, 'ErrorCode');
        if (errCode === '1019' || /in progress/i.test(statementText)) {
            continue;
        }
        if (extractTag(statementText, 'Status') === 'Fail') {
            const msg = extractTag(statementText, 'ErrorMessage') || '获取报表失败';
            throw new Error(`IBKR GetStatement 错误 (${errCode}): ${msg}`);
        }
        return statementText;
    }

    throw new Error('IBKR 报表生成超时，请几秒后重试');
}

/**
 * @brief 创建 Vite IBKR Flex 代理插件
 * @return {import('vite').Plugin} Vite 插件对象
 */
export function ibkrApiPlugin() {
    return {
        name: 'ibkr-api-plugin',
        configureServer(server) {
            server.middlewares.use(async (req, res, next) => {
                const url = req.url || '';
                if (!url.startsWith('/api/ibkr/')) {
                    return next();
                }

                res.setHeader('Access-Control-Allow-Origin', '*');
                res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
                res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

                if (req.method === 'OPTIONS') {
                    res.statusCode = 204;
                    res.end('');
                    return;
                }

                try {
                    const urlObj = new URL(url, 'http://localhost');
                    const path = urlObj.pathname.replace('/api/ibkr', '');

                    if (path === '/flex' && req.method === 'POST') {
                        const body = await readJsonBody(req);
                        const token = String(body?.token || '').trim();
                        const queryId = String(body?.queryId || '').trim();

                        if (!token || !queryId) {
                            res.statusCode = 400;
                            res.setHeader('Content-Type', 'application/json');
                            res.end(JSON.stringify({ error: '请填写完整的 Flex Token 和 Query ID' }));
                            return;
                        }

                        const xml = await fetchIbkrFlexStatement(token, queryId);
                        res.setHeader('Content-Type', 'application/json');
                        res.end(JSON.stringify({ xml }));
                        return;
                    }

                    res.statusCode = 404;
                    res.setHeader('Content-Type', 'application/json');
                    res.end(JSON.stringify({ error: 'not found' }));
                } catch (error) {
                    console.error('IBKR proxy error:', error.message);
                    res.statusCode = 400;
                    res.setHeader('Content-Type', 'application/json');
                    res.end(JSON.stringify({ error: error.message || 'IBKR 请求失败' }));
                }
            });
        }
    };
}
