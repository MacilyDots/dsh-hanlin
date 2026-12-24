/* Standalone host shim: mounts the unmodified 0.4.10 client.js and owns lifecycle UX. */
(function () {
  'use strict'
  try { window.history.replaceState(null, '', '/') } catch (_) {}
  var banner = document.getElementById('hanlin-connection')
  var fatal = document.getElementById('hanlin-fatal')
  var extractRunning = false
  function status(text, bad) {
    if (!banner) return
    banner.textContent = text || ''
    banner.hidden = !text
    banner.setAttribute('data-state', bad ? 'bad' : 'ok')
  }
  function fail(err) {
    if (fatal) {
      fatal.hidden = false
      fatal.textContent = '独立审阅台挂载失败：' + (err && err.message ? err.message : String(err))
    }
    status('界面初始化失败，请关闭窗口后重新打开。', true)
  }
  var React = window.React
  var ReactDOM = window.ReactDOM
  if (!React || !ReactDOM || typeof ReactDOM.createRoot !== 'function') {
    fail(new Error('本地 React 运行时未加载'))
    return
  }
  var style = document.createElement('style')
  style.textContent = '.hl-wrap{padding-bottom:36px!important} #hanlin-connection{position:fixed;z-index:2147483647;right:16px;bottom:16px;padding:8px 12px;border-radius:8px;background:#176f54;color:#fff;font:13px "Segoe UI","Microsoft YaHei UI",sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.2)} #hanlin-connection[data-state="bad"]{background:#9b2c20} #hanlin-fatal{margin:24px;padding:16px;border:1px solid #c53030;background:#fff5f5;color:#742a2a;font:14px "Segoe UI","Microsoft YaHei UI",sans-serif}'
  document.head.appendChild(style)

  var sse = null
  function connectEvents() {
    if (typeof window.EventSource !== 'function') return
    try { if (sse) sse.close() } catch (_) {}
    sse = new window.EventSource('/api/events', { withCredentials: true })
    sse.onopen = function () { status('', false) }
    sse.onerror = function () { status('审阅台连接中断，正在重连…', true) }
  }
  connectEvents()
  window.addEventListener('pageshow', function (event) {
    if (event && event.persisted) connectEvents()
  })

  async function pollExtract() {
    try {
      var res = await window.fetch('/api/dsh-hanlin/extract-sync/status', { credentials: 'same-origin', cache: 'no-store' })
      if (!res.ok) return
      var data = await res.json()
      extractRunning = data && data.ok === true && data.job && data.job.status === 'running'
    } catch (_) {}
  }
  pollExtract()
  window.setInterval(pollExtract, 2000)
  window.addEventListener('beforeunload', function (event) {
    if (!extractRunning) return
    event.preventDefault()
    event.returnValue = ''
  })

  function mount(mod) {
    if (!mod || typeof mod.apply !== 'function') throw new Error('原版 client.js 未导出可应用模块')
    var view = null
    var disposers = []
    var ctx = {
      effect: function (fn) {
        var dispose = fn()
        if (typeof dispose === 'function') disposers.push(dispose)
      },
      slots: {
        inject: function (_name, cb) { return cb() },
        register: function (_meta, component) { view = component; return function () {} },
      },
    }
    mod.apply(ctx)
    if (typeof view !== 'function') throw new Error('未捕获 HanlinView 组件')
    var root = document.getElementById('root')
    if (!root) throw new Error('缺少 #root 挂载点')
    ReactDOM.createRoot(root).render(React.createElement(view))
    window.__hanlinStandalone = {
      mounted: true,
      dispose: function () { while (disposers.length) { try { disposers.pop()() } catch (_) {} } },
    }
  }

  window.__ModuleLoader__ = {
    load: function (spec) {
      try {
        if (!spec || typeof spec.factory !== 'function') throw new Error('模块描述非法')
        var mod = spec.factory(function (name) {
          if (name === 'react') return React
          if (name === 'react-dom') return ReactDOM
          throw new Error('独立模式不支持模块：' + name)
        })
        mount(mod)
      } catch (err) { fail(err) }
    },
  }
})()
