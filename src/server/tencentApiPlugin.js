/**
 * Tencent API Plugin for Vite Development Server
 * 在本地开发环境代理腾讯股票 API 请求
 */

import iconv from 'iconv-lite';

export function tencentApiPlugin() {
    return {
        name: 'tencent-api-plugin',
        configureServer(server) {
            server.middlewares.use(async (req, res, next) => {
                const url = req.url || '';

                // 只处理 /api/tencent/* 请求
                if (!url.startsWith('/api/tencent/')) {
                    return next();
                }

                res.setHeader('Access-Control-Allow-Origin', '*');
                res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
                res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

                if (req.method === 'OPTIONS') {
                    res.statusCode = 204;
                    res.end('');
                    return;
                }

                try {
                    const urlObj = new URL(url, 'http://localhost');
                    const path = urlObj.pathname.replace('/api/tencent', '');

                    if (path === '/quote') {
                        const symbol = (urlObj.searchParams.get('symbol') || '').trim().toUpperCase();
                        if (!symbol) {
                            res.statusCode = 400;
                            res.setHeader('Content-Type', 'application/json');
                            res.end(JSON.stringify({ error: 'missing symbol' }));
                            return;
                        }

                        const tencentCode = buildTencentCode(symbol);
                        const apiUrl = `http://qt.gtimg.cn/q=${tencentCode}`;
                        const text = await fetchGbk(apiUrl);
                        
                        // Tencent returns: v_usAAPL="...";
                        // We extract the content inside quotes
                        const match = text.match(/v_\w+="([^"]*)"/);

                        res.setHeader('Content-Type', 'application/json');
                        res.end(JSON.stringify({
                            dataStr: match && match[1] ? match[1] : null,
                            tencentCode
                        }));
                        return;
                    }

                    /**
                     * @brief 代理腾讯 Smartbox 股票搜索联想接口（支持 A股/港股/美股）
                     * @details 与线上 Firebase Functions `/api/tencent/suggest` 保持一致，返回 GBK 转码后的原始响应文本
                     */
                    if (path === '/suggest') {
                        const query = (urlObj.searchParams.get('query') || '').trim();
                        if (!query) {
                            res.statusCode = 400;
                            res.setHeader('Content-Type', 'application/json');
                            res.end(JSON.stringify({ error: 'missing query' }));
                            return;
                        }

                        const apiUrl = `http://smartbox.gtimg.cn/s3/?t=all&q=${encodeURIComponent(query)}`;
                        const text = await fetchGbk(apiUrl);

                        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                        res.end(text);
                        return;
                    }

                    res.statusCode = 404;
                    res.setHeader('Content-Type', 'application/json');
                    res.end(JSON.stringify({ error: 'not found' }));

                } catch (error) {
                    console.error('Tencent API proxy error:', error);
                    res.statusCode = 500;
                    res.setHeader('Content-Type', 'application/json');
                    res.end(JSON.stringify({ error: 'upstream error' }));
                }
            });
        }
    };
}

function detectMarket(symbol) {
    if (!symbol) return '美股';
    if (/^\d{6}$/.test(symbol) || /^\d{6}\.(SS|SZ|SH|SHH|SHZ)$/.test(symbol)) return 'A股';
    if (/^\d{4,5}\.HK$/.test(symbol)) return '港股';
    return '美股';
}

function buildTencentCode(symbol) {
    const market = detectMarket(symbol);
    if (market === 'A股') {
        const code = symbol.split('.')[0];
        if (symbol.endsWith('.SH') || symbol.endsWith('.SS') || symbol.endsWith('.SHH') || code.startsWith('6')) {
            return `sh${code}`;
        }
        return `sz${code}`;
    }
    if (market === '港股') {
        const code = symbol.split('.')[0];
        // Tencent HK needs 'hk' prefix and usually 5 digits
        return `hk${code.padStart(5, '0')}`;
    }
    // US Stocks
    const code = symbol.split('.')[0].toUpperCase(); // Tencent uses uppercase for US? Let's check. 
    // Usually Tencent uses 'us' + uppercase symbol e.g., 'usAAPL'
    return `us${code}`; 
}

async function fetchGbk(url) {
    const response = await fetch(url, {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
    });

    if (!response.ok) {
        throw new Error(`Tencent API error: ${response.status}`);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    return iconv.decode(buffer, 'gbk');
}
