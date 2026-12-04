import { defineConfig } from 'vite';
import { sinaApiPlugin } from './src/server/sinaApiPlugin.js';
import { tencentApiPlugin } from './src/server/tencentApiPlugin.js';
import { ibkrApiPlugin } from './src/server/ibkrApiPlugin.js';

export default defineConfig({
    plugins: [sinaApiPlugin(), tencentApiPlugin(), ibkrApiPlugin()],
    server: {
        proxy: {
            '/mcp-proxy': {
                target: 'https://mcp.alphavantage.co/mcp',
                changeOrigin: true,
                rewrite: (path) => path.replace(/^\/mcp-proxy/, ''),
                configure: (proxy, options) => {
                    proxy.on('error', (err, _req, _res) => {
                        console.log('proxy error', err);
                    });
                    proxy.on('proxyReq', (proxyReq, req, _res) => {
                        console.log('Sending Request to the Target:', req.method, req.url);
                    });
                    proxy.on('proxyRes', (proxyRes, req, _res) => {
                        console.log('Received Response from the Target:', proxyRes.statusCode, req.url);
                    });
                },
            },
            '/av-api': {
                target: 'https://www.alphavantage.co/query',
                changeOrigin: true,
                rewrite: (path) => path.replace(/^\/av-api/, ''),
            },
            '/sina-api': {
                target: 'http://hq.sinajs.cn',
                changeOrigin: true,
                rewrite: (path) => path.replace(/^\/sina-api/, ''),
                headers: {
                    referer: 'http://finance.sina.com.cn'
                }
            }
        }
    }
});
