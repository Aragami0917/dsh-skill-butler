(function () {
  'use strict';

  const loader = window.__ModuleLoader__;
  if (!loader || typeof loader.load !== 'function') return;

  const PANEL_ID = 'dsh-skill-butler';
  const STATE_URL = '/dsh-skill-butler/state';
  const API_URL = '/dsh-skill-butler/api';
  const STYLE_ID = 'dsh-skill-butler-styles';

  loader.load({
    id: 'dsh-skill-butler',
    factory(require) {
      const React = require('react');
      const h = React.createElement;
      const { useEffect, useRef, useState, useMemo } = React;

      // ------------------------------------------------------------ icon set
      const ICONS = {
        refresh: [['path', { d: 'M20 11a8 8 0 0 0-14.8-3.2L4 9.5' }], ['path', { d: 'M4 4v5.5h5.5' }], ['path', { d: 'M4 13a8 8 0 0 0 14.8 3.2L20 14.5' }], ['path', { d: 'M20 20v-5.5h-5.5' }]],
        spark: [['path', { d: 'M12 2.8 14 8.2l5.4 2-5.4 2-2 5.4-2-5.4-5.4-2 5.4-2 2-5.4Z' }], ['path', { d: 'M19 16.5v3M17.5 18h3' }]],
        search: [['circle', { cx: 11, cy: 11, r: 7 }], ['path', { d: 'm20 20-3.6-3.6' }]],
        package: [['path', { d: 'M21 8.2 12 3 3 8.2v7.6L12 21l9-5.2V8.2Z' }], ['path', { d: 'm3.3 8.3 8.7 5 8.7-5M12 13.3V21' }]],
        arrow: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 16V8M8.5 11.5 12 8l3.5 3.5' }]],
        cpu: [['rect', { x: 4, y: 4, width: 16, height: 16, rx: 4 }], ['path', { d: 'M9 9h6v6H9zM9 1.8V4M15 1.8V4M9 20v2.2M15 20v2.2M20 9h2.2M20 15h2.2M1.8 9H4M1.8 15H4' }]],
        clock: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7v5l3.3 2' }]],
        shield: [['path', { d: 'M12 22s8-3.8 8-10V5l-8-3-8 3v7c0 6.2 8 10 8 10Z' }], ['path', { d: 'm8.5 12 2.4 2.4 4.6-4.8' }]],
        check: [['path', { d: 'm5 12.5 4.4 4.4L19 7' }]],
        checkCircle: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'm8 12.2 2.7 2.7 5.3-5.6' }]],
        alert: [['path', { d: 'M10.3 3.7 2.4 17.3A2 2 0 0 0 4.1 20h15.8a2 2 0 0 0 1.7-2.7L13.7 3.7a2 2 0 0 0-3.4 0Z' }], ['path', { d: 'M12 9v4.5M12 17h.01' }]],
        info: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 11v5M12 8h.01' }]],
        git: [['circle', { cx: 6, cy: 5, r: 2 }], ['circle', { cx: 6, cy: 19, r: 2 }], ['circle', { cx: 18, cy: 7, r: 2 }], ['path', { d: 'M6 7v10M18 9c0 4-12 2-12 6' }]],
        x: [['path', { d: 'm6 6 12 12M18 6 6 18' }]],
        pulse: [['path', { d: 'M2 12h4l2.5-7 4.3 14 2.8-9 1.8 2H22' }]],
        bolt: [['path', { d: 'm13 2-8 12h6l-1 8 8-12h-6l1-8Z' }]],
        terminal: [['path', { d: 'm5 7 5 5-5 5M12 17h7' }]],
      };
      function Icon({ name, size = 18, strokeWidth = 1.8, ...rest }) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, ...rest,
        }, (ICONS[name] || []).map(([tag, attrs], index) => h(tag, { key: index, ...attrs })));
      }

      function BrandMark({ size = 32 }) {
        return h('svg', { width: size, height: size, viewBox: '0 0 40 40', fill: 'none', 'aria-hidden': true },
          h('rect', { x: 6, y: 9, width: 25, height: 25, rx: 8, fill: 'rgba(255,255,255,.16)', stroke: 'rgba(255,255,255,.72)', strokeWidth: 1.6 }),
          h('path', { d: 'm12.2 20.4 7-4 7 4v7.2l-7 4-7-4v-7.2Z', stroke: '#fff', strokeWidth: 2, strokeLinejoin: 'round' }),
          h('path', { d: 'm12.4 20.5 6.8 3.9 6.8-3.9M19.2 24.4v7', stroke: '#fff', strokeWidth: 2, strokeLinejoin: 'round' }),
          h('path', { d: 'm30 3.5 1.4 3.8 3.9 1.4-3.9 1.4L30 13.9l-1.4-3.8-3.9-1.4 3.9-1.4L30 3.5Z', fill: '#ffe6c9' })
        );
      }

      // --------------------------------------------------------- presentation
      const STATUS = {
        current: { cls: 'current', label: '已是最新' },
        available: { cls: 'available', label: '可更新' },
        unchecked: { cls: 'unchecked', label: '待检查' },
        blocked: { cls: 'blocked', label: '待处理' },
        dirty: { cls: 'blocked', label: '有本地修改' },
        error: { cls: 'blocked', label: '检查失败' },
        missing: { cls: 'unchecked', label: '未安装' },
        local: { cls: 'unchecked', label: '仅本地' },
        working: { cls: 'working', label: '处理中' },
      };
      const RUNTIME = {
        ready: { cls: 'ready', label: null },
        missing: { cls: 'warn', label: '缺少运行依赖' },
        stale: { cls: 'warn', label: '依赖待同步' },
        'interpreter-missing': { cls: 'warn', label: '缺少 Bun 运行时' },
        unmanaged: { cls: 'warn', label: null },
      };
      const JOB_NAME = { check: '版本检查', update: '一键更新' };
      const JOB_STATUS = { success: '已完成', partial: '部分完成', error: '未完成', cancelled: '已取消' };

      function shortRev(value) {
        return typeof value === 'string' && value.length > 7 ? value.slice(0, 7) : (value || '—');
      }
      function clock(iso, withSeconds = false) {
        if (!iso) return '—';
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return '—';
        return new Intl.DateTimeFormat('zh-CN', {
          hour: '2-digit', minute: '2-digit', ...(withSeconds ? { second: '2-digit' } : {}), hour12: false,
        }).format(date);
      }
      function day(iso) {
        if (!iso) return '';
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return '';
        return new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' }).format(date);
      }
      function timeOf(seconds) {
        return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      }

      // -------------------------------------------------------------- styles
      const CSS = `
.skb-panel{--skb-brand:#e85f2c;--skb-brand-hi:#fa8b50;--skb-brand-soft:rgba(238,103,52,.11);--skb-text:var(--dsw-alias-label-primary,#25231f);--skb-muted:var(--dsw-alias-label-secondary,#746f67);--skb-bg:var(--dsw-alias-bg-base,#f6f3ee);--skb-layer:var(--dsw-alias-bg-layer-1,#fffdf9);--skb-layer2:var(--dsw-alias-bg-layer-2,#f3eee7);--skb-border:var(--dsw-alias-border-l2,#e9e1d7);--skb-border-soft:var(--dsw-alias-border-l1,#eee8df);--skb-green:#16835c;--skb-red:#c4493e;position:relative;height:100%;min-height:0;width:100%;box-sizing:border-box;overflow-x:hidden;overflow-y:auto;color:var(--skb-text);background-color:var(--skb-bg);background-image:radial-gradient(900px 400px at 92% -8%,rgba(250,147,91,.14),transparent 68%),radial-gradient(720px 380px at -5% 24%,rgba(61,157,159,.075),transparent 72%);font-family:"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","PingFang SC",sans-serif;font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;text-align:left}
.skb-panel *{box-sizing:border-box}.skb-panel button,.skb-panel input{font:inherit}.skb-panel button{cursor:pointer}.skb-panel button:disabled{cursor:not-allowed;opacity:.55}.skb-panel button:focus-visible,.skb-panel input:focus-visible{outline:2px solid var(--skb-brand);outline-offset:2px}
.skb-shell{width:100%;max-width:1460px;margin:0 auto;padding:34px clamp(18px,3.3vw,46px) 44px}
.skb-hero{display:flex;align-items:center;justify-content:space-between;gap:24px;flex-wrap:wrap;margin-bottom:26px}
.skb-identity{display:flex;align-items:center;gap:17px;min-width:0}
.skb-mark{width:62px;height:62px;flex:none;border-radius:20px;display:grid;place-items:center;color:#fff;background:linear-gradient(145deg,#ff9a5c 0%,#ec6937 48%,#d74d23 100%);box-shadow:0 14px 28px -12px rgba(211,80,32,.58),inset 0 1px 0 rgba(255,255,255,.35);position:relative}
.skb-mark::after{content:"";position:absolute;inset:0;border-radius:inherit;background:linear-gradient(160deg,rgba(255,255,255,.2),transparent 45%);pointer-events:none}
.skb-kicker{display:flex;align-items:center;gap:8px;font-size:10.5px;font-weight:700;letter-spacing:1.8px;color:var(--skb-brand);line-height:1.2;margin-bottom:5px;text-transform:uppercase}
.skb-kicker .local{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:99px;background:var(--skb-brand-soft);letter-spacing:.3px;font-size:10px;margin-left:4px}
.skb-title{margin:0;font-size:clamp(29px,3vw,38px);line-height:1.22;font-weight:780;letter-spacing:-1.1px;color:var(--skb-text)}
.skb-sub{margin:4px 0 0;font-size:13px;color:var(--skb-muted);letter-spacing:.15px}
.skb-hero-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.skb-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:42px;padding:0 15px;border-radius:12px;border:1px solid var(--skb-border);background:var(--skb-layer);color:var(--skb-text);font-size:13px;font-weight:650;white-space:nowrap;transition:transform .18s ease,background .18s ease,border-color .18s ease,box-shadow .18s ease;box-shadow:0 2px 5px rgba(50,32,18,.035)}
.skb-btn:hover:not(:disabled){transform:translateY(-1px);border-color:color-mix(in srgb,var(--skb-brand) 34%,var(--skb-border));background:var(--skb-layer2)}
.skb-btn-primary{color:#fff;border-color:transparent;background:linear-gradient(135deg,#fb8248 0%,#e95c29 55%,#de4d20 100%);box-shadow:0 10px 22px -10px rgba(221,83,35,.68),inset 0 1px 0 rgba(255,255,255,.25)}
.skb-btn-primary:hover:not(:disabled){background:linear-gradient(135deg,#ff8e55 0%,#ef6431 55%,#e35224 100%);border-color:transparent;box-shadow:0 13px 24px -11px rgba(221,83,35,.78)}
.skb-btn .count{display:inline-grid;place-items:center;min-width:20px;height:20px;padding:0 5px;border-radius:7px;background:rgba(255,255,255,.23);font-size:11px;font-weight:750;line-height:1}
.skb-btn-small{height:30px;padding:0 10px;border-radius:9px;font-size:11.5px;gap:5px}
.skb-btn-spark{height:31px;padding:0 11px;border-radius:9px;border:0;color:#fff;background:linear-gradient(135deg,#f1793c,#e45424);font-size:11.5px;font-weight:700;box-shadow:0 5px 12px -6px rgba(223,84,36,.55)}
.skb-btn-spark:hover:not(:disabled){filter:brightness(1.06)}
.skb-btn-quiet{height:28px;padding:0 8px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--skb-muted);font-size:11.5px;font-weight:600;gap:4px}
.skb-btn-quiet:hover:not(:disabled){background:var(--skb-layer2);color:var(--skb-text);border-color:var(--skb-border-soft)}
.skb-rotate{animation:skb-spin .9s linear infinite}
.skb-spin-ring{width:14px;height:14px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:skb-spin .75s linear infinite;display:inline-block;flex:none}
.skb-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px;margin-bottom:28px}
.skb-stat{position:relative;display:flex;align-items:center;gap:12px;min-width:0;padding:15px 16px;border-radius:17px;border:1px solid var(--skb-border-soft);background:var(--skb-layer);box-shadow:0 3px 14px -10px rgba(77,48,22,.18);overflow:hidden}
.skb-stat::after{content:"";position:absolute;right:-18px;top:-24px;width:76px;height:76px;border-radius:50%;background:currentColor;opacity:.055;pointer-events:none}
.skb-stat-icon{width:39px;height:39px;flex:none;border-radius:12px;display:grid;place-items:center;background:color-mix(in srgb,currentColor 11%,transparent)}
.skb-stat.orange{color:var(--skb-brand)}.skb-stat.amber{color:#d98916}.skb-stat.green{color:#188762}.skb-stat.slate{color:#52748b}
.skb-stat-copy{min-width:0;display:flex;flex-direction:column}.skb-stat-label{font-size:11.5px;color:var(--skb-muted);font-weight:550;white-space:nowrap}
.skb-stat-value{font-size:22px;line-height:1.28;font-weight:760;color:var(--skb-text);letter-spacing:-.4px;font-variant-numeric:tabular-nums;white-space:nowrap}.skb-stat-value small{font-size:12px;font-weight:550;color:var(--skb-muted);letter-spacing:0;margin-left:2px}
.skb-stat-note{font-size:10.5px;color:var(--skb-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.skb-layout{display:grid;grid-template-columns:minmax(0,1fr) 304px;gap:22px;align-items:start}
.skb-main{min-width:0}.skb-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.skb-heading{display:flex;align-items:baseline;gap:9px;min-width:0}.skb-heading h2{margin:0;font-size:17px;font-weight:740;letter-spacing:-.15px}.skb-heading span{font-size:11.5px;color:var(--skb-muted);white-space:nowrap}
.skb-tools{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.skb-tabs{display:inline-flex;gap:2px;padding:3px;border-radius:11px;background:var(--skb-layer2);border:1px solid var(--skb-border-soft)}
.skb-tab{display:inline-flex;align-items:center;gap:5px;border:1px solid transparent;background:transparent;color:var(--skb-muted);border-radius:8px;padding:5px 10px;font-size:11.5px;font-weight:600;white-space:nowrap;transition:all .16s}
.skb-tab em{font-style:normal;font-size:10px;opacity:.72;font-variant-numeric:tabular-nums}
.skb-tab.on{background:var(--skb-layer);border-color:var(--skb-border-soft);color:var(--skb-text);box-shadow:0 1px 3px rgba(56,38,22,.08)}
.skb-tab.on.hot{color:#c3511f}.skb-tab:hover:not(.on){color:var(--skb-text)}
.skb-search{position:relative;display:flex;align-items:center}.skb-search svg{position:absolute;left:10px;color:var(--skb-muted);pointer-events:none}
.skb-search input{height:35px;width:172px;border-radius:10px;border:1px solid var(--skb-border);background:var(--skb-layer);color:var(--skb-text);padding:0 10px 0 31px;font-size:12px;transition:border-color .15s,box-shadow .15s;box-shadow:0 1px 2px rgba(50,32,18,.03)}
.skb-search input::placeholder{color:var(--skb-muted);opacity:.78}.skb-search input:focus{border-color:color-mix(in srgb,var(--skb-brand) 46%,var(--skb-border));box-shadow:0 0 0 3px rgba(232,95,44,.08);outline:none}
.skb-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:14px;align-items:stretch}
.skb-card{--skb-accent:#e85f2c;--skb-accent-ink:#c44a19;position:relative;display:flex;flex-direction:column;min-width:0;padding:19px 19px 13px;border-radius:20px;border:1px solid var(--skb-border-soft);background:var(--skb-layer);background-image:radial-gradient(240px 130px at 100% 0%,color-mix(in srgb,var(--skb-accent) 8%,transparent),transparent 74%);box-shadow:0 1px 2px rgba(50,35,22,.03),0 8px 25px -22px rgba(64,41,23,.28);overflow:hidden;isolation:isolate;transition:transform .22s ease,border-color .22s ease,box-shadow .22s ease}
.skb-card::before{content:"";position:absolute;top:0;left:22px;right:22px;height:2px;border-radius:0 0 4px 4px;background:linear-gradient(90deg,var(--skb-accent),color-mix(in srgb,var(--skb-accent) 25%,transparent) 55%,transparent);opacity:.75}
.skb-card:hover{transform:translateY(-2px);border-color:color-mix(in srgb,var(--skb-accent) 24%,var(--skb-border));box-shadow:0 3px 4px rgba(50,35,22,.03),0 16px 32px -23px color-mix(in srgb,var(--skb-accent) 40%,rgba(64,41,23,.35))}
.skb-card.skb-working{border-color:color-mix(in srgb,var(--skb-accent) 46%,var(--skb-border));box-shadow:0 0 0 3px color-mix(in srgb,var(--skb-accent) 10%,transparent)}
.skb-card.skb-working::after{content:"";position:absolute;bottom:0;left:0;height:2px;width:42%;background:linear-gradient(90deg,transparent,var(--skb-accent),transparent);animation:skb-scan 1.25s ease-in-out infinite;pointer-events:none}
.skb-card-head{display:flex;align-items:flex-start;gap:11px}
.skb-avatar{width:45px;height:47px;flex:none;border-radius:14px;display:grid;place-items:center;color:#fff;background:linear-gradient(145deg,color-mix(in srgb,var(--skb-accent) 78%,white) 0%,var(--skb-accent) 58%,color-mix(in srgb,var(--skb-accent) 82%,black) 100%);box-shadow:0 8px 16px -8px color-mix(in srgb,var(--skb-accent) 72%,transparent),inset 0 1px 0 rgba(255,255,255,.28);font-weight:800;font-size:17px;line-height:1;letter-spacing:-.5px;position:relative;overflow:hidden}
.skb-avatar::after{content:"";position:absolute;width:34px;height:34px;border-radius:50%;right:-14px;top:-16px;background:rgba(255,255,255,.15)}
.skb-avatar span{position:relative;z-index:1}
.skb-card-titles{flex:1;min-width:0;padding-top:0}
.skb-card-titles h3{margin:0;font-size:16.5px;line-height:1.3;font-weight:740;letter-spacing:-.2px;color:var(--skb-text);overflow-wrap:anywhere}
.skb-tagline{margin:2px 0 0;font-size:11.5px;color:var(--skb-muted);line-height:1.5;overflow-wrap:anywhere}
.skb-pill{display:inline-flex;align-items:center;gap:4px;flex:none;border-radius:999px;padding:4px 8px;font-size:10.5px;line-height:1.25;font-weight:650;white-space:nowrap;color:var(--skb-muted);background:var(--skb-layer2);margin-top:1px}
.skb-pill.current{color:var(--dsw-alias-state-success-primary,#177c59);background:color-mix(in srgb,currentColor 10%,transparent)}
.skb-pill.available{color:var(--dsw-alias-state-warning-primary,#b95516);background:rgba(238,112,46,.12)}
.skb-pill.working{color:var(--dsw-alias-brand-primary,#2970c9);background:color-mix(in srgb,currentColor 10%,transparent)}
.skb-pill.blocked{color:var(--dsw-alias-state-error-primary,#b8493f);background:color-mix(in srgb,currentColor 9%,transparent)}
.skb-pill i{width:5px;height:5px;border-radius:50%;background:currentColor;display:block;opacity:.9}
.skb-pill.available i{animation:skb-beat 1.9s ease-in-out infinite}
.skb-desc{margin:12px 0 10px;font-size:12.5px;line-height:1.68;color:var(--skb-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:42px}
.skb-tags{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:13px}
.skb-tags span{font-size:10px;line-height:1.4;padding:2px 7px;border-radius:6px;background:var(--skb-layer2);color:var(--skb-muted);font-weight:550;border:1px solid transparent}
.skb-callout{display:flex;align-items:center;gap:8px;padding:8px 9px;margin-bottom:11px;border-radius:12px;background:linear-gradient(135deg,rgba(246,138,72,.135),rgba(233,92,40,.055));border:1px solid rgba(231,106,52,.22);color:#8e491e}
.skb-callout-icon{width:27px;height:27px;flex:none;border-radius:9px;display:grid;place-items:center;background:rgba(236,104,48,.13);color:#d65b24}
.skb-callout-copy{flex:1;min-width:0;display:flex;flex-direction:column}.skb-callout-copy strong{font-size:11.5px;line-height:1.4;font-weight:700;color:var(--skb-text)}.skb-callout-copy span{font-size:10px;line-height:1.4;color:var(--skb-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.skb-callout.warn{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c4493e) 7%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c4493e) 20%,transparent);color:var(--dsw-alias-state-error-primary,#b7473d)}
.skb-callout.warn .skb-callout-icon{background:color-mix(in srgb,currentColor 11%,transparent);color:inherit}.skb-callout.warn .skb-callout-copy strong{color:inherit;font-weight:600;font-size:10.5px;line-height:1.5;white-space:normal}
.skb-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:auto;padding-bottom:2px}
.skb-runtime{display:inline-flex;align-items:center;gap:5px;font-size:10.5px;color:var(--skb-muted);font-weight:550;min-width:0}
.skb-runtime i{display:block;width:6px;height:6px;border-radius:50%;background:#21a473;flex:none;box-shadow:0 0 0 2.5px rgba(33,164,115,.11)}
.skb-runtime.warn{color:#b25d17}.skb-runtime.warn i{background:#e19135;box-shadow:0 0 0 2.5px rgba(225,145,53,.13)}
.skb-branch{display:inline-flex;align-items:center;gap:4px;color:var(--skb-muted);font-size:10.5px;white-space:nowrap}.skb-branch code{font-family:"Cascadia Code",Consolas,"SFMono-Regular",monospace;font-size:10px;background:var(--skb-layer2);padding:1px 5px;border-radius:5px;color:var(--skb-text);opacity:.8}
.skb-notice{display:flex;align-items:flex-start;gap:5px;font-size:10px;line-height:1.55;color:var(--skb-muted);margin-top:8px;opacity:.9}.skb-notice svg{flex:none;margin-top:2px;opacity:.72}
.skb-card-foot{display:flex;align-items:center;justify-content:space-between;gap:7px;margin-top:11px;padding-top:10px;border-top:1px solid var(--skb-border-soft);min-height:39px}
.skb-repo{display:inline-flex;align-items:center;gap:4px;min-width:0;color:var(--skb-muted);font-size:10px;font-family:"Cascadia Code",Consolas,"Segoe UI",monospace;letter-spacing:-.1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.82}.skb-repo svg{flex:none}
.skb-card-actions{display:flex;align-items:center;gap:2px;flex:none}.skb-card-actions .skb-btn-quiet{height:26px;padding:0 6px}
.skb-aside{position:sticky;top:24px;min-width:0}
.skb-activity{position:relative;border-radius:21px;padding:19px 18px 15px;color:#e8e6e1;background-color:#182029;background-image:radial-gradient(240px 150px at 100% 0%,rgba(247,126,72,.18),transparent 73%),linear-gradient(155deg,#1e2732 0%,#171e27 52%,#131921 100%);border:1px solid rgba(255,255,255,.08);box-shadow:0 22px 45px -29px rgba(24,21,18,.62),inset 0 1px 0 rgba(255,255,255,.06);overflow:hidden}
.skb-activity::before{content:"";position:absolute;left:0;right:0;top:0;height:2px;background:linear-gradient(90deg,#f47b43,rgba(244,123,67,.16) 48%,transparent);opacity:.9}
.skb-activity-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px}
.skb-activity-title{display:flex;align-items:center;gap:8px}.skb-activity-title h2{margin:0;font-size:14px;letter-spacing:.1px;font-weight:690;color:#f7f3ed}
.skb-pulse-icon{width:28px;height:28px;border-radius:9px;display:grid;place-items:center;color:#ffad7c;background:rgba(255,144,88,.12);border:1px solid rgba(255,157,107,.12)}
.skb-live{display:inline-flex;align-items:center;gap:5px;font-size:9px;letter-spacing:1.1px;font-weight:700;color:#ffab79;text-transform:uppercase}.skb-live i{width:5px;height:5px;border-radius:50%;background:#ff955a;box-shadow:0 0 0 3px rgba(255,149,90,.12);animation:skb-beat 1.7s ease-in-out infinite}
.skb-cancel{border:1px solid rgba(255,169,146,.23);border-radius:8px;padding:4px 8px;background:rgba(255,125,99,.09);color:#ffb4a4;font-size:10.5px;font-weight:600;display:inline-flex;align-items:center;gap:3px}.skb-cancel:hover:not(:disabled){background:rgba(255,125,99,.16)}
.skb-job{border-radius:13px;padding:12px;background:rgba(255,255,255,.055);border:1px solid rgba(255,255,255,.075);margin-bottom:15px}
.skb-job-running .skb-job-top{display:flex;align-items:center;gap:7px;font-size:11.5px;color:#eee8df;font-weight:600}.skb-job-running .skb-job-top .skb-spin-ring{color:#ff9a65;width:12px;height:12px;border-width:1.7px}
.skb-job-top .spacer{flex:1}.skb-job-top time{font-family:"Cascadia Code",Consolas,monospace;color:#ffbd94;font-size:10.5px;font-weight:500;background:rgba(255,150,96,.1);border-radius:5px;padding:1px 5px}
.skb-progress{height:5px;border-radius:99px;background:rgba(255,255,255,.09);overflow:hidden;margin-top:10px}.skb-progress i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,#f5753c,#ffb069);transition:width .35s ease;box-shadow:0 0 12px rgba(255,137,79,.5)}
.skb-job-detail{display:flex;align-items:center;gap:6px;font-size:10.5px;line-height:1.5;color:#aeb4bc;margin-top:7px;overflow-wrap:anywhere}.skb-job-detail b{color:#f1b38e;font-weight:550}
.skb-result{display:flex;align-items:center;gap:10px}.skb-result-icon{width:32px;height:32px;flex:none;border-radius:10px;display:grid;place-items:center;background:rgba(255,153,99,.11);color:#ffa36d}.skb-result.ok .skb-result-icon{color:#72d6b0;background:rgba(93,203,163,.11)}.skb-result.warn .skb-result-icon{color:#ffcc7a;background:rgba(255,190,96,.11)}.skb-result.bad .skb-result-icon{color:#ff9c91;background:rgba(255,123,111,.11)}
.skb-result-copy{min-width:0;display:flex;flex-direction:column}.skb-result-copy strong{font-size:11.5px;font-weight:620;color:#f0ece5;line-height:1.5}.skb-result-copy span{font-size:10.5px;line-height:1.55;color:#9da7b3;overflow-wrap:anywhere}
.skb-loghead{display:flex;align-items:center;justify-content:space-between;margin:0 1px 8px;color:#7e8d9d;font-size:9.5px;font-weight:650;letter-spacing:1px;text-transform:uppercase}
.skb-loghead span:last-child{letter-spacing:0;text-transform:none;font-weight:450;font-size:10px}
.skb-loglist{display:flex;flex-direction:column;gap:1px;max-height:398px;overflow-y:auto;padding-right:3px;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.15) transparent}
.skb-loglist::-webkit-scrollbar{width:4px}.skb-loglist::-webkit-scrollbar-thumb{background:rgba(255,255,255,.15);border-radius:99px}
.skb-log{display:grid;grid-template-columns:7px minmax(0,1fr) auto;gap:8px;align-items:baseline;padding:5px 1px;font-size:10.7px;line-height:1.55;color:#b8c0c9}
.skb-log-dot{width:5px;height:5px;border-radius:50%;background:#6f7e8e;align-self:center;transform:translateY(-.5px)}
.skb-log-body{min-width:0;overflow-wrap:anywhere}.skb-log time{font-family:"Cascadia Code",Consolas,monospace;font-size:9px;color:#687888;white-space:nowrap;letter-spacing:-.2px}
.skb-log.success .skb-log-dot{background:#5fd0a7}.skb-log.success .skb-log-body{color:#b5dace}
.skb-log.update .skb-log-dot{background:#ff975c;box-shadow:0 0 0 2px rgba(255,151,92,.12)}.skb-log.update .skb-log-body{color:#ffbf96}
.skb-log.warn .skb-log-dot{background:#f4c15f}.skb-log.warn .skb-log-body{color:#ebd39f}
.skb-log.error .skb-log-dot{background:#ff8a7c}.skb-log.error .skb-log-body{color:#ffab9f}
.skb-empty-log{padding:17px 2px 14px;text-align:center;color:#8493a3;font-size:11px;line-height:1.8}
.skb-trust{display:flex;align-items:flex-start;gap:6px;font-size:9.5px;line-height:1.65;color:#758596;border-top:1px solid rgba(255,255,255,.065);margin-top:11px;padding-top:11px}.skb-trust svg{flex:none;color:#8098a5;margin-top:1px}
.skb-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;min-height:250px;padding:32px 20px;border:1px dashed var(--skb-border);border-radius:20px;background:color-mix(in srgb,var(--skb-layer) 55%,transparent);color:var(--skb-muted)}
.skb-empty-icon{width:52px;height:52px;border-radius:17px;display:grid;place-items:center;background:var(--skb-brand-soft);color:var(--skb-brand);margin-bottom:12px}.skb-empty h3{margin:0 0 4px;font-size:15px;color:var(--skb-text);font-weight:680}.skb-empty p{margin:0 0 12px;font-size:12px;line-height:1.7}
.skb-banner{display:flex;align-items:flex-start;gap:9px;padding:11px 13px;border-radius:13px;margin-bottom:17px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c4493e) 8%,var(--skb-layer));border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#c4493e) 22%,var(--skb-border));color:var(--dsw-alias-state-error-primary,#b7473d);font-size:12px;line-height:1.6}.skb-banner svg{flex:none;margin-top:3px}.skb-banner strong{font-weight:700}
.skb-loading,.skb-fatal{min-height:70vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;color:var(--skb-muted);text-align:center;padding:30px}.skb-loading p,.skb-fatal p{margin:0;font-size:12.5px}.skb-fatal h2{margin:3px 0 0;color:var(--skb-text);font-size:18px}.skb-loading .skb-mark{animation:skb-breathe 1.8s ease-in-out infinite}
.skb-toast{position:fixed;right:26px;bottom:24px;z-index:9999;display:flex;align-items:flex-start;gap:10px;max-width:min(370px,calc(100vw - 32px));padding:13px 14px;border-radius:15px;background:var(--skb-layer,#fffdf9);color:var(--skb-text,#25231f);border:1px solid var(--skb-border,#e9e1d7);box-shadow:0 18px 48px -15px rgba(39,27,17,.35),0 4px 10px rgba(39,27,17,.06);animation:skb-toast-in .28s cubic-bezier(.2,.8,.2,1);font-family:"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",sans-serif}
.skb-toast-icon{width:27px;height:27px;border-radius:9px;display:grid;place-items:center;flex:none;background:rgba(25,154,111,.11);color:#138660}.skb-toast.warn .skb-toast-icon{background:rgba(230,141,45,.13);color:#b96b17}.skb-toast.error .skb-toast-icon{background:rgba(209,77,65,.11);color:#b84439}
.skb-toast strong{display:block;font-size:12px;font-weight:700;line-height:1.5}.skb-toast span{display:block;font-size:11px;color:var(--skb-muted,#746f67);line-height:1.6;overflow-wrap:anywhere}
.skb-footnote{display:flex;align-items:center;justify-content:center;gap:5px;margin-top:24px;color:var(--skb-muted);font-size:10px;opacity:.7;letter-spacing:.15px}.skb-footnote i{display:block;width:3px;height:3px;border-radius:50%;background:currentColor;opacity:.7}
@keyframes skb-spin{to{transform:rotate(360deg)}}@keyframes skb-beat{0%,100%{opacity:.55;transform:scale(.88)}50%{opacity:1;transform:scale(1.08)}}@keyframes skb-scan{0%{transform:translateX(-110%)}100%{transform:translateX(340%)}}@keyframes skb-toast-in{from{opacity:0;transform:translateY(9px) scale(.98)}to{opacity:1;transform:translateY(0) scale(1)}}@keyframes skb-breathe{0%,100%{transform:translateY(0);box-shadow:0 14px 28px -12px rgba(211,80,32,.45)}50%{transform:translateY(-3px);box-shadow:0 20px 32px -12px rgba(211,80,32,.55)}}
@media (max-width:1120px){.skb-layout{grid-template-columns:minmax(0,1fr) 278px;gap:17px}.skb-grid{grid-template-columns:repeat(auto-fill,minmax(290px,1fr))}.skb-shell{padding-left:26px;padding-right:26px}.skb-log{font-size:10.3px}}
@media (max-width:960px){.skb-layout{grid-template-columns:minmax(0,1fr)}.skb-aside{position:static;order:-1}.skb-activity{padding:16px 17px 13px}.skb-loglist{max-height:176px}.skb-stats{grid-template-columns:repeat(4,minmax(0,1fr))}}
@media (max-width:720px){.skb-shell{padding:24px 17px 34px}.skb-stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:21px}.skb-hero{gap:17px;margin-bottom:21px}.skb-mark{width:54px;height:54px;border-radius:17px}.skb-hero-actions{width:100%}.skb-hero-actions .skb-btn{flex:1}.skb-tools{width:100%}.skb-search{flex:1}.skb-search input{width:100%}.skb-toolbar{align-items:flex-start}.skb-grid{grid-template-columns:repeat(auto-fill,minmax(265px,1fr))}.skb-toast{right:16px;bottom:16px}}
@media (max-width:430px){.skb-stat{padding:12px 11px;gap:9px}.skb-stat-icon{width:32px;height:32px;border-radius:10px}.skb-stat-value{font-size:19px}.skb-stat-label{font-size:10.5px}.skb-stat-note{font-size:9.5px}.skb-heading h2{font-size:16px}.skb-card{padding:16px 15px 12px}.skb-grid{grid-template-columns:minmax(0,1fr)}.skb-identity{gap:12px}.skb-title{font-size:28px}}
@media (prefers-reduced-motion:reduce){.skb-panel *,.skb-toast{animation:none!important;transition:none!important}.skb-card:hover{transform:none}}
`;

      function ensureStyles() {
        let style = document.getElementById(STYLE_ID);
        if (!style) {
          style = document.createElement('style');
          style.id = STYLE_ID;
          document.head.appendChild(style);
        }
        style.textContent = CSS;
      }

      // ------------------------------------------------------------- widgets
      function Toast({ toast }) {
        if (!toast) return null;
        const icon = toast.tone === 'error' ? 'alert' : toast.tone === 'warn' ? 'info' : 'checkCircle';
        return h('div', { className: `skb-toast ${toast.tone || 'success'}`, role: 'status', 'aria-live': 'polite' },
          h('div', { className: 'skb-toast-icon' }, h(Icon, { name: icon, size: 17 })),
          h('div', null, h('strong', null, toast.title), h('span', null, toast.message))
        );
      }

      function SkillCard({ skill, busy, activeJob, posting, onAction, mutedMotion }) {
        const working = busy && activeJob?.currentId === skill.id;
        let visual = STATUS[skill.check?.status] || STATUS.unchecked;
        if (!skill.installed) visual = STATUS.missing;
        if (working) visual = STATUS.working;
        const runtimeInfo = RUNTIME[skill.runtime?.state] || RUNTIME.missing;
        const runtimeLabel = runtimeInfo.label || skill.runtime?.label || '运行环境';
        const isAvailable = skill.check?.status === 'available';
        const isBlocked = skill.check?.status === 'blocked' || skill.check?.status === 'dirty';
        const checkError = skill.check?.status === 'error' || isBlocked;
        const branch = skill.check?.remoteBranch || skill.check?.branch || '';
        return h('article', {
          className: `skb-card${working ? ' skb-working' : ''}`, style: { '--skb-accent': skill.accent }, 'data-skill': skill.id,
          'aria-busy': working || undefined,
        },
          h('div', { className: 'skb-card-head' },
            h('div', { className: 'skb-avatar', 'aria-hidden': true }, h('span', null, skill.glyph || skill.title.slice(0, 1))),
            h('div', { className: 'skb-card-titles' }, h('h3', null, skill.title), h('p', { className: 'skb-tagline' }, skill.tagline)),
            h('span', { className: `skb-pill ${visual.cls}`, 'data-status': visual.cls },
              visual.cls === 'working' ? h('i', { className: 'skb-spin-ring' }) : h('i'), visual.label)
          ),
          h('p', { className: 'skb-desc' }, skill.description),
          h('div', { className: 'skb-tags' }, (skill.tags || []).map((tag) => h('span', { key: tag }, tag))),
          isAvailable ? h('div', { className: 'skb-callout' },
            h('div', { className: 'skb-callout-icon' }, h(Icon, { name: 'bolt', size: 15 })),
            h('div', { className: 'skb-callout-copy' },
              h('strong', null, '发现新版本'),
              h('span', null, `落后 ${skill.check.behind} 个提交 · ${shortRev(skill.check.latestRev)}`)
            ),
            h('button', { type: 'button', className: 'skb-btn skb-btn-spark', disabled: busy || posting, onClick: () => onAction('update', [skill.id]), 'aria-label': `立即更新 ${skill.title}` }, working ? h('span', { className: 'skb-spin-ring' }) : h(Icon, { name: 'spark', size: 13 }), working ? (activeJob?.type === 'check' ? '检查中…' : '更新中') : '立即更新')
          ) : null,
          isBlocked ? h('div', { className: 'skb-callout warn' },
            h('div', { className: 'skb-callout-icon' }, h(Icon, { name: 'alert', size: 15 })),
            h('div', { className: 'skb-callout-copy' }, h('strong', null, skill.check.error || '本地修改已保护，自动更新暂时跳过'))
          ) : null,
          h('div', { className: 'skb-meta' },
            h('span', { className: `skb-runtime ${runtimeInfo.cls || ''}`, title: runtimeLabel }, h('i'), runtimeLabel),
            h('span', { className: 'skb-branch', title: skill.deployedRev ? `当前部署：${skill.deployedRev}` : '尚无版本记录' }, h(Icon, { name: 'git', size: 12 }), branch ? `${branch} ` : '', h('code', null, shortRev(skill.deployedRev)))
          ),
          skill.notice ? h('div', { className: 'skb-notice' }, h(Icon, { name: 'info', size: 12 }), h('span', null, skill.notice)) : null,
          h('div', { className: 'skb-card-foot' },
            h('span', { className: 'skb-repo', title: `上游：${skill.repoDisplay || ''} · ${skill.check?.latestRev || skill.deployedRev || ''}` },
              h(Icon, { name: 'package', size: 12 }), skill.repoDisplay
            ),
            h('div', { className: 'skb-card-actions' },
              skill.installed && !isAvailable && skill.repo ? h('button', { type: 'button', className: 'skb-btn skb-btn-quiet', disabled: busy || posting, onClick: () => onAction('check', [skill.id]), title: `单独检查 ${skill.title}` }, working && activeJob?.type === 'check' ? h('span', { className: 'skb-spin-ring' }) : h(Icon, { name: 'refresh', size: 12, className: busy && activeJob?.type === 'check' ? 'skb-rotate' : '' }), working ? '检查中' : '检查') : null
            )
          )
        );
      }

      function JobPanel({ job, activity, cancelRequested, onCancel, busy, posting }) {
        const running = Boolean(job && (job.status === 'queued' || job.status === 'running'));
        const logs = running ? (job.logs || []) : activity;
        const displayLogs = [...logs].reverse().slice(0, 26);
        const total = job?.progress?.total || 0;
        const done = Math.min(job?.progress?.done || 0, total || Number.MAX_SAFE_INTEGER);
        const transfer = running && job?.download && /下载/.test(job.phase || '') ? job.download : null;
        const pct = transfer ? Math.max(3, transfer.percent || 0) : total > 0 ? Math.max(3, Math.round(done / total * 100)) : 8;
        let resultTone = 'ok';
        if (job?.status === 'partial') resultTone = 'warn';
        if (job?.status === 'error') resultTone = 'bad';
        if (job?.status === 'cancelled') resultTone = 'warn';
        const resultIcon = job?.status === 'success' ? 'checkCircle' : job?.status === 'cancelled' ? 'x' : job?.status === 'partial' ? 'alert' : 'alert';
        return h('aside', { className: 'skb-aside', 'aria-label': '运行状态与动态' },
          h('section', { className: 'skb-activity' },
            h('div', { className: 'skb-activity-head' },
              h('div', { className: 'skb-activity-title' }, h('div', { className: 'skb-pulse-icon' }, h(Icon, { name: 'pulse', size: 16 })), h('h2', null, '守护动态')),
              running ? h('button', { type: 'button', className: 'skb-cancel', disabled: cancelRequested || posting, onClick: onCancel }, h(Icon, { name: 'x', size: 11 }), cancelRequested ? '正在取消…' : '取消任务') : h('span', { className: 'skb-live' }, h('i'), 'Live')
            ),
            running ? h('div', { className: 'skb-job skb-job-running', role: 'status', 'aria-live': 'polite' },
              h('div', { className: 'skb-job-top' }, h('span', { className: 'skb-spin-ring' }), h('span', null, `${JOB_NAME[job.type] || '任务'} · ${job.phase || '执行中'}`), h('span', { className: 'spacer' }), total > 0 ? h('time', null, `${done} / ${total}`) : null),
              h('div', { className: 'skb-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': transfer ? 100 : (total || 100), 'aria-valuenow': transfer ? transfer.percent : (total > 0 ? done : undefined) }, h('i', { style: { width: `${pct}%` } })),
              transfer
                ? h('div', { className: 'skb-job-detail' }, h('span', null, '当前 · ', h('b', null, job.currentId || ''), ` · ${(transfer.bytesDone / 1048576).toFixed(2)} / ${(transfer.bytesTotal / 1048576).toFixed(2)} MiB · ${transfer.completed}/${transfer.files} 文件`))
                : h('div', { className: 'skb-job-detail' }, job.currentId ? h('span', null, '当前 · ', h('b', null, job.currentId)) : h('span', null, job.message || '正在准备…'))
            ) : job ? h('div', { className: 'skb-job' },
              h('div', { className: `skb-result ${resultTone}` },
                h('div', { className: 'skb-result-icon' }, h(Icon, { name: resultIcon, size: 17 })),
                h('div', { className: 'skb-result-copy' },
                  h('strong', null, `${JOB_NAME[job.type] || '最近任务'} · ${JOB_STATUS[job.status] || '已结束'}`),
                  h('span', null, (job.message && !/^(success|error|partial|cancelled)$/.test(job.message)) ? job.message : job.status === 'success' ? '本次操作已全部完成。' : '任务已结束，详情见下方记录。')
                )
              )
            ) : h('div', { className: 'skb-job' }, h('div', { className: 'skb-job-detail', style: { marginTop: 0 } }, '尚未运行任务。点击「检查更新」查看上游是否有新版本。')),
            h('div', { className: 'skb-loghead' }, h('span', null, 'Activity log'), h('span', null, running ? '实时记录' : '最近动态')),
            displayLogs.length ? h('div', { className: 'skb-loglist', role: 'log', 'aria-label': '技能管家运行记录' },
              displayLogs.map((entry, index) => h('div', { className: `skb-log ${entry.level || 'info'}`, key: `${entry.at}-${index}` },
                h('i', { className: 'skb-log-dot' }),
                h('div', { className: 'skb-log-body' }, entry.text),
                h('time', null, clock(entry.at, true))
              ))
            ) : h('div', { className: 'skb-empty-log' }, '这里会记录每一次检查和更新。', h('br'), '开始后，进度会实时显示在这里。'),
            h('div', { className: 'skb-trust' }, h(Icon, { name: 'shield', size: 12 }), h('span', null, '仅在本机运行。只访问你已接管的上游仓库，更新时不留历史备份。'))
          )
        );
      }

      // --------------------------------------------------------------- panel
      function ButlerPanel() {
        const [data, setData] = useState(null);
        const [error, setError] = useState(null);
        const [posting, setPosting] = useState(false);
        const [cancelRequested, setCancelRequested] = useState(false);
        const [filter, setFilter] = useState('all');
        const [query, setQuery] = useState('');
        const [toast, setToast] = useState(null);
        const tokenRef = useRef(null);
        const prevJobRef = useRef(null);
        const aliveRef = useRef(true);
        const loadSeq = useRef(0);
        const dataRef = useRef(null);
        dataRef.current = data;

        const loadState = async () => {
          const seq = ++loadSeq.current;
          try {
            const response = await fetch(STATE_URL, { method: 'GET', cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } });
            let payload = null;
            try { payload = await response.json(); } catch {}
            if (!aliveRef.current || seq !== loadSeq.current) return;
            if (!response.ok || !payload?.ok) throw new Error(payload?.error || `服务返回 ${response.status}`);
            tokenRef.current = payload.token;
            const next = payload.state;
            const prev = prevJobRef.current;
            const wasRunning = Boolean(prev && (prev.status === 'queued' || prev.status === 'running'));
            const nextJob = next.job;
            if (wasRunning && nextJob && nextJob.id === prev.id && nextJob.status !== 'running' && nextJob.status !== 'queued') {
              const tone = nextJob.status === 'success' ? 'success' : nextJob.status === 'error' ? 'error' : 'warn';
              setToast({ tone, title: nextJob.status === 'success' ? `${JOB_NAME[nextJob.type] || '任务'}完成` : nextJob.status === 'cancelled' ? '任务已取消' : `${JOB_NAME[nextJob.type] || '任务'}${JOB_STATUS[nextJob.status] || '已结束'}`, message: nextJob.message || '' });
              setCancelRequested(false);
            }
            if (nextJob && !['running', 'queued'].includes(nextJob.status)) setCancelRequested(false);
            prevJobRef.current = nextJob;
            setData(next);
            setError(null);
          } catch (caught) {
            if (!aliveRef.current || seq !== loadSeq.current) return;
            setError(caught?.message || '无法连接技能管家服务');
          }
        };

        useEffect(() => {
          aliveRef.current = true;
          loadState();
          const timer = window.setInterval(loadState, 1200);
          return () => { aliveRef.current = false; window.clearInterval(timer); };
        }, []);

        useEffect(() => {
          if (!toast) return undefined;
          const timer = window.setTimeout(() => setToast(null), 5200);
          return () => window.clearTimeout(timer);
        }, [toast]);

        const job = data?.job;
        const running = Boolean(job && ['queued', 'running'].includes(job.status));
        const busy = running || posting;

        const act = async (action, ids = []) => {
          if (!tokenRef.current) { setError('面板凭证尚未就绪，请稍候重试'); return; }
          setPosting(true);
          try {
            const response = await fetch(API_URL, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'x-skill-butler-token': tokenRef.current }, body: JSON.stringify({ action, ids }) });
            let payload = null;
            try { payload = await response.json(); } catch {}
            if (!aliveRef.current) return;
            if (!response.ok || !payload?.ok) throw new Error(payload?.error || `操作失败（${response.status}）`);
            if (action !== 'cancel' && payload.job) prevJobRef.current = payload.job;
            if (action === 'cancel') setCancelRequested(true);
            await loadState();
          } catch (caught) {
            if (!aliveRef.current) return;
            setError(caught?.message || '操作未能启动，请稍后重试');
            setToast({ tone: 'error', title: '操作未能启动', message: caught?.message || '请稍后重试' });
          } finally { if (aliveRef.current) setPosting(false); }
        };

        const skills = data?.skills || [];
        const stats = data?.stats;
        const visible = useMemo(() => {
          const needle = query.trim().toLowerCase();
          return skills.filter((skill) => {
            if (filter === 'updates' && skill.check?.status !== 'available') return false;
            if (filter === 'attention' && !(skill.runtime?.state !== 'ready' || ['blocked', 'dirty', 'error', 'missing'].includes(skill.check?.status))) return false;
            if (!needle) return true;
            return [skill.title, skill.tagline, skill.description, skill.id, ...(skill.tags || [])].join(' ').toLowerCase().includes(needle);
          });
        }, [skills, filter, query]);

        if (!data) {
          if (error) return h('div', { className: 'skb-panel' }, h('div', { className: 'skb-fatal' },
            h('div', { className: 'skb-mark' }, h(BrandMark, { size: 32 })), h('h2', null, '技能管家暂时没有响应'), h('p', null, error),
            h('button', { type: 'button', className: 'skb-btn skb-btn-primary', onClick: () => { setError(null); loadState(); } }, h(Icon, { name: 'refresh', size: 15 }), '重新连接')
          ));
          return h('div', { className: 'skb-panel' }, h('div', { className: 'skb-loading' }, h('div', { className: 'skb-mark' }, h(BrandMark, { size: 32 })), h('p', null, '正在唤醒技能管家…')));
        }

        const updateCount = stats.updates || 0;
        const updateIds = skills.filter((skill) => skill.check?.status === 'available').map((skill) => skill.id);
        const lastAt = data.lastCheckAt;
        const checkedCount = stats.checked || 0;
        const updateLabel = running && job.type === 'update' ? '更新中…' : '一键更新';
        const checkLabel = running && job.type === 'check' ? '检查中…' : '检查更新';
        // Keep the primary action out of the way until there is actually work
        // to apply. During its own run it stays visible so progress remains clear.
        const showUpdateAction = updateCount > 0 || (running && job.type === 'update');
        const emptyCopy = filter === 'updates' ? ['太棒了，没有待更新的技能', updateCount === 0 && checkedCount > 0 ? '所有已接管技能都是最新版本。' : '切换到「全部」查看其他技能。'] : filter === 'attention' ? ['一切运行良好', '没有技能需要额外关注。'] : ['没有找到匹配的技能', query ? `没有与「${query}」相关的技能，换个关键词试试。` : '稍后再来看看。'];

        return h('div', { className: 'skb-panel' },
          h('div', { className: 'skb-shell' },
            h('header', { className: 'skb-hero' },
              h('div', { className: 'skb-identity' },
                h('div', { className: 'skb-mark' }, h(BrandMark, { size: 34 })),
                h('div', null,
                  h('div', { className: 'skb-kicker' }, 'SKILL BUTLER', h('span', { className: 'local' }, h(Icon, { name: 'shield', size: 10 }), '本地优先')),
                  h('h1', { className: 'skb-title' }, '技能管家'),
                  h('p', { className: 'skb-sub' }, '让每一个技能，都保持在最佳状态。')
                )
              ),
              h('div', { className: 'skb-hero-actions' },
                h('button', { type: 'button', className: 'skb-btn', disabled: busy, onClick: () => act('check'), title: '向所有已接管的上游仓库查询新版本' }, running && job.type === 'check' ? h('span', { className: 'skb-spin-ring' }) : h(Icon, { name: 'refresh', size: 16 }), checkLabel),
                showUpdateAction ? h('button', { type: 'button', className: 'skb-btn skb-btn-primary', disabled: busy, onClick: () => act('update', updateIds), title: updateIds.length ? `更新已发现的 ${updateIds.length} 个可更新技能，优先复用近期的检查结果` : '正在应用已发现的可更新技能' }, running && job.type === 'update' ? h('span', { className: 'skb-spin-ring' }) : h(Icon, { name: 'spark', size: 16 }), updateLabel, updateCount > 0 ? h('span', { className: 'count', 'aria-label': `${updateCount} 个可更新` }, updateCount) : null) : null
              )
            ),
            error ? h('div', { className: 'skb-banner', role: 'alert' }, h(Icon, { name: 'alert', size: 16 }), h('div', null, h('strong', null, '连接暂时中断。'), ` ${error}${data ? ' 已保留上次读取的状态。' : ''}`), h('button', { type: 'button', className: 'skb-btn skb-btn-small', onClick: () => loadState(), style: { marginLeft: 'auto' } }, '重试')) : null,
            h('section', { className: 'skb-stats', 'aria-label': '技能概况' },
              h('div', { className: 'skb-stat orange' }, h('div', { className: 'skb-stat-icon' }, h(Icon, { name: 'package', size: 20 })), h('div', { className: 'skb-stat-copy' }, h('span', { className: 'skb-stat-label' }, '已纳入技能'), h('span', { className: 'skb-stat-value' }, stats.installed, h('small', null, `/ ${stats.total}`)), h('span', { className: 'skb-stat-note' }, stats.autoDiscovered ? `${stats.sources} 个托管上游 · ${stats.autoDiscovered} 个自动发现` : `${stats.total} 个技能 · ${stats.sources} 个上游`))),
              h('div', { className: 'skb-stat amber' }, h('div', { className: 'skb-stat-icon' }, h(Icon, { name: 'arrow', size: 20 })), h('div', { className: 'skb-stat-copy' }, h('span', { className: 'skb-stat-label' }, '可更新'), h('span', { className: 'skb-stat-value', 'data-stat': 'updates' }, updateCount), h('span', { className: 'skb-stat-note' }, updateCount > 0 ? '发现新版本，可以升级' : checkedCount > 0 ? '全部追平上游' : '点击检查更新'))),
              h('div', { className: 'skb-stat green' }, h('div', { className: 'skb-stat-icon' }, h(Icon, { name: 'cpu', size: 20 })), h('div', { className: 'skb-stat-copy' }, h('span', { className: 'skb-stat-label' }, '运行环境'), h('span', { className: 'skb-stat-value' }, stats.ready, h('small', null, `/ ${stats.installed} 就绪`)), h('span', { className: 'skb-stat-note', title: stats.unmanaged ? `${stats.unmanaged} 个自动发现技能带有外部依赖清单，需自行管理` : '' }, stats.ready === stats.installed ? '依赖已同步，可以直接使用' : stats.unmanaged ? `${stats.unmanaged} 个外部依赖未代管` : '有运行依赖需要补齐'))),
              h('div', { className: 'skb-stat slate' }, h('div', { className: 'skb-stat-icon' }, h(Icon, { name: 'clock', size: 20 })), h('div', { className: 'skb-stat-copy' }, h('span', { className: 'skb-stat-label' }, '最近检查'), h('span', { className: 'skb-stat-value' }, lastAt ? clock(lastAt) : '—'), h('span', { className: 'skb-stat-note', title: lastAt || '' }, lastAt ? `${day(lastAt)} · 已检查 ${checkedCount} 项` : '尚未检查更新')))
            ),
            h('div', { className: 'skb-layout' },
              h('main', { className: 'skb-main' },
                h('div', { className: 'skb-toolbar' },
                  h('div', { className: 'skb-heading' }, h('h2', null, '我的技能'), h('span', null, `共 ${skills.length} 个`)),
                  h('div', { className: 'skb-tools' },
                    h('div', { className: 'skb-tabs', role: 'tablist', 'aria-label': '筛选技能' },
                      h('button', { type: 'button', role: 'tab', 'aria-selected': filter === 'all', className: `skb-tab${filter === 'all' ? ' on' : ''}`, onClick: () => setFilter('all') }, '全部 ', h('em', null, skills.length)),
                      h('button', { type: 'button', role: 'tab', 'aria-selected': filter === 'updates', className: `skb-tab${updateCount > 0 ? ' hot' : ''}${filter === 'updates' ? ' on' : ''}`, onClick: () => setFilter('updates') }, '可更新 ', h('em', null, updateCount)),
                      h('button', { type: 'button', role: 'tab', 'aria-selected': filter === 'attention', className: `skb-tab${filter === 'attention' ? ' on' : ''}`, onClick: () => setFilter('attention') }, '需关注')
                    ),
                    h('label', { className: 'skb-search' }, h(Icon, { name: 'search', size: 14 }), h('input', { type: 'search', value: query, onChange: (event) => setQuery(event.target.value), placeholder: '搜索技能…', 'aria-label': '搜索技能' }))
                  )
                ),
                visible.length ? h('div', { className: 'skb-grid' }, visible.map((skill) => h(SkillCard, { key: skill.id, skill, busy, activeJob: running ? job : null, posting, onAction: act }))) : h('div', { className: 'skb-empty' },
                  h('div', { className: 'skb-empty-icon' }, h(Icon, { name: filter === 'all' ? 'search' : 'checkCircle', size: 25 })),
                  h('h3', null, emptyCopy[0]), h('p', null, emptyCopy[1]),
                  filter !== 'all' || query ? h('button', { type: 'button', className: 'skb-btn skb-btn-small', onClick: () => { setFilter('all'); setQuery(''); } }, '查看全部技能') : null
                ),
                h('div', { className: 'skb-footnote' }, '技能管家 1.3.2', h('i'), '自动发现', h('i'), '增量更新', h('i'), '不留历史备份')
              ),
              h(JobPanel, { job: running ? job : (job || data.job), activity: data.activity || [], cancelRequested, onCancel: () => act('cancel'), busy, posting })
            )
          ),
          h(Toast, { toast })
        );
      }

      function ButlerSidebarIcon({ size = 18, color = 'currentColor', ...rest } = {}) {
        return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', color, stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, ...rest },
          h('path', { d: 'm12 2.8 8.2 4.5v9.4L12 21.2l-8.2-4.5V7.3L12 2.8Z', opacity: .95 }),
          h('path', { d: 'm4.1 7.5 7.9 4.4 7.9-4.4M12 11.9v9', opacity: .9 }),
          h('path', { d: 'm18.9 2.1.9 2.2 2.3.9-2.3.9-.9 2.2-.9-2.2-2.3-.9 2.3-.9.9-2.2Z', fill: 'currentColor', stroke: 'none' })
        );
      }

      return {
        name: 'dsh-skill-butler',
        inject: ['slots'],
        apply(ctx) {
          ensureStyles();
          const disposers = [];
          try {
            disposers.push(ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, ButlerPanel)));
            disposers.push(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 31, label: () => '技能管家' }, ButlerSidebarIcon)));
          } catch (error) {
            console.error('[dsh-skill-butler] client registration failed', error);
          }
          return () => {
            for (const dispose of disposers) { try { if (typeof dispose === 'function') dispose(); } catch {} }
            const style = document.getElementById(STYLE_ID);
            if (style) style.remove();
          };
        },
      };
    },
  });
})();
