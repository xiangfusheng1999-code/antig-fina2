/**
 * Sina API Plugin for Vite Development Server
 * 在本地开发环境代理新浪股票 API 请求
 */

import iconv from 'iconv-lite';

export function sinaApiPlugin() {
    return {
        name: 'sina-api-plugin',
        configureServer(server) {
            server.middlewares.use(async (req, res, next) => {
                const url = req.url || '';

                // 只处理 /api/sina/* 请求
                if (!url.startsWith('/api/sina/')) {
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
                    const path = urlObj.pathname.replace('/api/sina', '');

                    if (path === '/quote') {
                        const symbol = (urlObj.searchParams.get('symbol') || '').trim().toUpperCase();
                        if (!symbol) {
                            res.statusCode = 400;
                            res.setHeader('Content-Type', 'application/json');
                            res.end(JSON.stringify({ error: 'missing symbol' }));
                            return;
                        }

                        const sinaCode = buildSinaCode(symbol);
                        const apiUrl = `http://hq.sinajs.cn/list=${sinaCode}`;
                        const text = await fetchGbk(apiUrl);
                        const match = text.match(/hq_str_\w+="([^"]*)"/);

                        res.setHeader('Content-Type', 'application/json');
                        res.end(JSON.stringify({
                            dataStr: match && match[1] ? match[1] : null,
                            sinaCode
                        }));
                        return;
                    }

                    if (path === '/suggest') {
                        const query = (urlObj.searchParams.get('query') || '').trim();
                        if (!query) {
                            res.statusCode = 400;
                            res.setHeader('Content-Type', 'application/json');
                            res.end(JSON.stringify({ error: 'missing query' }));
                            return;
                        }

                        const apiUrl = `https://suggest3.sinajs.cn/suggest/type=11,12,13,14,15&key=${encodeURIComponent(query)}`;
                        const text = await fetchGbk(apiUrl);
                        const match = text.match(/="([^"]*)"/);

                        res.setHeader('Content-Type', 'application/json');
                        res.end(JSON.stringify({
                            raw: match && match[1] ? match[1] : ''
                        }));
                        return;
                    }

                    res.statusCode = 404;
                    res.setHeader('Content-Type', 'application/json');
                    res.end(JSON.stringify({ error: 'not found' }));

                } catch (error) {
                    console.error('Sina API proxy error:', error);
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

function buildSinaCode(symbol) {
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
        return `rt_hk${code.padStart(5, '0')}`;
    }
    const code = symbol.split('.')[0].toLowerCase();
    return `gb_${code}`;
}

async function fetchGbk(url) {
    const response = await fetch(url, {
        headers: {
            Referer: 'http://finance.sina.com.cn',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
    });

    if (!response.ok) {
        throw new Error(`Sina API error: ${response.status}`);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    return iconv.decode(buffer, 'gbk');
}
