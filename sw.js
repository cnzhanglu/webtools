/**
 * 工具箱 Service Worker — 离线缓存（仅 HTTPS / HTTP 环境生效，file:// 不注册）
 *
 * 生命周期：
 *   install  → precacheAll 逐项 fetch（cache: reload）写入 PRECACHE_URLS
 *   activate → 删除旧版本 CACHE_NAME 以外的缓存
 *   fetch    → /api/* 仅网络；导航缓存优先；sw.js 网络优先；其余静态缓存优先并后台更新
 *   message  → 响应页面查询，返回当前 CACHE_VERSION
 *
 * 注意：Cloudflare 会将 /xxx/index.html 307 重定向到 /xxx/，
 * 因此预缓存须使用带尾斜杠的目录 URL，不可用 index.html 路径。
 *
 * 新增工具时请将对应静态资源追加到 PRECACHE_URLS，并递增 CACHE_VERSION。
 */
var CACHE_VERSION = 'webtools-v65';
var CACHE_NAME = CACHE_VERSION;

var PRECACHE_URLS = [
  './',
  './manifest.webmanifest',
  './shared/css/common.css',
  './shared/js/utils.js',
  './shared/js/xlsx.js',
  './shared/js/ipcidr.js',
  './shared/js/tools-registry.js',
  './shared/js/pwa.js',
  './shared/vendor/ag-grid/ag-grid-community.min.noStyle.js',
  './shared/vendor/ag-grid/ag-grid.css',
  './shared/vendor/ag-grid/ag-theme-alpine.css',
  './shared/vendor/vis-network/vis-network.min.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './tools/net-policy/',
  './tools/net-policy/css/tool.css',
  './tools/net-policy/js/ip.js',
  './tools/net-policy/js/process.js',
  './tools/net-policy/js/app.js',
  './tools/subnet-calc/',
  './tools/subnet-calc/css/tool.css',
  './tools/subnet-calc/js/ip.js',
  './tools/subnet-calc/js/calc.js',
  './tools/subnet-calc/js/app.js',
  './tools/gslb-json-export/',
  './tools/gslb-json-export/css/tool.css',
  './tools/gslb-json-export/js/fields.js',
  './tools/gslb-json-export/js/process.js',
  './tools/gslb-json-export/js/commands.js',
  './tools/gslb-json-export/js/graph.js',
  './tools/gslb-json-export/js/transfer.js',
  './tools/gslb-json-export/js/app.js',
  './tools/excel2json/',
  './tools/excel2json/css/tool.css',
  './tools/excel2json/js/validate.js',
  './tools/excel2json/js/process.js',
  './tools/excel2json/js/gslb-lookup.js',
  './tools/excel2json/js/dns-lookup.js',
  './tools/excel2json/js/emergency-cmd.js',
  './tools/excel2json/js/app.js',
  './shared/js/xlsx-read.js',
  './tools/f5-gtm-export/',
  './tools/f5-gtm-export/css/tool.css',
  './tools/f5-gtm-export/js/fields.js',
  './tools/f5-gtm-export/js/parser.js',
  './tools/f5-gtm-export/js/transfer.js',
  './tools/f5-gtm-export/js/app.js',
  './tools/gslb-json-compare/',
  './tools/gslb-json-compare/css/tool.css',
  './tools/gslb-json-compare/js/fields.js',
  './tools/gslb-json-compare/js/process.js',
  './tools/gslb-json-compare/js/app.js',
  './shared/js/csv.js',
  './tools/zdns-f5-compare/',
  './tools/zdns-f5-compare/css/tool.css',
  './tools/zdns-f5-compare/js/rules.js',
  './tools/zdns-f5-compare/js/adapters.js',
  './tools/f5-gtm-export/js/parser.js',
  './tools/zdns-f5-compare/js/process.js',
  './tools/zdns-f5-compare/js/app.js',
  './tools/zdns-f5-compare/rules/generic-strict.json',
  './tools/zdns-f5-compare/rules/project-template.json',
  './tools/cidr-vs/',
  './tools/cidr-vs/css/tool.css',
  './tools/cidr-vs/js/process.js',
  './tools/cidr-vs/js/excel-lookup.js',
  './tools/cidr-vs/js/app.js',
  './tools/net-summary/',
  './tools/net-summary/css/tool.css',
  './tools/net-summary/js/process.js',
  './tools/net-summary/js/app.js',
  './tools/dynamic-routing/',
  './tools/dynamic-routing/css/tool.css',
  './tools/dynamic-routing/js/process.js',
  './tools/dynamic-routing/js/app.js',
  './tools/base64-tool/',
  './tools/base64-tool/css/tool.css',
  './tools/base64-tool/js/app.js',
  './tools/punycode-tool/',
  './tools/punycode-tool/css/tool.css',
  './tools/punycode-tool/js/punycode.js',
  './tools/punycode-tool/js/app.js',
  './tools/dns-zone-summary/',
  './tools/dns-zone-summary/css/tool.css',
  './tools/dns-zone-summary/js/process.js',
  './tools/dns-zone-summary/js/app.js',
  './tools/url-codec/',
  './tools/url-codec/css/tool.css',
  './tools/url-codec/js/app.js',
  './tools/iptables-gen/',
  './tools/iptables-gen/css/tool.css',
  './tools/iptables-gen/js/template.js',
  './tools/iptables-gen/js/validate.js',
  './tools/iptables-gen/js/generate.js',
  './tools/iptables-gen/js/parse.js',
  './tools/iptables-gen/js/store.js',
  './tools/iptables-gen/js/app.js',
  './tools/text-join/',
  './tools/text-join/css/tool.css',
  './tools/text-join/js/process.js',
  './tools/text-join/js/templates.js',
  './tools/text-join/js/app.js',
];

/** 是否为 API 请求（不走缓存，避免陈旧 health 等） */
function isApiRequest(url) {
  var path = new URL(url).pathname;
  return path === '/api' || path.indexOf('/api/') === 0;
}

/** 是否为 Service Worker 脚本自身 */
function isSwScript(url) {
  var path = new URL(url).pathname;
  return path === '/sw.js' || path.endsWith('/sw.js');
}

/** 逐项预缓存：强制网络拉取，避免旧 SW 缓存污染新版本 */
function precacheAll(cache, urls) {
  return Promise.all(urls.map(function (url) {
    return fetch(url, { cache: 'reload' }).then(function (response) {
      if (response && response.ok) {
        return cache.put(url, response);
      }
    }).catch(function () {
      /* 单个资源失败不影响整体安装 */
    });
  }));
}

/** 离线导航回退：依次尝试目录 URL、尾斜杠变体、站点根 */
function matchNavigateFallback(request) {
  var url = new URL(request.url);
  var path = url.pathname;
  var tries = [request];

  if (path.endsWith('/index.html')) {
    tries.push(path.slice(0, -'index.html'.length));
  }
  if (!path.endsWith('/')) {
    tries.push(path + '/');
  }
  tries.push('./');

  var i = 0;
  function next() {
    if (i >= tries.length) return undefined;
    var target = tries[i++];
    var req = typeof target === 'string'
      ? new Request(new URL(target, url.origin).toString())
      : target;
    return caches.match(req).then(function (hit) {
      return hit || next();
    });
  }
  return next();
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return precacheAll(cache, PRECACHE_URLS);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== CACHE_NAME) return caches.delete(key);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('message', function (event) {
  if (!event.data || event.data.type !== 'GET_VERSION') return;
  if (event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: CACHE_VERSION });
  }
});

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;

  var reqUrl = event.request.url;

  /* API：仅走网络，不读写 Cache Storage */
  if (isApiRequest(reqUrl)) {
    event.respondWith(fetch(event.request));
    return;
  }

  /* sw.js：网络优先，确保及时更新 */
  if (isSwScript(reqUrl)) {
    event.respondWith(
      fetch(event.request, { cache: 'reload' }).catch(function () {
        return caches.match(event.request);
      })
    );
    return;
  }

  /* 页面导航：优先使用预缓存，避免已安装应用启动时等待网络 */
  if (event.request.mode === 'navigate') {
    event.respondWith(
      matchNavigateFallback(event.request).then(function (cached) {
        return cached || fetch(event.request);
      })
    );
    return;
  }

  /* 静态资源：缓存优先，同时后台更新 */
  event.respondWith(
    caches.match(event.request).then(function (cached) {
      var networkFetch = fetch(event.request).then(function (response) {
        if (response && response.ok && response.type === 'basic') {
          var copy = response.clone();
          caches.open(CACHE_NAME).then(function (cache) {
            cache.put(event.request, copy);
          });
        }
        return response;
      }).catch(function () {
        return cached;
      });

      return cached || networkFetch;
    })
  );
});
