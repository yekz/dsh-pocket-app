export function creditsFactory(require) {
    var BUILD = '1.11.34';
    var STORAGE_KEY = 'dsh-connect-credits:shown';
    // 移动端面板可以拖着走，位置按「视口宽高占比」存，换设备/横竖屏都不会飘出屏幕。
    var POSITION_KEY = 'dsh-connect-credits:position';
    var KEYWORD_KEY = 'dsh-connect-credits:keywords';
    var KEYWORDS_URL = '/plugins/dsh-pocket/keywords';
    // 大肥鱼军械库（dsh-armory）的入口档位只存在它自己的 localStorage 里，
    // Host 侧没有配置项。我们靠它判断收掉悬浮圆钮后会不会把人锁在外面。
    var ARMORY_ENTRY_KEY = 'dsh-armory/entry';
    // 上一次成功读到的积分快照：打开 App 先拿它渲染（毫秒级），后台再刷新覆盖。
    var CREDITS_CACHE_KEY = 'dsh-connect-credits:cache';
    var POLL_MS = 120000;
    var FETCH_TIMEOUT_MS = 10000;

    // 依赖插件清单：路由 404 表示「这个插件没装」，不是「积分为 0」。
    // 缺插件时只隐藏对应渠道 + 在面板里给一条安装提示，不当成读取失败、不抛错。
    var PLUGIN_LABELS = {
      'dsh-connect-workbuddy': 'WorkBuddy 连接器',
      'dsh-connect-trae': 'Trae 连接器',
      'dsh-connect-qoder': 'Qoder 连接器',
      'dsh-connect-doubao': '豆包连接器',
      'our-free-model': '免费模型渠道包'
    };

    function missingPlugin(entry) {
      return { entry: entry, label: PLUGIN_LABELS[entry] || entry };
    }

    function addMissingPlugin(list, entry) {
      if (!entry) return;
      for (var index = 0; index < list.length; index += 1) {
        if (list[index].entry === entry) return;
      }
      list.push(missingPlugin(entry));
    }

    // 每个渠道的每个区域都是一个独立账号池；数据由该连接器插件自己的
    // `/plugins/<entry>/usage` 路由算好（Host 侧缓存），这里只读取与聚合。
    // trae 有 cn / ai 两个区域（region=global 是无效值，不请求）。
    var SOURCES = [
      { channel: 'workbuddy', channelLabel: 'WorkBuddy', entry: 'dsh-connect-workbuddy', region: 'cn', regionLabel: '国内', provider: 'workbuddy' },
      { channel: 'workbuddy', channelLabel: 'WorkBuddy', entry: 'dsh-connect-workbuddy', region: 'global', regionLabel: '国际', provider: 'workbuddy-global' },
      { channel: 'trae', channelLabel: 'Trae', entry: 'dsh-connect-trae', region: 'cn', regionLabel: '国内', provider: 'trae' },
      { channel: 'trae', channelLabel: 'Trae', entry: 'dsh-connect-trae', region: 'ai', regionLabel: '国际', provider: 'trae-global' },
      { channel: 'qoder', channelLabel: 'Qoder', entry: 'dsh-connect-qoder', region: 'cn', regionLabel: '国内', provider: 'qoder' },
      { channel: 'qoder', channelLabel: 'Qoder', entry: 'dsh-connect-qoder', region: 'global', regionLabel: '国际', provider: 'qoder-global' }
    ];

    // our-free-model 的 13 个渠道：账号与积分由它的 channel pack 维护，页面侧
    // 通过连接服务的 `channel-pack` RPC 读取（和它自己设置页用的是同一条路）。
    var OFM_CHANNELS = [
      { id: 'codearts', name: 'CodeArts', org: '华为云' },
      { id: 'buddy', name: 'WorkBuddy 国内版', org: '腾讯' },
      { id: 'workbuddy', name: 'WorkBuddy 国际版', org: '腾讯' },
      { id: 'lobsterai', name: 'LobsterAI', org: '有道' },
      { id: 'qoder', name: 'Qoder', org: '阿里' },
      { id: 'qodercn', name: 'Qoder 中国版', org: '阿里' },
      { id: 'trae', name: 'Trae', org: '字节' },
      { id: 'cline', name: 'Cline', org: 'Cline' },
      { id: 'loomy', name: 'Loomy', org: '讯飞' },
      { id: 'raccoon', name: 'Raccoon', org: '商汤' },
      { id: 'minimax', name: 'MiniMax Code', org: 'MiniMax' },
      { id: 'zcode', name: 'ZCode', org: '智谱' },
      { id: 'gemini', name: 'Gemini', org: 'Google' },
      { id: 'opencode', name: 'OpenCode', org: 'opencode.ai' }
    ];

    // 视觉跟随宿主主题：优先用 claude 主题插件暴露的 --dsh-claude-* 令牌，
    // 没有该主题时自然回落到标准的 --dsw-alias-* 令牌。
    var CSS = [
      '.dcc-chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:8px;border:1px solid var(--dsh-claude-divider, var(--dsw-alias-border-l2));background:var(--dsh-claude-chip, var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:1;cursor:pointer;white-space:nowrap;flex:0 0 auto;box-sizing:border-box;transition:background .12s ease,color .12s ease,border-color .12s ease}',
      '.dcc-chip:hover{background:var(--dsh-claude-hover-bg, var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-primary)}',
      '.dcc-chip[data-on="true"]{color:var(--dsw-alias-label-primary);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 42%,transparent)}',
      '.dcc-chip[data-narrow="true"]{padding:0;width:24px;justify-content:center;border-color:transparent;background:transparent}',
      '.dcc-chip[data-narrow="true"]:hover{background:var(--dsh-claude-hover-bg, var(--dsw-alias-bg-layer-2));border-color:var(--dsh-claude-divider, var(--dsw-alias-border-l2))}',
      '.dcc-chip svg{display:block;flex:0 0 auto}',
      '.dcc-chip-amount{font-variant-numeric:tabular-nums;letter-spacing:-0.01em;font-weight:500}',
      '.dcc-chip-alert{width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-brand-primary);flex:0 0 auto}',
      '.dcc-panel{position:fixed;z-index:120;max-height:min(56vh,460px);overflow:auto;pointer-events:auto;background:var(--dsh-claude-card, var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2)));color:var(--dsw-alias-label-primary);border:1px solid var(--dsh-claude-divider, var(--dsw-alias-border-l2));border-radius:10px;padding:8px 9px 7px;box-sizing:border-box;font-size:11.5px;line-height:1.5;text-align:left}',
      '.dcc-panel[data-collapsed="true"]{padding:6px 9px 5px;touch-action:none}',
      '.dcc-panel{--dcc-w:264px;width:var(--dcc-w)}',
      '.dcc-anchor{display:none}',
      '.dcc-head-amount{margin-left:auto;margin-right:2px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;font-size:10.5px;font-weight:500}',
      '.dcc-head{display:flex;align-items:center;gap:2px;margin-bottom:7px}',
      '.dcc-title{font-size:10.5px;font-weight:500;flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));letter-spacing:0.06em}',
      '.dcc-iconbtn{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));cursor:pointer;flex:0 0 auto;line-height:0}',
      '.dcc-iconbtn svg{width:13px;height:13px;display:block}',
      '.dcc-mini-empty{padding:2px 5px;font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.dcc-mobile-line{display:flex;align-items:baseline;gap:6px;padding:2px 5px;white-space:nowrap;font-variant-numeric:tabular-nums}',
      '.dcc-mobile-label{color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));font-size:10.5px}',
      '.dcc-mobile-value{color:var(--dsw-alias-state-warn-primary);font-size:13px;font-weight:600}',
      '.dcc-mobile-value[data-zero="true"]{color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));font-weight:500}',
      '.dcc-panel[data-mobile="true"]{padding:5px 6px 5px}',
      // 收起态只留最紧凑的内容：标题栏（积分总览 / 设置 / 刷新 / 展开）整条藏掉，
      // 整块面板都是「点一下展开」的热区，桌面和手机一致。
      '.dcc-panel[data-collapsed="true"] .dcc-head{display:none}',
      '.dcc-panel[data-collapsed="true"]{cursor:pointer}',
      // 手机上面板可拖：标题栏当把手（正文仍可滚动），拖起来有个「抓着」的手感。
      // 手机端把标题栏撑成一个够拇指按住的把手（约 26px 高、整条宽），
      // 原来那一条只有十几像素，很容易按到旁边的空白。
      '.dcc-panel[data-mobile="true"] .dcc-head{cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;min-height:26px;margin-bottom:4px;padding:3px 2px}',
      // 拖拽期间整块 touch-action:none。只给标题栏设不够：面板自己是滚动容器
      // （overflow:auto），浏览器仍可能把这次触摸判成滚动而发 pointercancel，
      // 手感就是「拖着拖着不动了」。will-change 让位移走合成层，不重绘正文。
      '.dcc-panel[data-dragging="true"]{transition:none;cursor:grabbing;touch-action:none;will-change:transform}',
      '.dcc-panel[data-dragging="true"] .dcc-head{cursor:grabbing}',
      
      // 页脚的「标准」和「完全权限」原本是带外框的胶囊，和输入区的其它控件抢视觉重量。
      // 压成基础文字样式。宿主类名是哈希过的，用 data-slot 定位；把会重新加回
      // 底色/内阴影的状态列全（hover / focus-visible / data-active / data-open /
      // aria-expanded / aria-pressed），否则点一下或聚焦时外框又会冒出来。
      '[data-slot="conversation.input.left"] button,',
      '[data-slot="conversation.input.permission"] button{background:transparent!important;background-color:transparent!important;box-shadow:none!important;border:0!important;border-color:transparent!important;padding-left:2px!important;padding-right:2px!important}',
      '[data-slot="conversation.input.left"] button:hover,',
      '[data-slot="conversation.input.permission"] button:hover,',
      '[data-slot="conversation.input.left"] button:focus,',
      '[data-slot="conversation.input.permission"] button:focus,',
      '[data-slot="conversation.input.left"] button:focus-visible,',
      '[data-slot="conversation.input.permission"] button:focus-visible,',
      '[data-slot="conversation.input.left"] button:active,',
      '[data-slot="conversation.input.permission"] button:active,',
      '[data-slot="conversation.input.left"] button[aria-expanded="true"],',
      '[data-slot="conversation.input.permission"] button[aria-expanded="true"],',
      '[data-slot="conversation.input.left"] button[aria-pressed="true"],',
      '[data-slot="conversation.input.permission"] button[aria-pressed="true"],',
      '[data-slot="conversation.input.left"] button[data-active],',
      '[data-slot="conversation.input.permission"] button[data-active],',
      '[data-slot="conversation.input.left"] button[data-open="true"],',
      '[data-slot="conversation.input.permission"] button[data-open="true"]{background:transparent!important;background-color:transparent!important;box-shadow:none!important;border:0!important;border-color:transparent!important}',
      '.dcc-mini-lim{font-style:normal;flex:0 0 auto;font-size:9px;line-height:1.5;padding:0 4px;border-radius:4px;font-weight:600;white-space:nowrap;color:var(--dsw-alias-state-warn-primary, #e08a00);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e08a00) 14%, transparent)}',
      '.dcc-mini-lim[data-tone="ok"]{color:var(--dsw-alias-state-success-primary, #009273);background:color-mix(in srgb, var(--dsw-alias-state-success-primary, #009273) 14%, transparent)}',
      '.dcc-mini{display:flex;align-items:center;gap:3px;padding:2px 5px;font-size:11px;font-variant-numeric:tabular-nums}',
      '.dcc-mini .dcc-mini-lim{padding:0 2px}',
      '.dcc-mini .dcc-name{flex:0 1 auto}',
      '.dcc-mini .dcc-credits{margin-left:auto}',
      '.dcc-mini .dcc-expiring{font-size:10px}',
      '.dcc-mini .dcc-name{color:var(--dsw-alias-label-secondary)}',

      '.dcc-iconbtn:hover{background:var(--dsh-claude-hover-bg, var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-primary)}',
      '.dcc-iconbtn[data-spin="true"] svg{animation:dcc-spin 1s linear infinite}',
      '@keyframes dcc-spin{to{transform:rotate(360deg)}}',
      '.dcc-total{display:flex;align-items:baseline;flex-wrap:wrap;gap:7px;row-gap:3px;padding:7px 9px;border-radius:8px;background:var(--dsh-claude-chip, var(--dsw-alias-bg-layer-1));margin-bottom:9px}',
      // 窄面板下这一行塞了三个指标（合计 / 限流 / 临期）。允许整块换行，但每个
      // 指标内部不许折断，否则会出现「合计积/分」「临/期」这种断字。
      '.dcc-total span,.dcc-total em{white-space:nowrap}',
      '.dcc-total b{font-size:16px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:-0.02em}',
      '.dcc-total span{color:var(--dsw-alias-label-secondary);font-size:10.5px}',
      '.dcc-total-exp{font-style:normal;margin-left:auto;display:flex;align-items:baseline;gap:4px}',
      '.dcc-total-exp-label{color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));font-size:10.5px;font-weight:400}',
      '.dcc-total-exp-value{color:var(--dsw-alias-state-warn-primary);font-variant-numeric:tabular-nums;font-weight:500;font-size:10.5px}',
      '.dcc-group{padding:7px 0 2px;border-top:1px solid var(--dsh-claude-divider, var(--dsw-alias-border-l2))}',
      '.dcc-group:first-of-type{border-top:0;padding-top:0}',
      '.dcc-group:last-of-type{padding-bottom:0}',
      '.dcc-group-head{display:flex;align-items:baseline;gap:6px;padding:0 5px 3px}',
      '.dcc-group-name{font-weight:600;font-size:11.5px;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dcc-group-count{color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));font-size:10px;flex:0 0 auto;white-space:nowrap}',
      '.dcc-group-head .dcc-credits,.dcc-group-head .dcc-expiring{font-size:10.5px}',
      '.dcc-group-head .dcc-credits{color:var(--dsw-alias-label-secondary);font-weight:500}',
      '.dcc-row{display:flex;align-items:center;gap:6px;padding:3px 5px;border-radius:6px;font-size:11.5px}',
      '.dcc-row:hover{background:var(--dsh-claude-hover-bg, var(--dsw-alias-bg-layer-1))}',
      '.dcc-dot{width:4px;height:4px;border-radius:50%;background:var(--dsh-claude-divider, var(--dsw-alias-border-l2));flex:0 0 auto}',
      '.dcc-dot[data-current="true"]{background:var(--dsw-alias-brand-primary)}',
      '.dcc-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}',
      '.dcc-tag{flex:0 0 auto;font-size:9px;line-height:1.3;padding:0 3px;border-radius:4px;border:1px solid var(--dsh-claude-divider, var(--dsw-alias-border-l2));color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))}',
      '.dcc-credits{flex:0 0 52px;width:52px;text-align:right;font-variant-numeric:tabular-nums;font-weight:500}',
      '.dcc-expiring{flex:0 0 38px;width:38px;text-align:right;font-variant-numeric:tabular-nums;color:var(--dsw-alias-state-warn-primary);font-weight:500}',
      '.dcc-expiring[data-zero="true"]{color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));font-weight:400}',
      '.dcc-colhead{display:flex;align-items:center;gap:6px;padding:0 5px 2px;color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));font-size:10px}',
      '.dcc-colhead .dcc-expiring{color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));font-weight:400}',
      '.dcc-error{color:var(--dsw-alias-state-error-primary);font-size:10.5px;padding:1px 5px 3px}',
      // 依赖插件没装时的安装提示：弱提示，不冒充读取失败。
      '.dcc-missing{color:var(--dsw-alias-state-warn-primary,#e08a00);font-size:10px;line-height:1.45;padding:2px 5px 3px}',
      '.dcc-empty{color:var(--dsw-alias-label-secondary);font-size:11px;padding:4px 3px}',
      '.dcc-foot{margin-top:8px;padding-top:7px;border-top:1px solid var(--dsh-claude-divider, var(--dsw-alias-border-l2));color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));font-size:10px;display:flex;justify-content:space-between;gap:8px;letter-spacing:0.01em}',
      '.dcc-foot span{white-space:nowrap}',
      '.dcc-foot{justify-content:flex-end}',
      '.dcc-foot span:first-child{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}',
      '.dcc-foot span:last-child{flex:0 0 auto}',

      // ── 模型列表里的促销胶囊 ──────────────────────────────────────────────
      // 主题的模型选择器只有「名字（已含 · x0.00）」和主题自己的峰谷胶囊，
      // 连接器算好的促销标签（限时免费/夜间折扣/订阅优先…）在这里补上。
      // 类名刻意避开 dsh-claude-*：主题的 sweep() 只清理它自己认识的选择器，
      // 用外来类名才不会在下一次重绘时被当成离群节点删掉。
      '.dcc-mtag{flex:0 0 auto;display:inline-flex;align-items:center;max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0 5px;border-radius:999px;font-size:10px;font-weight:600;line-height:16px;letter-spacing:0.01em;color:var(--dcc-mtag-color, var(--dsw-alias-brand-primary, #5686fe));background:color-mix(in srgb, var(--dcc-mtag-color, var(--dsw-alias-brand-primary, #5686fe)) 14%, transparent)}',
      '.dcc-mtag[data-tone="warm"]{color:var(--dsw-alias-state-warn-primary, #e08a00);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e08a00) 16%, transparent)}',
      '.dcc-mtag[data-tone="info"]{color:var(--dsw-alias-label-secondary, #70686a);background:var(--dsw-alias-interactive-bg-hover-solid, rgba(0,0,0,.06))}',

      // 限流胶囊（模型行）和限流徽标（面板行）用同一套语义色：
      // warn = 现在真的用不了；info = 排队 / 积分耗尽这类「换个账号或等一会」。
      '.dcc-ltag{flex:0 0 auto;display:inline-flex;align-items:center;max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0 5px;border-radius:999px;font-size:10px;font-weight:600;line-height:16px;letter-spacing:0.01em;color:var(--dsw-alias-state-warn-primary, #e08a00);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e08a00) 16%, transparent)}',
      '.dcc-ltag[data-tone="info"]{color:var(--dsw-alias-label-secondary, #70686a);background:var(--dsw-alias-interactive-bg-hover-solid, rgba(0,0,0,.06))}',

      // ── 模型列表服务商分组头的积分 ────────────────────────────────────────
      // 分组头是一条 flex 行：名称按钮 + ::after 分割线。胶囊用 order:1 排在
      // ::after 之后，分割线正好把名称和积分拉开，数字贴着右边缘对齐。
      // 不写 margin-left:auto：flex:1 的 ::after 会先吃掉全部剩余空间。
      '.dcc-gcredits{order:1;flex:0 0 auto;display:inline-flex;align-items:baseline;gap:3px;margin-left:6px;font-size:10px;line-height:14px;font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--dsw-alias-brand-primary, #d97757);letter-spacing:0.01em}',
      '.dcc-gcredits b{font-size:10.5px;font-weight:600;color:inherit}',
      '.dcc-gcredits[data-zero="true"]{color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))}',
      '.dcc-gcredits[data-zero="true"] b{font-weight:500}',


      // 限流徽标单独占一段：面板只有 ~250px，塞进那一行会把账号名挤成「叶.」。
      // 缩进 19px 对齐名字（行内 padding 5 + 圆点 4 + gap 6 + 一点余量）。
      '.dcc-entry{border-radius:6px}',
      '.dcc-entry:hover{background:var(--dsh-claude-hover-bg, var(--dsw-alias-bg-layer-1))}',
      '.dcc-limit-line{display:flex;margin:-1px 5px 2px 19px}',
      '.dcc-limit{flex:0 0 auto;font-size:9px;line-height:1.5;padding:0 4px;border-radius:4px;font-weight:600;white-space:nowrap;color:var(--dsw-alias-state-warn-primary, #e08a00);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e08a00) 14%, transparent)}',
      '.dcc-limit[data-tone="info"]{color:var(--dsw-alias-label-secondary, #70686a);background:var(--dsw-alias-interactive-bg-hover-solid, rgba(0,0,0,.06))}',
      '.dcc-total-lim{font-style:normal;color:var(--dsw-alias-state-warn-primary, #e08a00);font-size:10.5px;font-weight:500}',


      // ── 关键词设置窗口 ────────────────────────────────────────────────────
      '.dcc-settings{position:fixed;z-index:121;box-sizing:border-box;display:flex;flex-direction:column;background:var(--dsh-claude-card, var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2)));color:var(--dsw-alias-label-primary);border:1px solid var(--dsh-claude-divider, var(--dsw-alias-border-l2));border-radius:10px;font-size:11.5px;line-height:1.5;text-align:left;overflow:hidden}',
      '.dcc-settings-head{display:flex;align-items:center;gap:2px;padding:7px 8px 7px 10px;border-bottom:1px solid var(--dsh-claude-divider, var(--dsw-alias-border-l2))}',
      '.dcc-settings-title{flex:1 1 auto;min-width:0;font-size:10.5px;font-weight:500;color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));letter-spacing:0.06em}',
      '.dcc-settings-body{padding:9px 10px;overflow:auto;display:flex;flex-direction:column;gap:8px}',
      '.dcc-settings-hint{color:var(--dsw-alias-label-secondary);font-size:10.5px;line-height:1.55}',
      '.dcc-settings-hint code{font-family:inherit;padding:0 3px;border-radius:3px;background:var(--dsw-alias-interactive-bg-hover-solid, rgba(0,0,0,.06))}',
      '.dcc-kwgroup{display:flex;flex-direction:column;gap:4px}',
      '.dcc-kwgroup-head{display:flex;align-items:center;gap:5px}',
      '.dcc-kwgroup-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto}',
      '.dcc-kwgroup-name{flex:1 1 auto;min-width:0;font-size:10.5px;font-weight:500;color:var(--dsw-alias-label-secondary)}',
      '.dcc-kwinput{width:100%;box-sizing:border-box;padding:4px 7px;border-radius:6px;border:1px solid var(--dsh-claude-divider, var(--dsw-alias-border-l2));background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:11.5px;line-height:1.45;resize:none;outline:none}',
      '.dcc-kwinput:focus{border-color:var(--dsw-alias-brand-primary)}',
      '.dcc-kwinput::placeholder{color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))}',
      '.dcc-kwgroup-tools{display:flex;align-items:center;gap:6px}',
      '.dcc-check{display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:var(--dsw-alias-label-secondary);font-size:10.5px;flex:0 0 auto}',
      '.dcc-check input{margin:0;width:12px;height:12px;cursor:pointer;accent-color:var(--dsw-alias-brand-primary, #5686fe)}',
      '.dcc-settings-foot{display:flex;align-items:center;gap:6px;padding:7px 10px;border-top:1px solid var(--dsh-claude-divider, var(--dsw-alias-border-l2))}',
      '.dcc-btn{flex:0 0 auto;padding:0 10px;height:24px;border-radius:7px;border:1px solid var(--dsh-claude-divider, var(--dsw-alias-border-l2));background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:11.5px;line-height:1;cursor:pointer;white-space:nowrap}',
      '.dcc-btn:hover{background:var(--dsh-claude-hover-bg, var(--dsw-alias-bg-layer-2))}',
      '.dcc-btn[data-primary="true"]{border-color:transparent;background:var(--dsw-alias-brand-primary, #5686fe);color:#fff;font-weight:500}',
      '.dcc-btn[data-primary="true"]:hover{filter:brightness(1.06)}',
      '.dcc-settings-foot .dcc-spacer{flex:1 1 auto}',
      '.dcc-settings-foot .dcc-saved{flex:0 0 auto;color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));font-size:10px;opacity:0;transition:opacity .15s ease}',
      '.dcc-settings-foot .dcc-saved[data-on="true"]{opacity:1}',

      // 「当前会话产出的图」并排条：浮在 composer 卡片上沿之外、靠左横排。
      // 为什么浮在卡片外面：卡片上方那一条横带本来就被吉祥物占着——claude-style 的
      // 像素蟹是 position:absolute;bottom:100%;right:0、宽 104px，卡片左边一大片是空的。
      // 塞进卡片内部就只能另起一行挤在输入框上面，还和蟹不在同一水平带；改成同样浮在
      // bottom:100%、右侧让出蟹的宽度，就和它并排，把那片空白用起来。
      // 条子只往下探 1px（几乎贴着卡片上沿），内部留 4px：缩略图底边落在卡片上沿
      // 上方一点点，和输入框之间留一口气又不会离得远。
      // translateY 上的 --dcc-strip-lift 是「任务清单挡路时整体上抬多少」（见 stripLift）：
      // 用 transform 而不是改 bottom，抬起来不触发重排，也能跟着过渡。
      // 横向位置用两个实测偏移变量：--dcc-strip-left / --dcc-strip-right 由 ensureStrip
      // 按 card 与宿主的 rect 差写入（宿主比卡片宽一圈时把条子夹回卡片内沿），
      // 右侧再让出蟹的宽度（112px，手机 96px）。
      '.dcc-imgstrip{display:none;position:absolute;left:var(--dcc-strip-left,0px);right:calc(var(--dcc-strip-right,0px) + 112px);bottom:calc(100% - 1px);z-index:1;align-items:flex-end;justify-content:flex-start;gap:6px;padding:0 0 4px;overflow-x:auto;overflow-y:hidden;scrollbar-width:thin;pointer-events:none;transform:translateY(calc(-1 * var(--dcc-strip-lift, 0px)));transition:transform .16s ease-out}',
      '.dcc-imgstrip::-webkit-scrollbar{height:4px}',
      '.dcc-imgstrip::-webkit-scrollbar-thumb{background:var(--dsh-claude-divider, var(--dsw-alias-border-l2));border-radius:2px}',
      // data-ready 之前整张透明：src 赋值到解码完成之间浏览器会先画一帧破图，
      // 40px 的小方块上那一下特别显眼。
      '.dcc-imgstrip-thumb{flex:0 0 auto;width:40px;height:40px;object-fit:cover;border-radius:7px;border:1px solid var(--dsh-claude-divider, var(--dsw-alias-border-l2));background:var(--dsw-alias-bg-layer-1);display:block;opacity:0;transition:opacity .12s ease;pointer-events:auto}',
      '.dcc-imgstrip-thumb[data-ready="true"]{opacity:1;cursor:zoom-in}',
      '.dcc-imgstrip-thumb:hover{border-color:var(--dsw-alias-brand-primary, #d97757)}',
      '@media (max-width:767px){.dcc-imgstrip-thumb{width:34px;height:34px}.dcc-imgstrip{right:calc(var(--dcc-strip-right,0px) + 96px);gap:5px}}',

      // 点缩略图在页面内看大图。不用 window.open：Electron 里那个新窗口没有插件样式、
      // 还会把焦点从对话上抢走（用户反馈「点了没反应」多半是窗口开在别处/被拦了）。
      '.dcc-imgview{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.72);cursor:zoom-out;touch-action:pan-y}',
      // 主图让出底部胶片条的高度，图再大也不会压到条子上。
      // data-ready 之前一律透明：宿主给的是 blob: 地址，赋值到解码完成之间会先画出
      // 一个破图占位（alt 文字/图标），闪一下很难看。
      '.dcc-imgview>img{max-width:100%;max-height:calc(100% - 152px);object-fit:contain;border-radius:10px;box-shadow:0 24px 64px rgba(0,0,0,.45);cursor:default;-webkit-user-drag:none;user-select:none;opacity:0;transition:opacity .14s ease}',
      '.dcc-imgview>img[data-ready="true"]{opacity:1}',
      // 底部胶片条：整组图的小样，点哪张跳哪张，当前那张高亮。
      // 胶片条：整条贴底，小样横向滚动。右侧留出「插入输入框」按钮的落座位置，
      // 小样再多也不会滑到按钮底下被压住。
      '.dcc-imgview-strip{position:absolute;left:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;gap:8px;padding:14px 136px 16px 18px;overflow-x:auto;overflow-y:hidden;scrollbar-width:thin}',
      '.dcc-imgview-strip::-webkit-scrollbar{height:4px}',
      '.dcc-imgview-strip::-webkit-scrollbar-thumb{background:rgba(255,255,255,.28);border-radius:2px}',
      // 小样不裁成方块：高度统一，宽度按原图比例走（用户要「按原图形状显示」）。
      // 极窄的图给个最小宽度，免得变成一条竖线点不中；超宽的图封顶，免得一张占满整条。
      '.dcc-imgview-strip img{flex:0 0 auto;height:72px;width:auto;min-width:34px;max-width:168px;max-height:none;object-fit:contain;border-radius:8px;border:1px solid rgba(255,255,255,.24);box-shadow:none;cursor:pointer;opacity:0;visibility:hidden;transition:opacity .12s ease, border-color .12s ease}',
      '.dcc-imgview-strip img[data-ready="true"]{opacity:.66;visibility:visible}',
      '.dcc-imgview-strip img[data-ready="true"]:hover{opacity:1}',
      '.dcc-imgview-strip img[data-active="true"][data-ready="true"]{opacity:1;border-color:rgba(255,255,255,.92)}',
      '.dcc-imgview-close{position:absolute;top:14px;right:14px;width:32px;height:32px;padding:0;border:0;border-radius:50%;background:rgba(255,255,255,.16);color:#fff;font-size:20px;line-height:1;cursor:pointer}',
      '.dcc-imgview-close:hover{background:rgba(255,255,255,.28)}',
      // 「插入输入框」：坐在胶片条右端、和缩略图同一条水平线上，拇指/鼠标都够得着，
      // 也不像贴左上角时那样压住大图。
      '.dcc-imgview-insert{position:absolute;right:14px;bottom:34px;display:flex;align-items:center;gap:6px;height:34px;padding:0 14px;border:0;border-radius:17px;background:rgba(255,255,255,.22);color:#fff;font-size:13px;line-height:1;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.32)}',
      '.dcc-imgview-insert:hover{background:rgba(255,255,255,.34)}',
      '.dcc-imgview-insert[disabled]{opacity:.55;cursor:default}',
      // 左右翻页：贴边的竖条按钮，手机上留出拇指够得着的宽度。
      '.dcc-imgview-nav{position:absolute;top:50%;transform:translateY(-50%);width:40px;height:64px;padding:0;border:0;border-radius:10px;background:rgba(255,255,255,.14);color:#fff;font-size:26px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center}',
      '.dcc-imgview-nav:hover{background:rgba(255,255,255,.26)}',
      '.dcc-imgview-nav[hidden]{display:none}',
      '.dcc-imgview-prev{left:10px}',
      '.dcc-imgview-next{right:10px}',
      // 张数：贴在胶片条正上方居中，暗底上只做提示，不抢图的视觉。
      '.dcc-imgview-count{position:absolute;bottom:112px;left:50%;transform:translateX(-50%);color:rgba(255,255,255,.82);font-size:12px;line-height:1;font-variant-numeric:tabular-nums;letter-spacing:.04em;pointer-events:none}',
      // 右键菜单：复制 / 下载。自己做，不用宿主菜单——Electron 默认右键菜单里
      // 「复制图片」对 blob: 地址经常是灰的，下载也走不通。
      '.dcc-imgmenu{position:fixed;z-index:2147483001;min-width:132px;padding:4px;border-radius:10px;border:1px solid rgba(255,255,255,.14);background:rgba(28,28,30,.96);box-shadow:0 12px 32px rgba(0,0,0,.45)}',
      '.dcc-imgmenu button{display:block;width:100%;padding:7px 10px;border:0;border-radius:7px;background:transparent;color:#fff;font-size:13px;line-height:1.3;text-align:left;cursor:pointer}',
      '.dcc-imgmenu button:hover{background:rgba(255,255,255,.14)}',
      '.dcc-imgmenu button:disabled{color:rgba(255,255,255,.4);cursor:default;background:transparent}',
      // 操作反馈：菜单收起后原地闪一行小字，不弹窗。
      '.dcc-imgtoast{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:2147483002;padding:7px 14px;border-radius:8px;background:rgba(28,28,30,.96);color:#fff;font-size:12px;line-height:1.3;pointer-events:none;opacity:0;transition:opacity .18s ease}',
      '.dcc-imgtoast[data-on="true"]{opacity:1}',
      '@media (max-width:767px){.dcc-imgview{padding:12px}.dcc-imgview-nav{width:34px;height:56px;font-size:22px}.dcc-imgview img{max-height:calc(100% - 128px)}.dcc-imgview-strip{padding:12px 116px 14px 12px;gap:6px}.dcc-imgview-strip img{height:60px;min-width:28px;max-width:120px}.dcc-imgview-insert{right:10px;bottom:30px;height:30px;padding:0 12px;font-size:12px}.dcc-imgview-count{bottom:96px}}'
    ].join('');

    // ── 依赖主题的样式 hack ────────────────────────────────────────────────
    // 下面这些规则全部在改 dsh-claude-style 自己的 DOM / 令牌。主题没启用时
    // 一并注入只会平白覆盖宿主样式，所以它们单独成一段，由 syncOptionalStyles()
    // 按 body[data-dsh-claude-style] 决定插不插。
    var CSS_CLAUDE = [
      // 手机上输入区那一行平时不该占整条：屏幕窄、键盘一弹就顶掉半屏，
      // 左半边（＋ / 标准 / 完全权限）始终杵在输入框下面。
      // 只收左半边，右半边（模型 / 发送）照常显示——窄屏折行后它就落在右边，
      // 那是「当前用什么在答、发不发得出去」，随时要看。
      // 认法用 [class$="_row"]：dsh-pocket 的 mobile.css 就是这么选 composer 那一行
      // （卡片里唯一的 *_row 直接子元素），它的第一个孩子就是左半边那组工具。
      '@media (max-width:767px){',
      '[data-composer-card="true"]:not(:focus-within) > [class$="_row"] > :first-child{display:none!important}',
      // 那一行下面原本还压着 6px 内边距 + 4px 外底边距，收起后右半边只有模型和
      // 发送两颗小控件，这点留白就显空。手机上一起收掉，输入框离屏底更近。
      '[data-composer-card="true"] > [class$="_row"]{padding-bottom:1px!important;row-gap:6px!important}',
      // 手机上把「↑ 输入词数 / ↓ 输出词数」两段收掉：窄屏这行会折行，中间最长的
      // 就是这两个六位到九位的 token 数，占了折行后的大半条。轮/步、tok/s、费用、
      // 缓存命中率和上下文环留着 —— 这些一眼能看完。
      // 主题 0.21 起给这两段起了稳定的段名（`...-input-segment` / `...-output-segment`），
      // 旧版只能按位置数（第 3、4 段）。两种都留着：老宿主靠位置，新宿主靠段名。
      '.dsh-claude-inline-stats > .dsh-claude-inline-input-segment,',
      '.dsh-claude-inline-stats > .dsh-claude-inline-output-segment,',
      '.dsh-claude-inline-stats > .dsh-claude-inline-seg:nth-child(3),',
      '.dsh-claude-inline-stats > .dsh-claude-inline-seg:nth-child(4){display:none!important}',
      // 那两行（模型/权限一行、tok/s·费用·缓存命中一行）之所以隔得远，不是行内
      // 间距，而是 **composerStack 的纵向 gap**：核心样式是
      // `.composerStack{--dsh-composer-stack-gap:6px;gap:var(...)}`，hero 变体
      // 自己又写了 `gap:8px`。两行各占一行高，中间再各吃 6~8px，窄屏上就是一条
      // 空白带。这里把 stack 的 gap 直接归零（覆盖 hero 变体）。
      '[data-dsh-claude-part~=composer-stack]{gap:0!important}',
      '[data-dsh-claude-part~=composer-stack][data-composer-variant=inline]{gap:0!important}',
      // gap 归零后还剩一层：这两行自己被做成了「控件高度」的盒子（footer 控件
      // 高 28~32px），内容只有 17px 行高，多出来的都算在行盒里——看起来就像
      // 中间还空着一截。把行盒压到内容高度，行内边距一起收掉。
      '[data-dsh-claude-part~=trailing]{height:auto!important;min-height:0!important;padding-block:0!important;gap:6px!important}',
      // 实测（500×889、移动框架开着）：两行之间还留着 8px，来源不是 stack，
      // 而是中间那层 composer-dock——它的 `gap:12px` + `padding-top:4px`，
      // 两侧各扣一点正好剩 8px。所以真正要收的是 dock。
      '[data-dsh-claude-part~=composer-dock]{gap:0!important;padding-block:0!important;min-height:0!important}',
      // 还有零星的 margin 会漏出来（两行各自带 1~2px 上下外边距），一并归零。
      '[data-dsh-claude-part~=composer-dock] > *{margin-block:0!important}',
      '[data-dsh-claude-part~=composer-dock] .dsh-claude-inline-stats{margin-block:0!important}',
      '[data-dsh-claude-part~=composer-dock] .dsh-claude-model-seat{margin-block:0!important}',
      // dock 里还套着两层包壳（host-root / 内部 root），各带 2~3px 上下内边距，
      // 使 dock 高 22px 而内容只有 17px。把这两层的内边距和行盒一起收掉。
      '[data-dsh-claude-part~=composer-dock] > [class$="_root"]{padding-block:0!important;margin-block:0!important;align-items:center!important;min-height:0!important}',
      '[data-dsh-claude-part~=composer-dock] [class$="_root"] > *{margin-block:0!important}',
      // 行盒被最右那颗上下文圆环撑高了：主题对 `[data-dsh-claude-context-meter] button`
      // 设了 `min-height:22px`，而文字只有 17px，于是上下各空 2~3px。圆环跟着文字行高走。
      '[data-dsh-claude-part~=composer-dock] [data-dsh-claude-context-meter] button{min-height:0!important;height:17px!important;padding-block:0!important;align-items:center!important}',
      '[data-dsh-claude-part~=composer-dock] [data-dsh-claude-context-meter] svg{height:14px!important;width:14px!important}',
      '[data-dsh-claude-part~=trailing] .dsh-claude-model-seat{height:20px!important;min-height:0!important;padding-block:0!important}',
      '[data-dsh-claude-part~=trailing] .dsh-claude-model-seat>*{height:20px!important;min-height:0!important;line-height:20px!important;padding-block:0!important}',
      // 行内每组的间距按手机尺度收一点（10→6），字号 13→12、行高 20→17；
      // 行盒本身也压到内容高度（不再按 footer 控件高度撑开）。
      '.dsh-claude-inline-stats{gap:6px!important;font-size:12px!important;line-height:17px!important;height:auto!important;min-height:0!important;padding-block:0!important}',
      // 收尾那颗上下文圆环（官方 context meter）。它前后各带一截内/外边距，
      // 左边把「98%」和图标隔开、右边让整行看着偏左——两侧都清掉。
      '[data-dsh-claude-context-meter]{margin-left:0!important;margin-right:0!important;padding-left:0!important;padding-right:0!important}',
      '[data-dsh-claude-context-meter] button{padding-left:0!important;padding-right:0!important;margin-left:0!important;margin-right:0!important}',
      '[data-dsh-claude-context-meter] svg{margin-left:0!important;margin-right:0!important}',
      '}',
      // ── 模型名里的关键词高亮 ──────────────────────────────────────────────
      // 命中后整条模型名上色：只给 .dsh-claude-model-name 打一个 data-dcc-kw，
      // 绝不拆它的子节点 —— 品牌图标是独立 <svg>，重排文本会把它吃掉。
      // 四种颜色写死，和设置窗口里的色点（GROUP_COLORS）逐一对齐：主题的
      // --dsw-alias-brand-primary 在 claude 配色里是橙色 #d97757，用它会出现
      // 「蓝底橙字」，和「第 1 组是蓝色」的预期对不上。
      '.dsh-claude-model-line .dsh-claude-model-name[data-dcc-kw]{border-radius:4px;padding:0 4px;margin:0 -4px;font-weight:600}',
      '.dsh-claude-model-line .dsh-claude-model-name[data-dcc-kw="1"]{color:#5686fe;background:rgba(86,134,254,.16)}',
      '.dsh-claude-model-line .dsh-claude-model-name[data-dcc-kw="2"]{color:#009273;background:rgba(0,146,115,.16)}',
      '.dsh-claude-model-line .dsh-claude-model-name[data-dcc-kw="3"]{color:#e08a00;background:rgba(224,138,0,.18)}',
      '.dsh-claude-model-line .dsh-claude-model-name[data-dcc-kw="4"]{color:#9e56fe;background:rgba(158,86,254,.16)}'
    ].join('');

    // dsh-armory 的快捷按钮：插件没装时没有任何 .dsh-mcp-* 节点，规则自然无事可做，
    // 但也不该把它塞进别人的页面，所以单独一段按 armory 是否出现注入。
    var CSS_ARMORY = [
      // dsh-armory 的「技能 / MCP / 专家」快捷按钮：去掉它自带的品牌色底，文字落到
      // 宿主的主文字色，和输入区其它纯文字控件一致。默认 / hover / .sel / 聚焦
      // 四种状态都要压，否则点开菜单或聚焦时底色又会回来。
      '.dsh-mcp-quick-trigger,',
      '.dsh-mcp-quick-trigger:hover,',
      '.dsh-mcp-quick-trigger.sel,',
      '.dsh-mcp-quick-trigger:focus-visible{background:transparent!important;background-color:transparent!important;color:var(--dsw-alias-label-primary)!important}'
    ].join('');

    // dsh-pocket 移动框架专属：框架不存在时这些选择器一个都命中不了，单独注入避免
    // 在别的客户端上留下无意义的 !important（也便于确认「只改手机外壳」）。
    var CSS_POCKET = [
      // ── 手机端（dsh-pocket 的移动框架）上收掉的宿主/邻居插件控件 ──────────
      // 会话里相邻两条消息之间的竖直间距有两层来源：
      //   1) 宿主用 `--dsh-chat-flow-gap` 控制同一列里相邻条目的间距，按类型分档
      //      ——没设时回退 4px、运行中 12px、跨消息 16px、用户插话前后 44px；
      //   2) 消息卡片内部（`.…_content` 里那一串 `.…_flowItem`）每行自带
      //      `margin-top:4px`，不吃上面那个变量。
      // 390 宽的屏上两层叠起来会把一屏切成碎片，所以两层一起压成 0；间距交给
      // 每条消息自身的内边距。作用域只在移动框架，桌面布局不受影响。
      '[data-mobile-nav="frame"] [data-slot="conversation.chat.flow"] > *{--dsh-chat-flow-gap:0px !important}',
      // 用 `data-chat-flow-kind` 而不是哈希类名选：它是宿主给每条流式条目的稳定
      // 标识，宿主改样式表时不会跟着变。
      '[data-mobile-nav="frame"] [data-slot="conversation.chat.flow"] [data-chat-flow-kind]{margin-top:0 !important}',
      // 「打开目录」浮钮（首屏 / 空白会话的兜底入口）：手机上有底栏菜单键，
      // 这颗圆钮悬在左上角压着状态栏和首屏文案。
      '[data-mobile-nav="fab"]{display:none !important}',
      // 会话头那排图标（侧栏/分支/刷新/…）在手机上贴顶：原生壳顶栏已在状态栏
      // 之下，header 自身再留 6px 上 padding 就是白送一条空隙；再上移 7px 让
      // 图标行更贴近顶栏。属性选择器避开主题哈希类名；前面加 body 提高特异性，
      // 盖过 dsh-mobile-nav 那条同等特异度的 `padding:6px 10px 0 !important`。
      'body [data-mobile-nav="frame"] [data-phase] header{padding:0 10px 0 !important;margin-top:-7px !important}'
    ].join('');

    // 可选依赖的当前状态。默认全是 false：没确认之前不碰别人的 DOM/样式。
    var claudeActive = false;
    var armoryActive = false;
    var pocketActive = false;
    var optionalStyleNodes = null;

    function createStore(initial) {
      var value = initial;
      var listeners = new Set();
      return {
        get: function () { return value; },
        set: function (next) {
          value = next;
          listeners.forEach(function (listener) {
            try { listener(value); } catch (error) { /* ignore a broken subscriber */ }
          });
        },
        subscribe: function (listener) {
          listeners.add(listener);
          return function () { listeners.delete(listener); };
        }
      };
    }

    // 上次成功读到的数据存一份：开 App / 切页面时先用它渲染，避免每次都空等
    // 4~5 秒的网络往返（供应商 usage 接口就是这个量级）。
    function readCreditsCache() {
      try {
        var raw = window.localStorage.getItem(CREDITS_CACHE_KEY);
        if (!raw) return null;
        var saved = JSON.parse(raw);
        if (!saved || !Array.isArray(saved.groups) || saved.groups.length === 0) return null;
        // 超过一天的数据只当占位，不当作准确值（界面会照常显示，刷新后覆盖）。
        if (typeof saved.at !== 'number' || Date.now() - saved.at > 86400000) return null;
        return saved;
      } catch (error) { return null; }
    }

    function writeCreditsCache(state) {
      try {
        window.localStorage.setItem(CREDITS_CACHE_KEY, JSON.stringify({
          at: Date.now(),
          groups: state.groups || [],
          totals: state.totals || null,
          failures: state.failures || []
        }));
      } catch (error) { /* 配额满 / 隐私模式：忽略，只是少一次提速 */ }
    }

    var cached = readCreditsCache();
    var store = createStore({
      shown: true,
      anchor: { left: 8, bottom: 64, width: 268 },
      status: cached ? 'ready' : 'idle',
      groups: cached ? cached.groups : [],
      totals: cached ? (cached.totals || { credits: 0, expiringSoon: 0, hasCredits: false }) : { credits: 0, expiringSoon: 0, hasCredits: false },
      updatedAt: cached ? cached.at : null,
      failures: cached && Array.isArray(cached.failures) ? cached.failures.length : 0,
      // 没装的依赖插件（{entry,label}[]）：只提示安装，不计入 failures。
      missingPlugins: [],
      freeModel: 'idle',
      freeModelReason: null,
      build: BUILD
    });

    function patch(partial) {
      var current = store.get();
      var next = {};
      for (var key in current) next[key] = current[key];
      for (var field in partial) next[field] = partial[field];
      store.set(next);
    }

    function readShownFlag() {
      try {
        var stored = window.localStorage.getItem(STORAGE_KEY);
        return stored === null ? true : stored === '1';
      } catch (error) { return true; }
    }

    function writeShownFlag(shown) {
      try { window.localStorage.setItem(STORAGE_KEY, shown ? '1' : '0'); } catch (error) { /* storage may be unavailable */ }
    }

    // 位置 = 面板左上角占视口的比例（0–1）。用比例而不是像素，是因为手机
    // 旋转、换机型、改字号都会让 pixel 偏移失效；比例在窄屏上也还能用。
    function readSavedPosition() {
      try {
        var raw = window.localStorage.getItem(POSITION_KEY);
        if (!raw) return null;
        var saved = JSON.parse(raw);
        if (!saved || typeof saved !== 'object') return null;
        var x = Number(saved.x);
        var y = Number(saved.y);
        if (!isFinite(x) || !isFinite(y)) return null;
        return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
      } catch (error) { return null; }
    }

    function writeSavedPosition(x, y) {
      try { window.localStorage.setItem(POSITION_KEY, JSON.stringify({ x: x, y: y })); } catch (error) { /* storage may be unavailable */ }
    }

    function clearSavedPosition() {
      try { window.localStorage.removeItem(POSITION_KEY); } catch (error) { /* storage may be unavailable */ }
    }

    // ── 关键词高亮：配置 ──────────────────────────────────────────────────────
    // 四组关键词，每组一个颜色、一个开关。词表按换行 / 逗号 / 分号 / 顿号切分，
    // 空格留在词里（"限时 免费" 是一个词，不是一个词加一个词）。存在 localStorage，
    // 只影响渲染，不影响任何积分计算。
    var GROUP_COLORS = ['#5686fe', '#009273', '#e08a00', '#9e56fe'];
    var MAX_WORDS_PER_GROUP = 40;
    var MAX_WORD_LENGTH = 40;

    function defaultKeywordGroups() {
      var groups = [];
      for (var index = 0; index < GROUP_COLORS.length; index += 1) groups.push({ on: true, words: '' });
      return groups;
    }

    function defaultKeywordConfig() {
      return { groups: defaultKeywordGroups() };
    }

    /** 把任意来源（本机缓存 / Host）的配置收成固定四组的形状。 */
    function normalizeKeywordGroups(input) {
      var groups = defaultKeywordGroups();
      var list = input && input.groups;
      if (!list || !list.length) return { groups: groups };
      for (var index = 0; index < groups.length && index < list.length; index += 1) {
        var group = list[index];
        if (!group) continue;
        groups[index] = {
          on: group.on === false ? false : true,
          words: typeof group.words === 'string' ? group.words : ''
        };
      }
      return { groups: groups };
    }

    function readKeywordConfig() {
      try {
        var raw = window.localStorage.getItem(KEYWORD_KEY);
        if (!raw) return defaultKeywordConfig();
        return normalizeKeywordGroups(JSON.parse(raw));
      } catch (error) { /* 配置坏了就当没配过，不要让它挡住面板 */ }
      return defaultKeywordConfig();
    }

    // localStorage 按 origin 隔离：桌面 App 与手机（经 dsh-pocket 从局域网/公网地址
    // 进来）是两个 origin，手机那份永远是空的 —— 于是「电脑上配了关键词，手机上
    // 一条都不高亮」。权威副本因此放在 Host（$DSH_HOME/dsh-connect-credits/
    // keywords.json），所有客户端读同一份；localStorage 只当本机缓存与旧配置的
    // 迁移源，Host 路由不可用时退回纯本机模式。
    var keywordPushTimer = null;

    function writeKeywordConfig(config) {
      try { window.localStorage.setItem(KEYWORD_KEY, JSON.stringify(config)); } catch (error) { /* ignore */ }
      // 输入框每敲一下都会走到这里：防抖 400ms 再推，别把 Host 当打字机。
      if (keywordPushTimer !== null) clearTimeout(keywordPushTimer);
      keywordPushTimer = setTimeout(function () {
        keywordPushTimer = null;
        try {
          fetch(KEYWORDS_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ groups: keywordConfig.groups })
          }).catch(function () { /* 写失败不影响本机高亮，下次改动会重推 */ });
        } catch (error) { /* ignore */ }
      }, 400);
    }

    function adoptKeywordConfig(groups) {
      keywordConfig = normalizeKeywordGroups({ groups: groups });
      try { window.localStorage.setItem(KEYWORD_KEY, JSON.stringify(keywordConfig)); } catch (error) { /* ignore */ }
      applyKeywordHighlight();
    }

    /** 启动时问一次 Host：有配置就以它为准，没有就把本机旧配置推上去。 */
    function loadKeywordConfig() {
      var hadLocal = hasKeywords();
      var request;
      try {
        request = fetch(KEYWORDS_URL, { cache: 'no-store' });
      } catch (error) { return; }
      request
        .then(function (response) {
          if (response.status === 404) return null;
          if (!response.ok) throw new Error('HTTP ' + response.status);
          return response.json();
        })
        .then(function (payload) {
          var serverGroups = payload && payload.groups;
          if (serverGroups && serverGroups.length) {
            var next = normalizeKeywordGroups(payload);
            if (JSON.stringify(next) !== JSON.stringify(keywordConfig)) adoptKeywordConfig(serverGroups);
            return;
          }
          if (hadLocal) writeKeywordConfig(keywordConfig);
        })
        .catch(function () { /* 老版本宿主没有这个路由：继续用本机配置 */ });
    }

    function splitWords(text) {
      var parts = String(text === undefined || text === null ? '' : text).split(/[\n,，;；、]+/);
      var words = [];
      var seen = {};
      for (var index = 0; index < parts.length; index += 1) {
        var word = parts[index].trim();
        if (word === '' || word.length > MAX_WORD_LENGTH) continue;
        var key = word.toLowerCase();
        if (seen[key]) continue;
        seen[key] = true;
        words.push(word);
        if (words.length >= MAX_WORDS_PER_GROUP) break;
      }
      return words;
    }

    var keywordConfig = readKeywordConfig();

    function keywordRules() {
      var rules = [];
      for (var index = 0; index < keywordConfig.groups.length; index += 1) {
        var group = keywordConfig.groups[index];
        if (!group || !group.on) continue;
        var words = splitWords(group.words);
        for (var cursor = 0; cursor < words.length; cursor += 1) {
          rules.push({ word: words[cursor], group: index + 1 });
        }
      }
      return rules;
    }

    function hasKeywords() {
      for (var index = 0; index < keywordConfig.groups.length; index += 1) {
        var group = keywordConfig.groups[index];
        if (group && group.on && splitWords(group.words).length > 0) return true;
      }
      return false;
    }

    // 命中任意关键词就把整条模型名整体上色：只在名字节点上打 data-dcc-kw
    // 属性，由 CSS 负责着色。不拆文本节点，所以不会吃掉品牌图标，也不
    // 需要在每次刷新后把碎片 normalize 回去。
    function groupOfName(text, rules) {
      if (!text) return 0;
      var lower = text.toLowerCase();
      var best = 0;
      for (var index = 0; index < rules.length; index += 1) {
        var needle = rules[index].word.toLowerCase();
        if (!needle || lower.indexOf(needle) < 0) continue;
        // 同一条名字命中多组时组号小的优先（用户按组排过优先级）：
        // "deepseek V4.1-Flash" 同时命中 V4.1 和 flash，应算第 1 组，
        // 不能被更长的 flash 抢到第 3 组去。
        if (best === 0 || rules[index].group < best) best = rules[index].group;
      }
      return best;
    }

    function applyKeywordHighlight() {
      // 高亮的是主题自己的模型名节点；没启用 claude-style 时不碰宿主 DOM。
      if (!claudeActive) return;
      var rows = document.querySelectorAll('[data-dsh-claude-provider][data-dsh-claude-model]');
      if (rows.length === 0) return;
      // 没配关键词时 rules 为空，循环里会顺手把上一次的着色摘掉。
      var rules = hasKeywords() ? keywordRules() : [];
      for (var index = 0; index < rows.length; index += 1) {
        var line = rows[index].querySelector('.dsh-claude-model-line');
        if (!line) continue;
        var nameNode = line.querySelector('.dsh-claude-model-name') || line;
        var group = rules.length > 0 ? groupOfName(nameNode.textContent || '', rules) : 0;
        if (group > 0) {
          if (nameNode.getAttribute('data-dcc-kw') !== String(group)) nameNode.setAttribute('data-dcc-kw', String(group));
        } else if (nameNode.hasAttribute('data-dcc-kw')) {
          nameNode.removeAttribute('data-dcc-kw');
        }
      }
    }

    function numberOrNull(value) {
      return typeof value === 'number' && isFinite(value) ? value : null;
    }

    function fmt(value) {
      if (typeof value !== 'number' || !isFinite(value)) return '—';
      var rounded = Math.round(value * 100) / 100;
      return rounded.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
    }

    // ── 限流 / 排队 ───────────────────────────────────────────────────────────
    // 三个连接器都把「最近一次可用性探测」放在 pool.accounts[].probe：
    //   { outcome, atMs, retryAtMs?, retrySource?, modelId?, queue?, message? }
    // outcome 由各自的 exclusionOf() 判定，只有这几种代表「现在用不了」；
    // 其余（ok / unavailable / failed / 证书类）不是限流，这里不画。
    var LIMIT_KINDS = {
      'rate-limited': { label: '限流', tone: 'warn' },
      'model-busy': { label: '拥堵', tone: 'warn' },
      queued: { label: '排队', tone: 'info' },
      'out-of-credit': { label: '耗尽', tone: 'info' }
    };

    // 剩余时间压成一个能塞进 11px 行的短标签：25m / 2h13 / 3d。
    // 收起态一行只有 228px，还挤着两枚徽标和两个数：倒计时只给到「大约多久」，
    // 16h20 → 16h。精确到分钟的意义在 title 里（完整时间）。
    function roughCountdown(ms) {
      if (!(ms > 0)) return '';
      var minutes = Math.ceil(ms / 60000);
      if (minutes < 60) return minutes + 'm';
      var hours = Math.round(minutes / 60);
      if (hours < 24) return hours + 'h';
      return Math.round(hours / 24) + 'd';
    }

    function countdown(ms) {
      if (!(ms > 0)) return '';
      var minutes = Math.ceil(ms / 60000);
      if (minutes < 60) return minutes + 'm';
      var hours = Math.floor(minutes / 60);
      var rest = minutes % 60;
      if (hours < 24) return rest === 0 ? hours + 'h' : hours + 'h' + rest;
      return Math.ceil(hours / 24) + 'd';
    }

    // 重置时刻写成本地时钟；跨天的补上日期，免得「20:41」被读成今天。
    function untilText(untilMs, nowMs) {
      var at = new Date(untilMs);
      var now = new Date(nowMs);
      var clock = String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0');
      if (at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate()) return clock;
      return (at.getMonth() + 1) + '-' + at.getDate() + ' ' + clock;
    }

    // 一个账号当前的限流结论；冷却已过或压根没限流就返回 null。
    // 限流（rate-limited / model-busy / queued）是免费额度用得太多才有的结论：
    // Trae 国内版全是按次计费的付费模型，压根不会因为「用太频繁」被限流，
    // 拿它的账号去算「未限流 / 限流」只是空会诊。所以只有**有免费模型**的渠道
    // 才参与限流统计；账号级的硬结论（配额耗尽、凭据被拒）不受这条限制，
    // 那种情况连付费模型也调不动。
    var ACCOUNT_LEVEL_LIMITS = { 'out-of-credit': true, 'credential-rejected': true, 'account-restricted': true };

    function sourceHasFreeModel(block) {
      var models = block && block.models ? block.models : [];
      for (var index = 0; index < models.length; index += 1) {
        // readModels 把 upstream 的 creditMultiplier 归一成 rate：0 就是免费模型。
        var rate = models[index] ? models[index].rate : null;
        if (typeof rate === 'number' && rate === 0) return true;
      }
      return false;
    }

    function countLimitFor(account, capable) {
      if (!account || !account.limit) return false;
      if (capable) return true;
      return ACCOUNT_LEVEL_LIMITS[account.limit.kind] === true;
    }

    function limitOfAccount(account, nowMs) {
      var probe = account && account.probe && typeof account.probe === 'object' ? account.probe : null;
      var outcome = probe && typeof probe.outcome === 'string' ? probe.outcome : null;
      var kind = outcome && LIMIT_KINDS[outcome] ? LIMIT_KINDS[outcome] : null;
      var exclusive = typeof account.excludedBy === 'string' ? account.excludedBy : null;
      // excludedBy 是池子自己的结论：probe 字段被裁剪时它仍说明「这个账号现在不能用」。
      if (!kind && exclusive && LIMIT_KINDS[exclusive]) kind = LIMIT_KINDS[exclusive];
      if (!kind) return null;
      var until = probe ? numberOrNull(probe.retryAtMs) : null;
      // 冷却过了就不再画：连接器下一次探测会自己把 outcome 翻成 ok。
      if (until !== null && until <= nowMs) return null;
      var queue = probe && probe.queue && typeof probe.queue === 'object' ? probe.queue : null;
      var queueCount = queue ? numberOrNull(queue.queueCount) : null;
      var modelId = probe && typeof probe.modelId === 'string' ? probe.modelId : null;
      var message = probe && typeof probe.message === 'string' ? probe.message : '';
      // 上游的 message 是一整段 JSON 信封，标题里只要那句人话。
      var human = '';
      var msgMatch = /"msg"\s*:\s*"([^"]+)"/.exec(message);
      if (msgMatch) human = msgMatch[1];
      else if (message !== '' && message.indexOf('{') !== 0) human = message;
      var lines = [kind.label + (modelId ? ' · 这台模型：' + modelId : '')];
      if (until !== null) lines.push(untilText(until, nowMs) + ' 重置（' + countdown(until - nowMs) + '后）');
      if (queueCount !== null && queueCount > 0) lines.push('队列 ' + queueCount);
      if (human) lines.push(human);
      return {
        kind: outcome || exclusive,
        label: kind.label,
        tone: kind.tone,
        atMs: probe ? numberOrNull(probe.atMs) : null,
        untilMs: until,
        short: kind.label + (until !== null ? ' ' + countdown(until - nowMs) : ''),
        title: lines.join('\n')
      };
    }

    function readAccounts(source, data) {
      var accounts = [];
      var pool = data && data.pool && Array.isArray(data.pool.accounts) ? data.pool.accounts : [];
      for (var index = 0; index < pool.length; index += 1) {
        var account = pool[index];
        if (!account || typeof account !== 'object') continue;
        var name = typeof account.accountName === 'string' && account.accountName !== ''
          ? account.accountName
          : (typeof account.accountId === 'string' && account.accountId !== '' ? account.accountId : '未命名账号');
        accounts.push({
          name: name,
          credits: numberOrNull(account.credits),
          expiringSoon: numberOrNull(account.expiringSoon),
          current: account.current === true,
          regionLabel: source.regionLabel,
          // 限流结论来自 probe；member===false 的账号不参与服务，模型级
          // 判定（见 buildModelLimits）会跳过它们。
          member: account.member !== false,
          limit: limitOfAccount(account, Date.now()),
          probeModelId: account.probe && typeof account.probe.modelId === 'string' ? account.probe.modelId : null
        });
      }
      // 少数区域只投影当前账号（没有 pool）：退回到顶层 credits。
      if (accounts.length === 0) {
        var credits = data && data.credits && typeof data.credits === 'object' ? data.credits : null;
        var total = credits ? numberOrNull(credits.total) : null;
        if (total !== null) {
          accounts.push({
            name: typeof data.accountName === 'string' && data.accountName !== '' ? data.accountName : '当前账号',
            credits: total,
            expiringSoon: numberOrNull(credits.expiringSoon),
            current: true,
            regionLabel: source.regionLabel,
            member: true,
            limit: null,
            probeModelId: null
          });
        }
      }
      return accounts;
    }

    // ── 模型列表里的促销标签 ──────────────────────────────────────────────────
    // 三个连接器都在自己的 `/usage` 里发布了模型目录，倍率已经由它们拼进
    // `name`（` · x0.00`），促销则以结构化字段给出：
    //   workbuddy → models[].promos[]（badge / hover / schedule / discount / priority）
    //   qoder     → models[].promotion（badge.zh|en / description / window / timeZone）
    //   trae      → 两者都没有，只有 id/name/contextWindow
    // 这里只负责把它们换算成一颗胶囊，不改写主题自己的任何节点。

    function readModels(data) {
      var models = data && Array.isArray(data.models) ? data.models : [];
      var out = [];
      for (var index = 0; index < models.length; index += 1) {
        var raw = models[index];
        if (!raw || typeof raw !== 'object') continue;
        // qoder 的模型主键是 `key`，workbuddy / trae 是 `id`。
        var id = typeof raw.id === 'string' ? raw.id : (typeof raw.key === 'string' ? raw.key : '');
        if (id === '') continue;
        out.push({
          id: id,
          rate: numberOrNull(raw.creditMultiplier),
          promos: Array.isArray(raw.promos) ? raw.promos : null,
          promotion: raw.promotion && typeof raw.promotion === 'object' ? raw.promotion : null,
          activityDiscount: raw.activityDiscount && typeof raw.activityDiscount === 'object' ? raw.activityDiscount : null
        });
      }
      return out;
    }

    function minutesOfClock(value) {
      if (typeof value !== 'string') return null;
      var match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
      if (!match) return null;
      var hour = Number(match[1]);
      var minute = Number(match[2]);
      if (!isFinite(hour) || !isFinite(minute) || hour > 23 || minute > 59) return null;
      return hour * 60 + minute;
    }

    // 按时区取「当天第几分钟」。读不懂的时区返回 null（判不了就不画），
    // 绝不退回浏览器时区——那会让一个跨零点窗口在别的时区错位几小时。
    function zonedMinutes(nowMs, timeZone) {
      try {
        var parts = new Intl.DateTimeFormat('en-US', {
          timeZone: timeZone || 'Asia/Shanghai',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23'
        }).formatToParts(new Date(nowMs));
        var hour = 0;
        var minute = 0;
        for (var index = 0; index < parts.length; index += 1) {
          if (parts[index].type === 'hour') hour = Number(parts[index].value);
          else if (parts[index].type === 'minute') minute = Number(parts[index].value);
        }
        if (!isFinite(hour) || !isFinite(minute)) return null;
        return hour * 60 + minute;
      } catch (error) { return null; }
    }

    function withinDailyWindows(windows, nowMinutes) {
      for (var index = 0; index < windows.length; index += 1) {
        var start = minutesOfClock(windows[index] && windows[index].start);
        var end = minutesOfClock(windows[index] && windows[index].end);
        if (start === null || end === null) continue;
        if (start === end) return true;
        if (end > start) {
          if (nowMinutes >= start && nowMinutes < end) return true;
        } else if (nowMinutes >= start || nowMinutes < end) return true;
      }
      return false;
    }

    // 促销自身的有效期（validFrom / validUntil），validUntil 是开区间。
    function promoWithinAbsoluteWindow(promo, nowMs) {
      var schedule = promo.schedule;
      if (!schedule) return true;
      if (typeof schedule.validFrom === 'number' && nowMs < schedule.validFrom) return false;
      if (typeof schedule.validUntil === 'number' && nowMs >= schedule.validUntil) return false;
      return true;
    }

    // 促销的每日时段；没有时段就是全时段，「时段发过但读不懂」一律视为未生效。
    function promoWithinDailyWindow(promo, nowMs) {
      var schedule = promo.schedule;
      if (!schedule) return true;
      if (schedule.dailyUnusable === true) return false;
      if (!Array.isArray(schedule.daily) || schedule.daily.length === 0) return true;
      var nowMinutes = zonedMinutes(nowMs, schedule.timezone);
      if (nowMinutes === null) return false;
      return withinDailyWindows(schedule.daily, nowMinutes);
    }

    function promoActiveAt(promo, nowMs) {
      return promoWithinAbsoluteWindow(promo, nowMs) && promoWithinDailyWindow(promo, nowMs);
    }

    function promoPriorityOrder(a, b) {
      var diff = (b.priority || 0) - (a.priority || 0);
      if (diff !== 0) return diff;
      if (a.source === b.source) return 0;
      return a.source === 'promotion' ? -1 : 1;
    }

    // 取当前应当挂出来的那条促销：先找「确实在跑」的，再回落到不声张
    // activeOnly 的常驻类（Pro Only / 订阅优先这种没有时段的规则）。
    function selectPromoBadge(promos, nowMs) {
      if (!Array.isArray(promos) || promos.length === 0) return null;
      var sorted = promos.slice().sort(promoPriorityOrder);
      var index;
      for (index = 0; index < sorted.length; index += 1) {
        var promo = sorted[index];
        if (!promo || typeof promo !== 'object') continue;
        if (promo.schedule !== undefined && promoActiveAt(promo, nowMs)) return promo;
      }
      for (index = 0; index < sorted.length; index += 1) {
        var fallback = sorted[index];
        if (!fallback || typeof fallback !== 'object') continue;
        var badge = fallback.badge;
        if (badge && badge.display === 'activeOnly') continue;
        if (fallback.schedule && fallback.schedule.dailyUnusable === true) continue;
        if (promoWithinAbsoluteWindow(fallback, nowMs)) return fallback;
      }
      return null;
    }

    function promoBadgeColor(promo) {
      var color = promo && promo.badge && typeof promo.badge.color === 'string' ? promo.badge.color : null;
      return color && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color) ? color : null;
    }

    // 上游给的是品牌色，这里换算成我们能用的两个色调档：暖色偏提醒、冷色偏信息。
    function promoBadgeTone(promo) {
      var color = promoBadgeColor(promo);
      if (!color) return null;
      var hex = color.replace('#', '');
      if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      if (hex.length !== 6) return null;
      var r = parseInt(hex.slice(0, 2), 16);
      var g = parseInt(hex.slice(2, 4), 16);
      var b = parseInt(hex.slice(4, 6), 16);
      if (!isFinite(r) || !isFinite(g) || !isFinite(b)) return null;
      if (g > r + 24 && g > b + 24) return null;
      if (b > r + 24 && b > g + 8) return 'info';
      if (r > b + 24) return 'warm';
      return null;
    }

    function badgeText(badge, language) {
      if (!badge || typeof badge !== 'object') return null;
      var primary = language === 'en' ? badge.labelEn || badge.en : badge.label || badge.zh;
      var secondary = language === 'en' ? badge.zh || badge.label : badge.en || badge.labelEn;
      var text = primary || secondary;
      return typeof text === 'string' && text !== '' ? text : null;
    }

    function promoHoverText(promo, language) {
      var hover = promo.hover;
      if (!hover || typeof hover !== 'object') return '';
      var text = language === 'en' ? hover.textEn || hover.textZh : hover.textZh || hover.textEn;
      return typeof text === 'string' ? text : '';
    }

    function qoderPromoTag(promo, nowMs) {
      if (promo.windowUnreadable === true) return null;
      var text = badgeText(promo.badge, 'zh');
      if (!text) return null;
      var window = promo.window && typeof promo.window === 'object' ? promo.window : null;
      if (!window) return promo.active === true ? { text: text, tone: null, color: null, title: qoderPromoHover(promo) } : null;
      var start = numberOrNull(window.startMinute);
      var end = numberOrNull(window.endMinute);
      if (start === null) start = minutesOfClock(window.start);
      if (end === null) end = minutesOfClock(window.end);
      if (start === null || end === null) return null;
      if (start !== end) {
        var nowMinutes = zonedMinutes(nowMs, promo.timeZone || 'Asia/Shanghai');
        if (nowMinutes === null) return null;
        var inside = start < end
          ? nowMinutes >= start && nowMinutes < end
          : nowMinutes >= start || nowMinutes < end;
        if (!inside) return null;
      }
      return { text: text, tone: null, color: null, title: qoderPromoHover(promo) };
    }

    function qoderPromoHover(promo) {
      var parts = [];
      var description = promo.description && typeof promo.description === 'object' ? promo.description.zh || promo.description.en : promo.description;
      if (typeof description === 'string' && description !== '') parts.push(description);
      var window = promo.window;
      if (window && window.start && window.end) {
        parts.push(window.start + '–' + window.end + (promo.timeZone ? ' (' + promo.timeZone + ')' : ''));
      }
      return parts.join(' · ');
    }

    // ── Trae 的活动折扣 ───────────────────────────────────────────────────────
    // trae 的促销既不在 promos 也不在 promotion，而是 `activityDiscount`：
    //   current = 当前生效的档（discountType 非 none 才算在跑）
    //   offPeak = 闲时档（windows 里按周几 + 分钟判窗）
    //   member  = 会员价，只有比当前档更便宜才值得说
    // 复刻它自己 `selectTraePromoBadge` 的判定顺序：先看 current，再看闲时窗口。
    var WEEKDAY_INDEX = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

    function zonedClock(nowMs, timeZone) {
      try {
        var parts = new Intl.DateTimeFormat('en-US', {
          timeZone: timeZone || 'Asia/Shanghai',
          weekday: 'short',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23'
        }).formatToParts(new Date(nowMs));
        var weekday = 0;
        var hour = -1;
        var minute = -1;
        for (var index = 0; index < parts.length; index += 1) {
          if (parts[index].type === 'weekday') weekday = WEEKDAY_INDEX[parts[index].value] || 0;
          else if (parts[index].type === 'hour') hour = Number(parts[index].value);
          else if (parts[index].type === 'minute') minute = Number(parts[index].value);
        }
        if (weekday === 0 || hour < 0 || minute < 0) return null;
        if (!isFinite(hour) || !isFinite(minute)) return null;
        return { weekday: weekday, minutes: (hour % 24) * 60 + minute };
      } catch (error) { return null; }
    }

    function traeDiscountOf(price) {
      if (!price || typeof price !== 'object') return null;
      if (typeof price.discountPercent === 'number' && isFinite(price.discountPercent)) return price.discountPercent;
      var before = numberOrNull(price.beforeRate);
      var rate = numberOrNull(price.rate);
      if (before === null || rate === null) return null;
      if (before <= 0 || rate >= before) return null;
      return Math.round((rate / before) * 100);
    }

    function traeKindOf(discount) {
      var key = typeof discount.subKey === 'string' ? discount.subKey : '';
      if (key.indexOf('off_peak') >= 0) return 'offPeak';
      if (key.indexOf('subsidy') >= 0) return 'subsidy';
      if (key.indexOf('limited') >= 0) return 'limited';
      var type = discount.current && typeof discount.current.discountType === 'string' ? discount.current.discountType : '';
      if (type.indexOf('off') >= 0) return 'offPeak';
      if (type.indexOf('limited') >= 0) return 'limited';
      return 'subsidy';
    }

    function traeRunningWindow(discount, nowMs) {
      var offPeak = discount.offPeak;
      if (!offPeak || !Array.isArray(offPeak.windows) || offPeak.windows.length === 0) return null;
      var zone = offPeak.timeZone || 'Asia/Shanghai';
      var clock = zonedClock(nowMs, zone);
      if (!clock && zone !== 'Asia/Shanghai') clock = zonedClock(nowMs, 'Asia/Shanghai');
      if (!clock) return null;
      for (var index = 0; index < offPeak.windows.length; index += 1) {
        var window = offPeak.windows[index];
        if (!window) continue;
        var days = Array.isArray(window.weekdays) ? window.weekdays : [];
        if (days.indexOf(clock.weekday) < 0) continue;
        var start = numberOrNull(window.startMinute);
        var end = numberOrNull(window.endMinute);
        if (start === null || end === null) continue;
        if (clock.minutes >= start && clock.minutes < end) return window;
      }
      return null;
    }

    // 折扣百分比 → 中文「折」：50 → 5，25 → 2.5。
    function traeZhe(percent) {
      var zhe = Math.round(percent * 10) / 100;
      return Number.isInteger(zhe) ? String(zhe) : zhe.toFixed(1);
    }

    function traePromoTag(discount, nowMs) {
      if (!discount) return null;
      var current = discount.current;
      if (current) {
        var type = typeof current.discountType === 'string' ? current.discountType : 'none';
        var before = numberOrNull(current.beforeRate);
        var rate = numberOrNull(current.rate);
        var running = type !== 'none' && (before === null || rate === null || rate < before);
        if (running) {
          var percent = traeDiscountOf(current);
          if (percent !== null) return traeTagOf(traeKindOf(discount), percent);
        }
      }
      var window = traeRunningWindow(discount, nowMs);
      if (window) {
        var offPeak = discount.offPeak;
        var offPercent = offPeak ? traeDiscountOf(offPeak) : null;
        if (offPercent !== null) return traeTagOf('offPeak', offPercent, window);
      }
      return null;
    }

    function traeTagOf(kind, percent, window) {
      var zhe = traeZhe(percent);
      var text = kind === 'limited' ? '限时 ' + zhe + ' 折' : (kind === 'offPeak' ? '闲时 ' + zhe + ' 折' : zhe + ' 折');
      var parts = [text];
      if (window && typeof window.startMinute === 'number' && typeof window.endMinute === 'number') {
        parts.push(clockText(window.startMinute) + '–' + clockText(window.endMinute));
      }
      return {
        text: text,
        tone: kind === 'offPeak' ? 'info' : 'warm',
        color: null,
        title: '闲时/活动折扣：按 ' + zhe + ' 折计费' + (parts.length > 1 ? '（' + parts[1] + '）' : '')
      };
    }

    function clockText(minutes) {
      var hour = Math.floor(minutes / 60);
      var minute = minutes % 60;
      return (hour < 10 ? '0' : '') + hour + ':' + (minute < 10 ? '0' : '') + minute;
    }

    // 一颗模型行胶囊：文案 + 色调 + 悬停说明。
    function modelTagOf(model, nowMs) {
      var promo = selectPromoBadge(model.promos, nowMs);
      if (promo) {
        var text = badgeText(promo.badge, 'zh');
        if (text) {
          return {
            text: text,
            tone: promoBadgeColor(promo) ? null : promoBadgeTone(promo),
            color: promoBadgeColor(promo),
            title: promoHoverText(promo, 'zh')
          };
        }
      }
      if (model.promotion) {
        var qoderTag = qoderPromoTag(model.promotion, nowMs);
        if (qoderTag) return qoderTag;
      }
      if (model.activityDiscount) {
        var traeTag = traePromoTag(model.activityDiscount, nowMs);
        if (traeTag) return traeTag;
      }
      // 倍率就是 0、又没有任何促销说明的模型，直接标成免费。
      if (model.rate === 0) return { text: '免费', tone: 'info', color: null, title: '该模型当前按 0 倍率计费' };
      return null;
    }

    // `/usage` 只回「已启用」的少数模型，而模型选择器里列的是完整目录。
    // 完整目录走连接器自己的 `models/refresh`（POST，loopback 校验；只列模型，
    // 不消耗额度 —— 消耗额度的是 `models/test`）。拿它补全 trae 组的标签。
    var TRAE_CATALOG_URL = '/plugins/dsh-connect-trae/models/refresh?region=cn';
    // 这个接口会去上游拉目录，别跟着 2 分钟的积分轮询跑：缓存半小时，
    // 手动点刷新时才真正重取。
    var TRAE_CATALOG_TTL_MS = 30 * 60000;
    var traeCatalogCache = null;

    async function readTraeCatalog(force) {
      var nowMs = Date.now();
      if (!force && traeCatalogCache && nowMs - traeCatalogCache.at < TRAE_CATALOG_TTL_MS) {
        return traeCatalogCache.models;
      }
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = controller ? setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS) : null;
      try {
        var response = await fetch(TRAE_CATALOG_URL, {
          method: 'POST',
          credentials: 'same-origin',
          signal: controller ? controller.signal : undefined
        });
        if (!response || !response.ok) return traeCatalogCache ? traeCatalogCache.models : [];
        var data = await response.json();
        var models = readModels(data);
        if (models.length > 0) traeCatalogCache = { at: Date.now(), models: models };
        return models;
      } catch (error) {
        return traeCatalogCache ? traeCatalogCache.models : [];
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    // 模型级别的限流，只有「这台模型现在真的用不了」才画标记 —— 每一行都挂
    // 一颗橙胶囊会把真正的问题淹掉。两条来源：
    //   1. probe.modelId：所有探测过这台模型的账号都在限流 → 整体不可用；
    //   2. workbuddy 的 busyLevels[modelId]：上游按模型报的拥堵档位。
    // 渠道级兜底结论的有效期：超过这个时长的 probe 不再用来给整组模型盖戳。
    var SOURCE_WIDE_TTL_MS = 30 * 60 * 1000;
    var BUSY_LEVELS = {
      congested: { label: '极度拥堵', weight: 3 },
      unavailable: { label: '不可用', weight: 3 },
      busy: { label: '轻微拥堵', weight: 2 }
    };

    function buildModelLimits(results, nowMs) {
      var out = {};
      for (var index = 0; index < results.length; index += 1) {
        var source = SOURCES[index];
        var result = results[index];
        if (!source || !source.provider || !result || !result.ok) continue;
        var models = result.models || [];
        var busy = result.busyLevels && typeof result.busyLevels === 'object' ? result.busyLevels : {};
        // 渠道级兜底：探测结论没带 modelId（例如 trae 国际版整账号 SOLO 配额耗尽），
        // 但会员账号已经一个不剩 —— 那就不是某台模型的事，这个渠道的模型全都起不来。
        // 反过来只要有一个账号报了具体 modelId，就说明是模型级的，别一竿子打翻。
        var members = [];
        var unattributed = 0;
        for (var memberIndex = 0; memberIndex < result.accounts.length; memberIndex += 1) {
          var memberAccount = result.accounts[memberIndex];
          if (memberAccount.member === false) continue;
          members.push(memberAccount);
          if (memberAccount.limit && !memberAccount.probeModelId) unattributed += 1;
        }
        var sourceWide = null;
        // 这条兜底只认「刚刚测过」的结论：probe 可能停在几个小时前的失败上，
        // 拿它给整组模型盖戳会把已经恢复的渠道一直画成不可用。
        var freshAt = nowMs - SOURCE_WIDE_TTL_MS;
        if (members.length > 0 && unattributed === members.length) {
          var wideLabel = members[0].limit ? members[0].limit.label : null;
          var wideSoonest = null;
          for (var wideIndex = 0; wideIndex < members.length; wideIndex += 1) {
            var wideLimit = members[wideIndex].limit;
            if (!wideLimit) { wideLabel = null; break; }
            if (wideLimit.atMs === null || wideLimit.atMs < freshAt) { wideLabel = null; break; }
            if (wideLimit.untilMs !== null && (wideSoonest === null || wideLimit.untilMs < wideSoonest)) wideSoonest = wideLimit.untilMs;
          }
          if (wideLabel) {
            sourceWide = {
              label: wideLabel,
              short: wideLabel + (wideSoonest !== null ? ' ' + countdown(wideSoonest - nowMs) : ''),
              tone: members[0].limit.tone || 'warn',
              title: '这个渠道的 ' + members.length + ' 个会员账号都不可用' +
                (wideSoonest !== null ? '，最早 ' + untilText(wideSoonest, nowMs) + ' 恢复' : '')
            };
          }
        }
        for (var modelIndex = 0; modelIndex < models.length; modelIndex += 1) {
          var model = models[modelIndex];
          var key = source.provider + '\u0000' + model.id;
          // 按模型聚合探测结论：这台模型下「被试过」与「被试出来不能用」的账号数。
          var tested = 0;
          var limited = 0;
          var soonest = null;
          var label = null;
          for (var accountIndex = 0; accountIndex < result.accounts.length; accountIndex += 1) {
            var account = result.accounts[accountIndex];
            if (account.probeModelId !== model.id) continue;
            if (account.member === false) continue;
            tested += 1;
            if (!account.limit) continue;
            limited += 1;
            if (label === null) label = account.limit.label;
            if (account.limit.untilMs !== null && (soonest === null || account.limit.untilMs < soonest)) soonest = account.limit.untilMs;
          }
          if (tested > 0 && limited === tested) {
            out[key] = {
              label: label || '限流',
              short: (label || '限流') + (soonest !== null ? ' ' + countdown(soonest - nowMs) : ''),
              tone: 'warn',
              title: (tested === 1
                ? '探测过的账号在这台模型上被限流'
                : '这台模型上 ' + tested + ' 个账号都被限流') +
                (soonest !== null ? '，最早 ' + untilText(soonest, nowMs) + ' 恢复' : '')
            };
            continue;
          }
          if (sourceWide) {
            out[key] = sourceWide;
            continue;
          }
          var level = typeof busy[model.id] === 'string' ? busy[model.id] : null;
          var levelInfo = level && BUSY_LEVELS[level] ? BUSY_LEVELS[level] : null;
          if (levelInfo) {
            out[key] = {
              label: levelInfo.label,
              short: levelInfo.label,
              tone: levelInfo.weight >= 3 ? 'warn' : 'info',
              title: '上游报的拥堵档位：' + levelInfo.label
            };
          }
        }
      }
      return out;
    }

    function buildModelTags(results, extras) {
      var tags = {};
      var nowMs = Date.now();
      var lists = [];
      for (var index = 0; index < results.length; index += 1) {
        var source = SOURCES[index];
        var result = results[index];
        if (!source || !source.provider || !result || !result.ok || !result.models) continue;
        lists.push({ provider: source.provider, models: result.models });
      }
      for (var extraIndex = 0; extras && extraIndex < extras.length; extraIndex += 1) {
        var extra = extras[extraIndex];
        if (!extra || !extra.provider || !Array.isArray(extra.models) || extra.models.length === 0) continue;
        lists.push({ provider: extra.provider, models: extra.models });
      }
      for (var listIndex = 0; listIndex < lists.length; listIndex += 1) {
        var provider = lists[listIndex].provider;
        var models = lists[listIndex].models;
        for (var modelIndex = 0; modelIndex < models.length; modelIndex += 1) {
          var model = models[modelIndex];
          var tag = modelTagOf(model, nowMs);
          if (tag) tags[provider + '\u0000' + model.id] = tag;
        }
      }
      return tags;
    }

    // 连接器会把倍率拼进模型名（` · x0.00`）。`更多模型` 子面板里绝大多数
    // 分组来自我们没读 usage 的 provider（SiliconFlow / zai-org / moonshotai…），
    // 那些行在 modelTags 里查不到；倍率是 0 的一律按免费标出来。
    function freeTagFromName(line) {
      var nameNode = line.querySelector('.dsh-claude-model-name');
      var text = nameNode ? nameNode.textContent || '' : '';
      var match = /·\s*x\s*(\d+(?:\.\d+)?)/.exec(text);
      if (!match) return null;
      var rate = Number(match[1]);
      if (!isFinite(rate) || rate !== 0) return null;
      return { text: '免费', tone: 'info', color: null, title: '该模型当前按 0 倍率计费' };
    }

    // 主题的行元素带 data-dsh-claude-provider / data-dsh-claude-model（由主题补丁
    // 写入）。往 `.dsh-claude-model-line` 末尾追一颗胶囊；胶囊用 dcc-* 类名，
    // 主题的 sweep() 只清理它自己认识的选择器，因此不会把我们这棵节点删掉。
    var modelTags = null;
    // 模型级限流徽标（provider + model → {label, short, tone, title}）。
    // 和促销胶囊分开两份数据：促销是「便宜」，限流是「现在用不了」，两者的
    // 更新节奏和取舍都不同，混在一个 map 里会互相覆盖。
    var modelLimits = null;
    var applyingTags = false;

    // 同一行里可能有两颗胶囊（促销 + 限流），按类名各自维护，互不干扰。
    function syncChip(line, cls, tag) {
      var existing = line.querySelector('.' + cls);
      if (!tag) {
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        return;
      }
      if (existing) {
        if (existing.getAttribute('data-tag') === tag.text) {
          existing.title = tag.title || '';
          return;
        }
        if (existing.parentNode) existing.parentNode.removeChild(existing);
      }
      var chip = document.createElement('span');
      chip.className = cls;
      chip.setAttribute('data-tag', tag.text);
      if (tag.tone) chip.setAttribute('data-tone', tag.tone);
      if (tag.color) chip.style.setProperty('--dcc-mtag-color', tag.color);
      if (tag.title) chip.title = tag.title;
      chip.textContent = tag.text;
      line.appendChild(chip);
    }

    function applyModelTags() {
      // 促销/限流胶囊挂在主题的模型行上；没有 claude-style 时不生效。
      if (!claudeActive) return;
      if (applyingTags) return;
      if (!modelTags && !modelLimits) return;
      applyingTags = true;
      try {
        var rows = document.querySelectorAll('[data-dsh-claude-provider][data-dsh-claude-model]');
        for (var index = 0; index < rows.length; index += 1) {
          var row = rows[index];
          var line = row.querySelector('.dsh-claude-model-line');
          if (!line) continue;
          var key = row.getAttribute('data-dsh-claude-provider') + '\u0000' + row.getAttribute('data-dsh-claude-model');
          var tag = (modelTags && modelTags[key]) || freeTagFromName(line);
          syncChip(line, 'dcc-mtag', tag);
          var limit = modelLimits ? modelLimits[key] : null;
          // 限流胶囊只有「真的用不了」才有，数量远少于促销，排在它后面。
          syncChip(line, 'dcc-ltag', limit ? {
            text: limit.short || limit.label,
            tone: limit.tone || 'warn',
            title: limit.title
          } : null);
        }
      } finally {
        applyingTags = false;
      }
    }

    // ── 模型列表服务商分组头的积分 ────────────────────────────────────────────
    // 主题的模型选择器按 provider 分组，分组头是「名称 + 分割线」。这里把该
    // provider 下的积分余额贴到分割线右侧，切模型时不用再去开积分面板。
    //
    // provider id 与积分的对应关系：
    //   workbuddy / workbuddy-global / trae / trae-global / qoder / qoder-global
    //     → SOURCES 里同 provider 的账号池（国内/国际是两个独立池）
    //   其它 id（lobsterai / loomy / raccoon / minimax / zcode …）
    //     → our-free-model 的 `ofm:<渠道>` 分组，provider id 就是渠道 id
    // 没有积分来源的（deepseek-account / siliconflow / our-free-model /
    // dsh-opencode-go / dsh-opencode-free）不进 map，弹层自然不画。
    function poolTotal(block) {
      var accounts = block && block.accounts ? block.accounts : [];
      var credits = 0;
      var expiringSoon = 0;
      var known = 0;
      for (var index = 0; index < accounts.length; index += 1) {
        var account = accounts[index];
        var value = numberOrNull(account.credits);
        if (value !== null) {
          credits += value;
          known += 1;
        }
        var expiring = numberOrNull(account.expiringSoon);
        if (expiring !== null) expiringSoon += expiring;
      }
      return { credits: credits, expiringSoon: expiringSoon, accounts: accounts, known: known };
    }

    // 连接器只在对账路径上带账号级余额，池子的读数隔一段时间就被拿掉（留 null）。
    // 这时合计会变成 0 —— 那是「没读到」，不是「用完了」，宁可不画。
    function creditsKnown(total) {
      return total.accounts.length > 0 && total.known === total.accounts.length;
    }

    // 多账号时数字是合计数，title 里把每个账号摊开：面板收起态只给一个数，
    // 这里再给一次明细，免得「合计 5,558」和状态栏「当前账号 2,007」对不上。
    function providerCreditTitle(label, total) {
      var list = total.accounts || [];
      var title = label + (list.length > 0 ? ' · ' + list.length + ' 个账号' : '');
      title += '\n积分 ' + fmt(total.credits);
      if (list.length > 1) {
        var parts = [];
        for (var index = 0; index < list.length && index < 4; index += 1) {
          var account = list[index] || {};
          parts.push((account.current ? '✓ ' : '') + (account.name || '未命名账号') + ' ' + fmt(account.credits));
        }
        if (list.length > 4) parts.push('…');
        title += '\n' + parts.join(' · ');
      }
      if (total.expiringSoon > 0) title += '\n其中 ' + fmt(total.expiringSoon) + ' 即将过期';
      return title;
    }

    function providerCredits(state) {
      var out = {};
      var groups = state && state.groups ? state.groups : [];
      var byKey = {};
      var index;
      for (index = 0; index < groups.length; index += 1) {
        var group = groups[index];
        if (!group || !group.key) continue;
        byKey[group.key] = group;
      }
      // 直连渠道：一个 provider 对应一个区域的账号池。
      for (index = 0; index < SOURCES.length; index += 1) {
        var source = SOURCES[index];
        var pool = byKey[source.channel];
        if (!pool || !pool.blocks) continue;
        for (var blockIndex = 0; blockIndex < pool.blocks.length; blockIndex += 1) {
          var block = pool.blocks[blockIndex];
          if (!block || !block.ok || block.regionLabel !== source.regionLabel) continue;
          var total = poolTotal(block);
          if (!creditsKnown(total)) continue;
          out[source.provider] = {
            credits: total.credits,
            expiringSoon: total.expiringSoon,
            accounts: total.accounts.length,
            title: providerCreditTitle(source.channelLabel + ' ' + source.regionLabel, total)
          };
        }
      }
      // 豆包：单账号 /quota 看板，可用额度就是积分数。和直连渠道同口径。
      for (index = 0; index < groups.length; index += 1) {
        var doubaoGroup = groups[index];
        if (!doubaoGroup || doubaoGroup.key !== 'doubao' || !doubaoGroup.doubao) continue;
        var doubaoTotal = { credits: 0, expiringSoon: 0, accounts: [], known: 0 };
        var doubaoOk = false;
        for (var doubaoBlockIndex = 0; doubaoBlockIndex < (doubaoGroup.blocks || []).length; doubaoBlockIndex += 1) {
          var doubaoBlock = doubaoGroup.blocks[doubaoBlockIndex];
          if (!doubaoBlock || !doubaoBlock.ok) continue;
          doubaoOk = true;
          var doubaoPart = poolTotal(doubaoBlock);
          doubaoTotal.credits += doubaoPart.credits;
          doubaoTotal.expiringSoon += doubaoPart.expiringSoon;
          doubaoTotal.known += doubaoPart.known;
          doubaoTotal.accounts = doubaoTotal.accounts.concat(doubaoPart.accounts);
        }
        if (!doubaoOk || !creditsKnown(doubaoTotal)) continue;
        out.doubao = {
          credits: doubaoTotal.credits,
          expiringSoon: doubaoTotal.expiringSoon,
          accounts: doubaoTotal.accounts.length,
          title: providerCreditTitle(doubaoGroup.label || '豆包', doubaoTotal)
        };
      }
      // our-free-model 的渠道：分组 key 是 `ofm:<渠道>`，渠道 id 就是 provider id。
      // 直连渠道已经给过数的 id 不覆盖（同一个 id 时以直连账号池为准）。
      for (index = 0; index < groups.length; index += 1) {
        var ofm = groups[index];
        if (!ofm || !ofm.key || ofm.key.indexOf('ofm:') !== 0) continue;
        var id = ofm.key.slice(4);
        if (!id || out[id]) continue;
        var ofmTotal = { credits: 0, expiringSoon: 0, accounts: [], known: 0 };
        var ok = false;
        for (var ofmBlockIndex = 0; ofmBlockIndex < (ofm.blocks || []).length; ofmBlockIndex += 1) {
          var ofmBlock = ofm.blocks[ofmBlockIndex];
          if (!ofmBlock || !ofmBlock.ok) continue;
          ok = true;
          var part = poolTotal(ofmBlock);
          ofmTotal.credits += part.credits;
          ofmTotal.expiringSoon += part.expiringSoon;
          ofmTotal.known += part.known;
          ofmTotal.accounts = ofmTotal.accounts.concat(part.accounts);
        }
        if (!ok || !creditsKnown(ofmTotal)) continue;
        out[id] = {
          credits: ofmTotal.credits,
          expiringSoon: ofmTotal.expiringSoon,
          accounts: ofmTotal.accounts.length,
          title: providerCreditTitle(ofm.label || id, ofmTotal)
        };
      }
      return out;
    }

    var applyingProviderCredits = false;

    // 弹层每次打开/搜索都整块重建，不能只画一次；按 provider + 数值做幂等更新，
    // 这样每帧重扫也只是改文本，不会来回插删节点。
    function applyProviderCredits(state) {
      // 分组头的积分徽标是主题模型选择器里的节点；主题没启用就不画。
      if (!claudeActive) return;
      if (applyingProviderCredits) return;
      var credits = providerCredits(state || store.get());
      applyingProviderCredits = true;
      try {
        var sections = document.querySelectorAll('.dsh-claude-model-group-section');
        for (var index = 0; index < sections.length; index += 1) {
          var section = sections[index];
          var rule = section.querySelector('.dsh-claude-model-rule');
          if (!rule) continue;
          // 没有标题的 rule（当前服务商那一组是空标题）不画：只剩一条分割线配个
          // 数字，读者不知道这个数是哪家的。
          if (!rule.querySelector('.dsh-claude-model-rule-name')) {
            var orphan = rule.querySelector('.dcc-gcredits');
            if (orphan && orphan.parentNode) orphan.parentNode.removeChild(orphan);
            continue;
          }
          var row = section.querySelector('[data-dsh-claude-provider]');
          var provider = row ? row.getAttribute('data-dsh-claude-provider') : '';
          var info = provider ? credits[provider] : null;
          var chip = rule.querySelector('.dcc-gcredits');
          if (!info) {
            if (chip && chip.parentNode) chip.parentNode.removeChild(chip);
            continue;
          }
          var text = fmt(info.credits);
          if (chip && chip.getAttribute('data-provider') === provider && chip.getAttribute('data-value') === text) {
            chip.title = info.title;
            continue;
          }
          if (chip && chip.parentNode) chip.parentNode.removeChild(chip);
          chip = document.createElement('span');
          chip.className = 'dcc-gcredits';
          chip.setAttribute('data-provider', provider);
          chip.setAttribute('data-value', text);
          if (!(info.credits > 0)) chip.setAttribute('data-zero', 'true');
          chip.title = info.title;
          var unit = document.createElement('span');
          unit.textContent = '积分';
          var value = document.createElement('b');
          value.textContent = text;
          chip.appendChild(unit);
          chip.appendChild(value);
          rule.appendChild(chip);
        }
      } finally {
        applyingProviderCredits = false;
      }
    }

    // `/usage` 只在快照新鲜时带账号级余额：workbuddy 把这个读数挪到了
    // `/account-credits`（那个路由会真的去上游逐个账号读一次），快照过期后
    // `/usage` 里的 credits 就是 null —— 面板会显示「——」，分组合计会变成 0。
    // 这里只在「读到 null」时补一次，并把结果压 10 分钟（与快照的有效期同长），
    // 不因为一次轮询把上游账号读满。
    var ACCOUNT_CREDITS_TTL_MS = 10 * 60 * 1000;
    var accountCreditsReads = {};

    function accountCreditsOf(payload) {
      var rows = Array.isArray(payload)
        ? payload
        : (payload && Array.isArray(payload.accounts) ? payload.accounts : []);
      var out = {};
      for (var index = 0; index < rows.length; index += 1) {
        var row = rows[index] || {};
        var name = typeof row.accountName === 'string' && row.accountName !== ''
          ? row.accountName
          : (typeof row.id === 'string' ? row.id : '');
        if (name === '') continue;
        // workbuddy / qoder 叫 credits，trae 叫 generalAvailable。
        var value = numberOrNull(row.credits);
        if (value === null) value = numberOrNull(row.generalAvailable);
        if (value !== null) out[name] = value;
      }
      return out;
    }

    async function readAccountCredits(source) {
      var key = source.entry + '|' + source.region;
      var cached = accountCreditsReads[key];
      if (cached && Date.now() - cached.at < ACCOUNT_CREDITS_TTL_MS) return cached.byName;
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = controller ? setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS) : null;
      try {
        var response = await fetch(
          '/plugins/' + source.entry + '/account-credits?region=' + encodeURIComponent(source.region),
          { headers: { accept: 'application/json' }, signal: controller ? controller.signal : undefined }
        );
        if (!response.ok) return cached ? cached.byName : null;
        var payload = await response.json();
        var byName = accountCreditsOf(payload);
        accountCreditsReads[key] = { at: Date.now(), byName: byName };
        return byName;
      } catch (error) {
        return cached ? cached.byName : null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async function fillKnownCredits(source, accounts) {
      var missing = false;
      var index;
      for (index = 0; index < accounts.length; index += 1) {
        if (accounts[index].credits === null) { missing = true; break; }
      }
      if (!missing) return accounts;
      var byName = await readAccountCredits(source);
      if (!byName) return accounts;
      for (index = 0; index < accounts.length; index += 1) {
        var account = accounts[index];
        if (account.credits !== null) continue;
        var value = byName[account.name];
        if (typeof value === 'number') account.credits = value;
      }
      return accounts;
    }

    async function readSource(source) {
      var url = '/plugins/' + source.entry + '/usage?region=' + encodeURIComponent(source.region);
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = controller ? setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS) : null;
      try {
        var response = await fetch(url, {
          headers: { accept: 'application/json' },
          signal: controller ? controller.signal : undefined
        });
        if (!response.ok) {
          // 404 = 插件没装：外层据此跳过这一路数据，面板只提示安装；
          // 400 = 这一区域无效（例如 trae global），照旧静默隐藏。
          return {
            ok: false,
            missing: response.status === 404 || response.status === 400,
            missingPlugin: response.status === 404,
            reason: 'HTTP ' + response.status
          };
        }
        var data = await response.json();
        if (data && typeof data === 'object' && typeof data.error === 'string') {
          return { ok: false, missing: true, reason: data.error };
        }
        var accounts = readAccounts(source, data);
        await fillKnownCredits(source, accounts);
        return {
          ok: true,
          accounts: accounts,
          models: readModels(data),
          // workbuddy 独有：上游按模型报的拥堵档位（idle/normal/busy/congested/unavailable）。
          busyLevels: data && data.busyLevels && typeof data.busyLevels === 'object' ? data.busyLevels : null
        };
      } catch (error) {
        var timeout = error && error.name === 'AbortError';
        return { ok: false, missing: false, reason: timeout ? '读取超时' : '无法读取' };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    // ── our-free-model 的渠道 ─────────────────────────────────────────────────
    // 它的 channel pack 已经维护了 13 个渠道的账号与积分；设置页读的是连接服务
    // 的 `channel-pack` RPC，这里走同一条路，不重复实现任何取数。
    var ctxRef = null;

    function connectionOf() {
      try {
        if (ctxRef && ctxRef.connection && ctxRef.connection.rpc) return ctxRef.connection;
      } catch (error) { /* ignore */ }
      try {
        if (ctxRef && typeof ctxRef.get === 'function') {
          var viaGet = ctxRef.get('connection');
          if (viaGet && viaGet.rpc) return viaGet;
        }
      } catch (error) { /* ignore */ }
      return null;
    }

    async function channelRpc(method, payload, timeoutMs) {
      var connection = connectionOf();
      if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
        return { ok: false, reason: '宿主未提供连接服务' };
      }
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = controller ? setTimeout(function () { controller.abort(); }, timeoutMs || 25000) : null;
      try {
        var result = await connection.rpc.call(
          '/api',
          'channel-pack',
          { method: method, payload: payload || {} },
          controller ? controller.signal : undefined
        );
        if (result && result.ok === false) {
          var code = result.error && (result.error.code || result.error.message);
          return { ok: false, reason: code ? String(code) : '调用被拒绝' };
        }
        return { ok: true, value: result && result.value !== undefined ? result.value : null };
      } catch (error) {
        var aborted = error && error.name === 'AbortError';
        return { ok: false, reason: aborted ? '读取超时' : '读取失败' };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    function expiringOf(row) {
      var candidates = [row.expiring, row.expiringSoon, row.expiringBalance];
      if (row.extra && typeof row.extra === 'object') {
        candidates.push(row.extra.expiring, row.extra.expiringSoon, row.extra.expiringBalance);
      }
      for (var index = 0; index < candidates.length; index += 1) {
        var value = numberOrNull(candidates[index]);
        if (value !== null) return value;
      }
      return null;
    }

    // 「即将过期」的判定窗口：7 天。渠道各自的口径可能更短，但这里只做兜底汇总，
    // 用一个宽松窗口避免把 5 天后就作废的积分漏掉。
    var EXPIRING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

    // ofm 的 balance 是 {total, packages[], expiredTotal}，不是数字：直接
    // numberOrNull() 会得到 null，面板上就全成了 0。老版本可能返回纯数字，一并兼容。
    function ofmBalanceTotal(balance) {
      if (balance === null || balance === undefined) return null;
      var direct = numberOrNull(balance);
      if (direct !== null) return direct;
      if (typeof balance === 'object') {
        var total = numberOrNull(balance.total);
        if (total !== null) return total;
        var packages = Array.isArray(balance.packages) ? balance.packages : [];
        var sum = 0;
        var seen = false;
        for (var index = 0; index < packages.length; index += 1) {
          var remaining = numberOrNull(packages[index] && packages[index].remaining);
          if (remaining === null) continue;
          sum += remaining;
          seen = true;
        }
        return seen ? sum : null;
      }
      return null;
    }

    // 即将过期：优先用逐账号字段；ofm 只给 packages，就按「带过期时间且仍有效」的
    // 剩余量求和。没有过期时间的永久积分不计入。
    function ofmExpiring(balance) {
      if (balance === null || typeof balance !== 'object') return null;
      var direct = expiringOf(balance);
      if (direct !== null) return direct;
      var packages = Array.isArray(balance.packages) ? balance.packages : [];
      var sum = 0;
      var seen = false;
      for (var index = 0; index < packages.length; index += 1) {
        var pack = packages[index] || {};
        if (pack.active === false) continue;
        var when = pack.expiredTime || pack.expiresAt || pack.expireTime;
        if (!when) continue;
        var ms = Date.parse(String(when).replace(' ', 'T'));
        if (isNaN(ms)) continue;
        var left = ms - Date.now();
        if (left <= 0 || left > EXPIRING_WINDOW_MS) continue;
        var remaining = numberOrNull(pack.remaining);
        if (remaining === null || remaining <= 0) continue;
        sum += remaining;
        seen = true;
      }
      return seen ? sum : null;
    }

    async function readFreeModel() {
      var ids = [];
      for (var index = 0; index < OFM_CHANNELS.length; index += 1) ids.push(OFM_CHANNELS[index].id);
      var statuses = await channelRpc('provider.status', { providers: ids }, 8000);
      if (!statuses.ok) {
        // 没有连接服务 / 没有 channel-pack RPC = 渠道包没装，给安装提示而不是报错。
        var missing = /宿主未提供连接服务|not a function|unknown method|not found|no such method/i.test(statuses.reason || '');
        return { ok: false, reason: statuses.reason, groups: [], missingPlugin: missing };
      }
      var table = statuses.value && statuses.value.statuses ? statuses.value.statuses : null;
      if (!table) return { ok: false, reason: '渠道状态响应缺字段', groups: [] };
      var groups = [];
      // 并发读各渠道余额：串行会让总时长 = 各渠道之和（实测 trae AI 一条就 5.7s，
      // 6 条串行足够让面板在首屏后干等十几秒）。这里一次性发出去，总时长≈最慢那条。
      var pendingChannels = [];
      for (var scanIndex = 0; scanIndex < OFM_CHANNELS.length; scanIndex += 1) {
        var scanChannel = OFM_CHANNELS[scanIndex];
        var scanState = table[scanChannel.id];
        var scanTotal = scanState && scanState.accounts && typeof scanState.accounts.total === 'number' ? scanState.accounts.total : 0;
        if (scanTotal === 0) continue;
        pendingChannels.push(scanChannel);
      }
      var balanceList = await Promise.all(pendingChannels.map(function (each) {
        return channelRpc('credits.balances', { provider: each.id }, 10000);
      }));
      for (var channelIndex = 0; channelIndex < pendingChannels.length; channelIndex += 1) {
        var channel = pendingChannels[channelIndex];
        var balances = balanceList[channelIndex] || { ok: false, reason: '余额读取超时' };
        var block;
        if (!balances.ok) {
          block = { ok: false, reason: balances.reason || '余额读取失败', accounts: [] };
        } else {
          var list = balances.value && Array.isArray(balances.value.accounts) ? balances.value.accounts : [];
          var accounts = [];
          for (var rowIndex = 0; rowIndex < list.length; rowIndex += 1) {
            var row = list[rowIndex] || {};
            accounts.push({
              name: String(row.nickname || row.accountId || '未命名账号'),
              credits: ofmBalanceTotal(row.balance),
              expiringSoon: ofmExpiring(row.balance),
              current: false,
              regionLabel: ''
            });
          }
          block = accounts.length > 0
            ? { ok: true, regionLabel: '', accounts: accounts }
            : { ok: false, reason: '未返回账号', accounts: [] };
        }
        groups.push({ key: 'ofm:' + channel.id, label: channel.name, tag: channel.org || '', blocks: [block], freeModel: true });
      }
      var counts = {};
      for (var countIndex = 0; countIndex < OFM_CHANNELS.length; countIndex += 1) {
        var countChannel = OFM_CHANNELS[countIndex];
        var countState = table[countChannel.id];
        counts[countChannel.id] = countState && countState.accounts ? countState.accounts.total : 'missing';
      }
      return { ok: true, groups: groups, counts: counts };
    }

    // ── 豆包连接器 ───────────────────────────────────────────────────────────
    // dsh-connect-doubao 走的是和三个 usage 连接器完全不同的数据面：单账号、
    // 没有区域、额度是「可用额度 + 滚动重置」，由 /quota 直接给出。
    // 这里把它归一化成和 readSource 一样的 group/block/account 结构，让面板、
    // 合计、发布到 window 的数据都复用同一套渲染，不另起炉灶。
    var DOUBAO_QUOTA_URL = '/plugins/dsh-connect-doubao/quota';

    function doubaoProfileName(profile) {
      if (typeof profile !== 'string' || profile === '') return '当前账号';
      var parts = profile.split(/[\\/]/);
      var last = parts[parts.length - 1] || '';
      return last.replace(/\s*\(via[^)]*\)/i, '').trim() || '当前账号';
    }

    async function readDoubao() {
      var failure = function (reason, missing) {
        return {
          key: 'doubao',
          label: '豆包',
          // 插件没装只提示安装，不当成「额度读取失败」。
          missingPlugin: missing === true,
          blocks: [{ ok: false, reason: reason, accounts: [] }]
        };
      };
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = controller ? setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS) : null;
      try {
        var response = await fetch(DOUBAO_QUOTA_URL, {
          headers: { accept: 'application/json' },
          signal: controller ? controller.signal : undefined
        });
        if (response.status === 404) {
          return failure('未安装豆包连接器（dsh-connect-doubao）', true);
        }
        if (!response.ok) return failure('HTTP ' + response.status);
        var data = await response.json();
        if (!data || data.ok === false || typeof data.available !== 'number') {
          return failure((data && data.error) || '额度不可用');
        }
        // 额度窗口的重置时刻（绝对毫秒）：取最近的一个，作为「什么时候又能用」。
        var windows = data.windows || {};
        var resets = [];
        if (windows.package && numberOrNull(windows.package.resetsAt) !== null) resets.push(windows.package.resetsAt);
        var incentive = Array.isArray(windows.incentive) ? windows.incentive : [];
        for (var index = 0; index < incentive.length; index += 1) {
          var resetAt = numberOrNull(incentive[index] && incentive[index].resetsAt);
          if (resetAt !== null) resets.push(resetAt);
        }
        var soonestReset = null;
        for (var resetIndex = 0; resetIndex < resets.length; resetIndex += 1) {
          if (soonestReset === null || resets[resetIndex] < soonestReset) soonestReset = resets[resetIndex];
        }
        var nowMs = Date.now();
        // 重置信息只写进账号行的 tooltip（tipExtra），不挂到 account.limit：
        // limit 会被 buildGroups() 的限流统计累计，豆包不是按次限流的免费模型渠道，
        // 挂上去会让顶部合计凭空多出「1 限流」。
        var tipExtra = '';
        if (data.exhausted === true) {
          tipExtra = '可用额度已耗尽';
        }
        if (soonestReset && soonestReset > nowMs) {
          tipExtra += (tipExtra ? ' · ' : '') + '额度 ' + untilText(soonestReset, nowMs) + ' 重置';
        }
        return {
          key: 'doubao',
          label: '豆包',
          tag: typeof data.plan === 'string' ? data.plan : '',
          doubao: true,
          blocks: [{
            ok: true,
            regionLabel: '',
            accounts: [{
              name: doubaoProfileName(data.profile),
              credits: data.available,
              expiringSoon: 0,
              current: true,
              regionLabel: '',
              member: true,
              limit: null,
              tipExtra: tipExtra,
              probeModelId: null
            }]
          }]
        };
      } catch (error) {
        var timeout = error && error.name === 'AbortError';
        return failure(timeout ? '读取超时' : '无法读取');
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    function buildGroups(results, extraGroups) {
      var groups = [];
      for (var index = 0; index < SOURCES.length; index += 1) {
        var source = SOURCES[index];
        var result = results[index] || { ok: false, missing: false, reason: '未读取' };
        var group = null;
        for (var cursor = 0; cursor < groups.length; cursor += 1) {
          if (groups[cursor].key === source.channel) { group = groups[cursor]; break; }
        }
        if (!group) {
          group = { key: source.channel, label: source.channelLabel, blocks: [] };
          groups.push(group);
        }
        if (result.ok) {
          if (result.accounts.length > 0) {
            // models 一起带上：收起态要判断这个渠道有没有免费模型（限流只对免费额度成立）。
            group.blocks.push({ regionLabel: source.regionLabel, ok: true, accounts: result.accounts, models: result.models });
          }
        } else if (!result.missing) {
          group.blocks.push({ regionLabel: source.regionLabel, ok: false, reason: result.reason || '读取失败', accounts: [] });
        }
      }

      if (extraGroups) {
        for (var extraIndex = 0; extraIndex < extraGroups.length; extraIndex += 1) groups.push(extraGroups[extraIndex]);
      }

      var visible = [];
      // limited = 被限流的账号数（展开态按账号逐个说）。
      // limitedAll = 只在「整条渠道都没得用」时累加的账号数（收起态用）：
      // 一个服务下只要还剩一个能用的账号，这条渠道就还能干活，收起态不该报限流。
      var totals = { credits: 0, expiringSoon: 0, hasCredits: false, limited: 0, limitedAll: 0 };
      var failures = 0;
      for (var groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
        var current = groups[groupIndex];
        if (current.blocks.length === 0) continue;
        current.credits = 0;
        current.expiringSoon = 0;
        current.hasCredits = false;
        current.accountCount = 0;
        current.limited = 0;
        // 会员账号才算「这条渠道还能不能干活」：非会员账号本来就不参与服务，
        // 它没被限流不代表渠道可用。
        current.members = 0;
        current.limitedMembers = 0;
        // 这组里最早解除限流的时间：收起态只显示一个倒计时，取最快的那个账号
        // ——「还要等多久才能用上」比「有几个人在限流」更能指导下一步动作。
        current.limitSoonestMs = null;
        // 这个渠道到底参不参与「能不能用」的结论：没有免费模型又没有被判死的账号
        // 就整条跳过，收起态也不给它挂徽标。
        current.limitTracked = false;
        current.multiRegion = false;
        var okBlocks = 0;
        for (var blockIndex = 0; blockIndex < current.blocks.length; blockIndex += 1) {
          var block = current.blocks[blockIndex];
          if (!block.ok) { failures += 1; continue; }
          okBlocks += 1;
          var capable = sourceHasFreeModel(block);
          for (var accountIndex = 0; accountIndex < block.accounts.length; accountIndex += 1) {
            var account = block.accounts[accountIndex];
            current.accountCount += 1;
            if (typeof account.credits === 'number') {
              current.hasCredits = true;
              current.credits += account.credits;
              totals.hasCredits = true;
              totals.credits += account.credits;
            }
            if (typeof account.expiringSoon === 'number') {
              current.expiringSoon += account.expiringSoon;
              totals.expiringSoon += account.expiringSoon;
            }
            // 限流是「现在用不了」的状态，和积分多少独立：只数个数。
            // 这个渠道没有免费模型、账号也没被判死时，它整个不参与限流口径
            // —— 否则 Trae 国内版会凭空长出一颗「未限流」。
            current.limitTracked = current.limitTracked === true || capable || countLimitFor(account, capable);
            if (account.member !== false && (capable || countLimitFor(account, capable))) {
              current.members += 1;
              if (account.limit) current.limitedMembers += 1;
            }
            if (account.limit) {
              current.limited += 1;
              totals.limited += 1;
              var untilMs = account.limit.untilMs;
              if (typeof untilMs === 'number' && (current.limitSoonestMs === null || untilMs < current.limitSoonestMs)) {
                current.limitSoonestMs = untilMs;
              }
            }
          }
        }
        current.multiRegion = okBlocks > 1;
        current.fullyLimited = current.members > 0 && current.limitedMembers >= current.members;
        if (current.fullyLimited) totals.limitedAll += current.members;
        visible.push(current);
      }
      return { groups: visible, totals: totals, failures: failures };
    }

    var alive = true;
    var refreshing = false;

    async function refresh(force) {
      if (refreshing) return;
      refreshing = true;
      patch({ status: store.get().status === 'ready' ? 'refreshing' : 'loading' });
      try {
        var results = await Promise.all(SOURCES.map(readSource));
        var traeCatalog = await readTraeCatalog(force === true);
        var freeModel = await readFreeModel();
        var doubao = await readDoubao();
        // 依赖插件没装：外层就把这一路摘掉，只记一条安装提示；不要把它当成
        // 「读取失败」，也不要让缺失的渠道在面板上显示成 0 或报错。
        var missing = [];
        for (var resultIndex = 0; resultIndex < results.length; resultIndex += 1) {
          if (results[resultIndex] && results[resultIndex].missingPlugin) {
            addMissingPlugin(missing, SOURCES[resultIndex].entry);
          }
        }
        if (freeModel.missingPlugin) addMissingPlugin(missing, 'our-free-model');
        if (doubao.missingPlugin) addMissingPlugin(missing, 'dsh-connect-doubao');
        var extras = [];
        var extraGroups = freeModel.groups.concat([doubao]);
        for (var extraIndex = 0; extraIndex < extraGroups.length; extraIndex += 1) {
          var extra = extraGroups[extraIndex];
          if (extra && !extra.missingPlugin) extras.push(extra);
        }
        var built = buildGroups(results, extras);
        if (!alive) return;
        modelTags = buildModelTags(results, [{ provider: 'trae', models: traeCatalog }]);
        modelLimits = buildModelLimits(results, Date.now());
        applyModelTags();
        applyKeywordHighlight();
        patch({
          status: 'ready',
          groups: built.groups,
          totals: built.totals,
          failures: built.failures,
          missingPlugins: missing,
          freeModel: freeModel.ok ? 'ready' : 'unavailable',
          freeModelReason: freeModel.ok ? null : freeModel.reason,
          updatedAt: Date.now(),
          cached: false
        });
        writeCreditsCache(store.get());
      } catch (error) {
        // 没有 catch 时任何一步超时都会让状态永远停在 loading：「正在读取」不消失，
        // 刷新按钮又被 refreshing 守卫吃掉。这里退化成 error/ready，并保留上次的
        // 分组数据，至少让用户看见旧数字 + 一条失败原因。
        if (!alive) return;
        var message = String((error && error.message) || error || '读取失败');
        patch({
          status: store.get().groups && store.get().groups.length > 0 ? 'ready' : 'error',
          failures: [{ source: 'credits', reason: message }],
          updatedAt: Date.now()
        });
      } finally {
        refreshing = false;
      }
    }

    // ── 侧边栏底部的常驻面板 ──────────────────────────────────────────────────
    // 宿主的 sidebar.footer.action 是一行「共享」按钮区：它自己的盒子是 0 宽 0 高，
    // 位置又正好被底部账号行压住，往里塞内容只会被别的按钮盖掉。所以这里只借它
    // 当一个挂载点 —— 从它往上找到侧边栏底部那一层（position:relative 的 footArea），
    // 把面板作为它的绝对定位子节点插进去：面板永远贴在账号行上方，宽度自动跟随
    // 侧边栏（折叠成窄轨时也跟着变窄），且不受共享按钮区的挤压。
    var panelNode = null;
    var panelHost = null;

    // 同一个页面里可能同时活着一份旧插件实例：宿主热更新时老的 apply 不会立刻
    // 拆掉，它那条每 3 秒跑一次的 positionPanel 会把自己的节点重新 append 回
    // body（positionPanel 里有「不在 body 就挂回去」），于是屏幕上留下的是旧
    // 版本的面板（页脚版本号、按钮个数都能看出来），新面板反而被顶掉。这里把
    // 「谁有权画面板」记在 window 上：版本号大的接管（同版本后挂载的接管），
    // 非持有者的实例主动把自己的节点藏起来，不再挂回去。
    var INSTANCE_ID = BUILD + ':' + Math.random().toString(36).slice(2, 8);
    var OWNER_KEY = '__dshConnectCreditsPanelOwner';

    function versionParts(version) {
      return String(version || '').split('.').map(function (part) {
        var value = parseInt(part, 10);
        return isNaN(value) ? 0 : value;
      });
    }

    function compareVersion(left, right) {
      var a = versionParts(left);
      var b = versionParts(right);
      var length = Math.max(a.length, b.length);
      for (var index = 0; index < length; index += 1) {
        var delta = (a[index] || 0) - (b[index] || 0);
        if (delta !== 0) return delta > 0 ? 1 : -1;
      }
      return 0;
    }

    function claimOwnership() {
      try {
        var owner = window[OWNER_KEY];
        if (!owner || owner === INSTANCE_ID) {
          window[OWNER_KEY] = INSTANCE_ID;
          return;
        }
        var ownerVersion = String(owner).split(':')[0];
        if (compareVersion(BUILD, ownerVersion) >= 0) window[OWNER_KEY] = INSTANCE_ID;
      } catch (error) { /* 只读页面上退化成不争抢 */ }
    }

    function ownsPanel() {
      try {
        var owner = window[OWNER_KEY];
        return owner === undefined || owner === INSTANCE_ID;
      } catch (error) {
        return true;
      }
    }

    // 旧实例摘不掉（它的定时器不在我们手里），但它每 3 秒只会重设
    // width/left/bottom/maxHeight，不会碰 display。所以非持有者直接把自己的
    // 节点隐藏掉 —— 用 !important 免得被主题或宿主的样式反盖回去。
    function hideForeignPanels() {
      if (!ownsPanel()) {
        if (panelNode && panelNode.parentNode) {
          panelNode.style.setProperty('display', 'none', 'important');
        }
        return;
      }
      var panels = document.querySelectorAll('.dcc-panel');
      for (var index = 0; index < panels.length; index += 1) {
        var node = panels[index];
        if (node === panelNode) continue;
        node.style.setProperty('display', 'none', 'important');
      }
    }

    function make(tag, cls, text) {
      var node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined && text !== null) {
        var raw = String(text);
        // 图标一律用内联 SVG：⟳ / ⌄ 这类文本字形在不同字体下基线不同，两个按钮永远对不齐。
        if (raw.indexOf('<svg') === 0) node.innerHTML = raw;
        else node.textContent = raw;
      }
      return node;
    }

    var ICONS = {
      refresh: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 8a5.2 5.2 0 1 1-1.7-3.85"/><path d="M13.4 2.9v3.4h-3.4"/></svg>',
      down: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 6.4 8 10.2l3.8-3.8"/></svg>',
      up: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 9.6 8 5.8l3.8 3.8"/></svg>',
      gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
      close: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.6 4.6l6.8 6.8M11.4 4.6l-6.8 6.8"/></svg>'
    };

    function makeButton(cls, glyph, title, onClick) {
      var button = make('button', cls, glyph);
      button.type = 'button';
      button.title = title;
      button.setAttribute('aria-label', title);
      button.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      });
      return button;
    }

    function accountRow(account, group, block) {
      var row = make('div', 'dcc-row');
      var dot = make('span', 'dcc-dot');
      if (account.current) dot.setAttribute('data-current', 'true');
      dot.title = account.current ? '当前使用中' : '未选中';
      row.appendChild(dot);
      var nameNode = make('span', 'dcc-name', account.name || '未命名账号');
      nameNode.title = account.name || '未命名账号';
      row.appendChild(nameNode);
      if (block.regionLabel && group.multiRegion) row.appendChild(make('span', 'dcc-tag', block.regionLabel));
      // 限流徽标贴着数字那一侧：左边是账号名，右边是积分，眼睛扫过一列就看得到。
      row.appendChild(make('span', 'dcc-credits', fmt(account.credits)));
      var expiring = make('span', 'dcc-expiring', fmt(account.expiringSoon));
      if (!(typeof account.expiringSoon === 'number' && account.expiringSoon > 0)) expiring.setAttribute('data-zero', 'true');
      expiring.title = '即将过期积分';
      row.appendChild(expiring);
      row.title = (group.label || '') + ' · ' + (account.name || '') +
        '\n积分 ' + fmt(account.credits) + ' · 即将过期 ' + fmt(account.expiringSoon) +
        (account.member ? '\n会员账号' : '') +
        (account.tipExtra ? '\n' + account.tipExtra : '') +
        (account.limit ? '\n' + account.limit.title : '');
      if (!account.limit) return row;
      var chip = make('span', 'dcc-limit', account.limit.short || account.limit.label);
      chip.setAttribute('data-tone', account.limit.tone || 'warn');
      chip.title = account.limit.title || '';
      var line = make('div', 'dcc-limit-line');
      line.appendChild(chip);
      var entry = make('div', 'dcc-entry');
      entry.title = row.title;
      entry.appendChild(row);
      entry.appendChild(line);
      return entry;
    }

    function groupNode(group) {
      var section = make('div', 'dcc-group');
      var head = make('div', 'dcc-group-head');
      var nameNode = make('span', 'dcc-group-name', group.label);
      nameNode.title = group.label + ' · ' + group.accountCount + ' 个账号';
      head.appendChild(nameNode);
      if (group.tag) head.appendChild(make('span', 'dcc-tag', group.tag));
      if (group.limited > 0) {
        var groupLimit = make('span', 'dcc-limit', group.limited + ' ' + '限流');
        groupLimit.title = group.label + ' · ' + group.limited + ' 个账号当前被限流或排队';
        head.appendChild(groupLimit);
      }
      var sumNode = make('span', 'dcc-credits', fmt(group.credits));
      sumNode.title = group.accountCount + ' 个账号 · 合计 ' + fmt(group.credits);
      head.appendChild(sumNode);
      var sumExpiring = make('span', 'dcc-expiring', group.expiringSoon > 0 ? fmt(group.expiringSoon) : '');
      if (!(group.expiringSoon > 0)) sumExpiring.setAttribute('data-zero', 'true');
      sumExpiring.title = group.accountCount + ' 个账号 · 即将过期 ' + fmt(group.expiringSoon);
      head.appendChild(sumExpiring);
      section.appendChild(head);
      for (var index = 0; index < group.blocks.length; index += 1) {
        var block = group.blocks[index];
        if (!block.ok) {
          section.appendChild(make('div', 'dcc-error', (block.regionLabel ? block.regionLabel + ' · ' : '') + (block.reason || '读取失败')));
          continue;
        }
        for (var cursor = 0; cursor < block.accounts.length; cursor += 1) {
          section.appendChild(accountRow(block.accounts[cursor], group, block));
        }
      }
      return section;
    }

    // 把结构化数据发布到 window，供 dsh-pocket App 的底栏读取（DOM 读取时机不稳、手机上还常被隐藏）。
    // 只放展示用的数值，不含任何凭据；每次渲染刷新一次。
    function publishCredits(state) {
      try {
        var groups = (state.groups || []).map(function (g) {
          var accounts = [];
          (g.blocks || []).forEach(function (block) {
            if (!block.ok) return;
            (block.accounts || []).forEach(function (a) {
              // blocks[].accounts[] 已是 readAccounts() 归一化后的结果：
              // a.limit 就是 limitOfAccount() 的返回对象（限流时才有），a.member 用 !== false 判。
              accounts.push({
                name: a.name || a.id || '',
                credits: a.credits == null ? null : a.credits,
                expiringSoon: a.expiringSoon == null ? 0 : a.expiringSoon,
                current: a.current === true,
                limit: a.limit && a.limit.title ? a.limit.title : (a.limit && a.limit.short ? a.limit.short : null),
                member: a.member !== false
              });
            });
          });
          return {
            // buildGroups() 里渠道显示名是 label（key 是内部标识），页面上看到的就是 label。
            name: g.label || g.key || '',
            expiringSoon: g.expiringSoon == null ? null : g.expiringSoon,
            limitedAll: g.limitedAll === true,
            accounts: accounts
          };
        });
        window.__DCC_CREDITS__ = {
          status: state.status || '',
          totals: state.totals || {},
          groups: groups,
          at: Date.now()
        };
      } catch (e) {}
    }

    // 缺插件的安装提示：只说「装哪个」，不说「读失败」。
    function missingHintText(state) {
      var list = state && state.missingPlugins ? state.missingPlugins : [];
      if (list.length === 0) return '';
      var labels = [];
      for (var index = 0; index < list.length; index += 1) {
        labels.push(list[index].label || list[index].entry);
      }
      return '需安装插件：' + labels.join('、');
    }

    function missingHintTitle(state) {
      var list = state && state.missingPlugins ? state.missingPlugins : [];
      var entries = [];
      for (var index = 0; index < list.length; index += 1) entries.push(list[index].entry);
      return '这些数据源依赖其它插件；未安装时只隐藏对应渠道，不会报错：\n' + entries.join('\n');
    }

    function renderPanel(node, state) {
      // 放在最开头：collapsed + 手机布局会提前 return，放末尾就永远轮不到。
      publishCredits(state);
      while (node.firstChild) node.removeChild(node.firstChild);
      var collapsed = !state.shown;
      node.setAttribute('data-collapsed', collapsed ? 'true' : 'false');

      var head = make('div', 'dcc-head');
      head.appendChild(make('span', 'dcc-title', '积分总览'));
      head.appendChild(makeButton('dcc-iconbtn', ICONS.gear, '关键词高亮设置', function () {
        toggleSettings();
      }));
      head.appendChild(makeButton('dcc-iconbtn', ICONS.refresh, '刷新积分', function () {
        // 手动刷新连模型目录一起重取（目录有半小时缓存，只有这里会强制绕过）。
        refresh(true);
      }));
      head.appendChild(makeButton('dcc-iconbtn', collapsed ? ICONS.up : ICONS.down, collapsed ? '展开' : '收起', function () {
        patch({ shown: !store.get().shown });
        writeShownFlag(store.get().shown);
      }));
      node.appendChild(head);

      if (collapsed) {
        if (isMobileLayout()) {
          // 手机上只留一行：总共还有多少积分快过期。
          if (state.status === 'loading' || state.status === 'idle') {
            node.appendChild(make('div', 'dcc-mobile-line', '正在读取临期积分'));
            return;
          }
          var mobileLine = make('div', 'dcc-mobile-line');
          mobileLine.title = '点击展开积分明细';
          mobileLine.appendChild(make('span', 'dcc-mobile-label', '临期'));
          var mobileValue = make('span', 'dcc-mobile-value', fmt(state.totals.expiringSoon));
          if (!(state.totals.expiringSoon > 0)) mobileValue.setAttribute('data-zero', 'true');
          mobileValue.title = '全部渠道合计即将过期 ' + fmt(state.totals.expiringSoon);
          mobileLine.appendChild(mobileValue);
          if (state.totals.limitedAll > 0) {
            var mobileLim = make('em', 'dcc-mini-lim', '限' + state.totals.limitedAll);
            mobileLim.title = '有 ' + state.totals.limitedAll + ' 个账号当前被限流、拥堵或排队（这些渠道已经没有可用账号）';
            mobileLine.appendChild(mobileLim);
          }
          node.appendChild(mobileLine);
          if (missingHintText(state)) {
            var mobileMissing = make('div', 'dcc-missing', missingHintText(state));
            mobileMissing.title = missingHintTitle(state);
            node.appendChild(mobileMissing);
          }
          return;
        }
        // 桌面收起态只列有临期积分的渠道，压到最矮；不显示表头，
        // 免得多一行字把真正要处理的挤下去。
        if (state.groups.length === 0) {
          node.appendChild(make('div', 'dcc-mini-empty', state.status === 'loading' ? '正在读取' : '没有读到账号'));
          if (missingHintText(state)) {
            var miniMissing = make('div', 'dcc-missing', missingHintText(state));
            miniMissing.title = missingHintTitle(state);
            node.appendChild(miniMissing);
          }
          return;
        }
        // 收起态是「一眼看待办」用的：只留有临期积分的渠道，外加有限流账号的渠道
        // ——「这台渠道现在用不了」比「即将过期」更急。其余渠道堆在这里只会把
        // 真正要处理的挤下去。
        var miniGroups = [];
        for (var pickIndex = 0; pickIndex < state.groups.length; pickIndex += 1) {
          var pickGroup = state.groups[pickIndex];
          if (pickGroup.expiringSoon > 0 || pickGroup.limited > 0) miniGroups.push(pickGroup);
        }
        if (miniGroups.length === 0) {
          node.appendChild(make('div', 'dcc-mini-empty', '没有临期积分'));
          return;
        }
        for (var miniIndex = 0; miniIndex < miniGroups.length; miniIndex += 1) {
          var miniGroup = miniGroups[miniIndex];
          var miniRow = make('div', 'dcc-mini');
          var miniName = make('span', 'dcc-name', miniGroup.label);
          miniName.title = miniGroup.label + ' · ' + miniGroup.accountCount + ' 个账号';
          miniRow.appendChild(miniName);
          // 收起态一行给两个数：绿色 `可用N`（还能用的账号数）、橙色 `限4m`
          // （这组里最快解限时间；没有恢复时间就只写 `限`）。两个都画出来，
          // 因为「还有没有得用」和「什么时候恢复」是两个独立的问题。
          // `可用0` 不画：一个都没有可用的还在那儿写个 0，只是占位噪声，
          // 橙色 `限` 已经把「这条渠道没人接活」说完了。
          // 整条渠道压根没有免费模型、也没被判死（例如 Trae 国内版）→ 不挂徽标。
          if (miniGroup.limitTracked && miniGroup.members > 0) {
            var usable = miniGroup.members - miniGroup.limitedMembers;
            if (usable > 0) {
              var miniOk = make('em', 'dcc-mini-lim', '可用' + usable);
              miniOk.setAttribute('data-tone', 'ok');
              miniOk.title = miniGroup.label + ' · ' + usable + ' 个会员账号还能用';
              miniRow.appendChild(miniOk);
            }
            if (miniGroup.limitedMembers > 0) {
              var miniSoonest = miniGroup.limitSoonestMs;
              var hasUntil = typeof miniSoonest === 'number' && miniSoonest > Date.now();
              var miniLim = make('em', 'dcc-mini-lim', hasUntil ? '限' + roughCountdown(miniSoonest - Date.now()) : '限');
              miniLim.title = miniGroup.label + ' · ' + miniGroup.limitedMembers + ' 个会员账号被限流或排队' +
                (hasUntil ? '，最早 ' + untilText(miniSoonest, Date.now()) + ' 解除' : '');
              miniRow.appendChild(miniLim);
            }
          }
          var miniSum = make('span', 'dcc-credits', fmt(miniGroup.credits));
          miniSum.title = miniGroup.label + ' · 合计 ' + fmt(miniGroup.credits);
          miniRow.appendChild(miniSum);
          var miniExp = make('span', 'dcc-expiring', miniGroup.expiringSoon > 0 ? fmt(miniGroup.expiringSoon) : '');
          if (!(miniGroup.expiringSoon > 0)) miniExp.setAttribute('data-zero', 'true');
          miniExp.title = miniGroup.label + ' · 即将过期 ' + fmt(miniGroup.expiringSoon);
          miniRow.appendChild(miniExp);
          node.appendChild(miniRow);
        }
        return;
      }

      if (!collapsed) {
        var total = make('div', 'dcc-total');
        if (state.status === 'loading' || state.status === 'idle') {
          total.appendChild(make('b', null, '…'));
          total.appendChild(make('span', null, '正在读取'));
        } else if (!state.totals.hasCredits) {
          total.appendChild(make('b', null, '—'));
          total.appendChild(make('span', null, '还没有读到积分'));
        } else {
          total.appendChild(make('b', null, fmt(state.totals.credits)));
          total.appendChild(make('span', null, '合计积分'));
          if (state.totals.limited > 0) {
            var limitSum = make('em', 'dcc-total-lim', state.totals.limited + ' 限流');
            limitSum.title = '有 ' + state.totals.limited + ' 个账号当前被限流、拥堵或排队';
            total.appendChild(limitSum);
          }
          var expiringWrap = make('em', 'dcc-total-exp');
          expiringWrap.appendChild(make('span', 'dcc-total-exp-label', '临期'));
          expiringWrap.appendChild(make('span', 'dcc-total-exp-value', fmt(state.totals.expiringSoon)));
          total.appendChild(expiringWrap);
        }
        node.appendChild(total);

        if (state.groups.length > 0) {
          var colhead = make('div', 'dcc-colhead');
          colhead.appendChild(make('span', 'dcc-name', '渠道 · 账号'));
          colhead.appendChild(make('span', 'dcc-credits', '积分'));
          colhead.appendChild(make('span', 'dcc-expiring', '临期'));
          node.appendChild(colhead);
          for (var index = 0; index < state.groups.length; index += 1) {
            node.appendChild(groupNode(state.groups[index]));
          }
        } else if (state.status !== 'loading' && state.status !== 'idle') {
          node.appendChild(make('div', 'dcc-empty', '没有读到任何账号'));
        }


        var foot = make('div', 'dcc-foot');
        if (state.freeModel === 'unavailable') {
          foot.appendChild(make('span', null, '免模型渠道：' + (state.freeModelReason || '不可用')));
        }
        if (missingHintText(state)) {
          var footMissing = make('span', 'dcc-missing', missingHintText(state));
          footMissing.title = missingHintTitle(state);
          foot.appendChild(footMissing);
        }
        var stamp = state.updatedAt
          ? new Date(state.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
          : '—';
        foot.appendChild(make('span', null, '更新 ' + stamp + ' · v' + BUILD));
        node.appendChild(foot);
      }
    }

    // 头像那一行（左下角账号菜单）就是面板的锚点：面板挂在 body 上、fixed 定位，
    // 直接摆在这一行上面，不进入任何弹层，也不受侧边栏槽位挤压。

    function avatarRowRect() {
      var nodes = document.querySelectorAll('[class*="avatar"], [class*="Avatar"]');
      var best = null;
      for (var index = 0; index < nodes.length; index += 1) {
        var rect = nodes[index].getBoundingClientRect();
        if (rect.width < 12 || rect.height < 12) continue;
        if (rect.bottom < window.innerHeight - 150) continue;
        if (rect.width > 260) continue;
        var row = nodes[index].parentElement;
        for (var up = 0; up < 4 && row; up += 1) {
          var rowRect = row.getBoundingClientRect();
          if (rowRect.width >= 140 && rowRect.width <= 340 && rowRect.height >= 16 && rowRect.height <= 80) break;
          row = row.parentElement;
        }
        var target = row || nodes[index];
        var targetRect = target.getBoundingClientRect();
        if (targetRect.width < 120) continue;
        // 侧边栏这一列比头像行更宽：往上找到最宽但仍在侧边栏量级内的那层。
        var column = targetRect.width;
        var colLeft = targetRect.left;
        var cursorUp = target.parentElement;
        for (var up2 = 0; up2 < 10 && cursorUp && cursorUp !== document.body; up2 += 1) {
          var upRect = cursorUp.getBoundingClientRect();
          if (upRect.width > 420) break;
          if (upRect.height > window.innerHeight * 0.5 && upRect.width > column) {
            column = upRect.width;
            colLeft = upRect.left;
          }
          cursorUp = cursorUp.parentElement;
        }
        if (!best || column > best.column) {
          var holder = target.parentElement;
          while (holder && holder !== document.body) {
            var holderStyle = window.getComputedStyle(holder);
            if (holderStyle.position !== 'static' && holder.getBoundingClientRect().width > 0) break;
            holder = holder.parentElement;
          }
          if (holder === document.body) holder = null;
          best = { left: targetRect.left, top: targetRect.top, width: targetRect.width, column: column, colLeft: colLeft, row: target, holder: holder };
        }
      }
      return best;
    }

    function findHolder() {
      var info = avatarRowRect();
      return info && info.holder ? info.holder : null;
    }

    function positionPanel() {
      var node = panelNode;
      if (!node) return;
      if (!ownsPanel()) {
        hideForeignPanels();
        return;
      }
      hideForeignPanels();
      // 手指按着的时候别来抢位置。
      if (dragging) return;
      var mobile = isMobileLayout();
      node.setAttribute('data-mobile', mobile ? 'true' : 'false');
      if (node.parentNode !== document.body) document.body.appendChild(node);
      node.style.removeProperty('right');
      node.style.removeProperty('--dcc-w');
      if (mobile) {
        node.style.width = 'auto';
        node.style.maxWidth = Math.max(160, Math.round(window.innerWidth - 16)) + 'px';
        node.style.maxHeight = Math.max(160, Math.round(window.innerHeight - 24)) + 'px';
        placeMobile(node);
        return;
      }
      node.style.removeProperty('max-width');
      var row = avatarRowRect();
      var viewWidth = window.innerWidth;
      // 宽度跟侧边栏一致：取头像行所在那一列的量级（宿主侧边栏 240–340 之间）。
      var width = row ? Math.round(row.column) - 16 : 248;
      width = Math.max(200, Math.min(360, Math.min(width, viewWidth - 16)));
      var left = row ? Math.round(row.colLeft) + 8 : 8;
      left = Math.max(8, Math.min(left, viewWidth - 8 - width));
      var bottom = row ? Math.round(window.innerHeight - row.top + 8) : 72;
      var room = row ? Math.round(row.top - 12) : Math.round(window.innerHeight - 80);
      node.style.width = width + 'px';
      node.style.left = left + 'px';
      node.style.bottom = bottom + 'px';
      node.style.maxHeight = Math.max(160, room) + 'px';
    }

    // 拖拽后记住的位置（视口比例）。存在内存里，positionPanel 每 3 秒跑一次
    // 也不会把它抢回默认的角落。
    var dragPosition = null;
    var dragging = false;

    // 把比例换算成能落进视口的左上角像素。宽高在首次渲染前可能是 0，
    // 这时退回一个保守估计，下一次 positionPanel 会自己纠正。
    function placeMobile(node) {
      var saved = dragPosition || readSavedPosition();
      if (!saved) {
        node.style.removeProperty('top');
        node.style.left = '8px';
        node.style.bottom = '8px';
        return;
      }
      dragPosition = saved;
      node.style.removeProperty('bottom');
      var rect = node.getBoundingClientRect();
      var width = rect.width || Math.min(window.innerWidth - 16, 260);
      var height = rect.height || 180;
      // 夹取边界必须和拖拽时的算法完全一致（贴边不留白），否则存下的
      // 位置换算回来会被再夹一次，面板自己往左跳几像素。
      var maxLeft = Math.max(0, window.innerWidth - width);
      var maxTop = Math.max(0, window.innerHeight - height);
      var left = Math.round(saved.x * (window.innerWidth - width));
      var top = Math.round(saved.y * (window.innerHeight - height));
      node.style.left = Math.max(0, Math.min(left, maxLeft)) + 'px';
      node.style.top = Math.max(0, Math.min(top, maxTop)) + 'px';
    }

    // 松手时把像素位置折回 0–1 的比例存起来。
    function saveDragPosition(node) {
      var rect = node.getBoundingClientRect();
      var spanX = window.innerWidth - rect.width;
      var spanY = window.innerHeight - rect.height;
      var x = spanX > 0 ? rect.left / spanX : 0;
      var y = spanY > 0 ? rect.top / spanY : 0;
      dragPosition = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
      writeSavedPosition(dragPosition.x, dragPosition.y);
    }

    // 手机上把面板标题栏当把手：按住拖走，松手记住位置。
    // 桌面端不启用 —— 那边的位置是贴着头像行算出来的，拖了也没意义。
    //
    // 跟手的关键有三条，缺一条都会「拖着发滞」：
    //  1. 不每次 pointermove 都量 getBoundingClientRect —— 那是同步重排，
    //     60Hz 的事件流里每帧量一次，掉帧就掉在这里。按下时量一次就够。
    //  2. 位移走 transform，不写 left/top。left/top 是布局属性，每帧改都要
    //     重排整块面板；transform 只在合成层平移，浏览器不重排。
    //  3. 事件流用 requestAnimationFrame 合并。一次手势可能来 2～3 个
    //     pointermove 才有一帧，直接写样式会白做多余的重绘。
    // 拖完手指抬起，浏览器还会补一个 click：收起态整块是「点一下展开」的热区，
    // 不挡住就会一拖就展开。记一个时间戳，短窗口内把 click 吃掉。
    var dragEndedAt = 0;

    function attachDrag(node) {
      var startX = 0;
      var startY = 0;
      var originLeft = 0;
      var originTop = 0;
      var panelWidth = 0;
      var panelHeight = 0;
      var lastDx = 0;
      var lastDy = 0;
      var frame = 0;
      var moved = false;
      var active = false;

      // 把「按下点 + 位移」夹进视口，返回真正能用的位移量。
      function clampDelta(dx, dy) {
        var maxLeft = Math.max(0, window.innerWidth - panelWidth);
        var maxTop = Math.max(0, window.innerHeight - panelHeight);
        var left = Math.max(0, Math.min(originLeft + dx, maxLeft));
        var top = Math.max(0, Math.min(originTop + dy, maxTop));
        return { dx: left - originLeft, dy: top - originTop };
      }

      function flush() {
        frame = 0;
        if (!active) return;
        node.style.transform = 'translate3d(' + lastDx + 'px,' + lastDy + 'px,0)';
      }

      function onDown(event) {
        if (!isMobileLayout()) return;
        // 只有标题栏是把手：面板正文要能上下滚账号列表，在那里 preventDefault
        // 会把滚动手势一起吃掉。
        var target = event.target;
        // 收起态没有标题栏，整块就是一行药丸：它自己当把手，不然收起后挪不动。
        var collapsed = node.getAttribute('data-collapsed') === 'true';
        if (!collapsed) {
          if (!target || !target.closest || !target.closest('.dcc-head')) return;
        }
        // 把手上的按钮照常点击，不要被拖拽吞掉。
        if (target && target.closest && target.closest('button')) return;
        if (event.button !== undefined && event.button !== 0) return;
        if (typeof event.isPrimary === 'boolean' && !event.isPrimary) return;
        var rect = node.getBoundingClientRect();
        active = true;
        moved = false;
        lastDx = 0;
        lastDy = 0;
        // 只有真的抓住把手才让定时器让位；点正文不算。
        dragging = true;
        startX = event.clientX;
        startY = event.clientY;
        originLeft = rect.left;
        originTop = rect.top;
        panelWidth = rect.width;
        panelHeight = rect.height;
        // 转成 left/top 定位（手机端原本可能是 bottom 定位），后面只动 transform。
        node.style.removeProperty('bottom');
        node.style.left = originLeft + 'px';
        node.style.top = originTop + 'px';
        node.style.transform = 'translate3d(0,0,0)';
        node.setAttribute('data-dragging', 'true');
        if (typeof node.setPointerCapture === 'function' && event.pointerId !== undefined) {
          try { node.setPointerCapture(event.pointerId); } catch (error) { /* 老宿主 */ }
        }
      }

      function onMove(event) {
        if (!active) return;
        var dx = event.clientX - startX;
        var dy = event.clientY - startY;
        // 手指抖动：3px 以内不算拖动，避免点标题栏被记成一个位置。
        if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
        moved = true;
        var clamped = clampDelta(dx, dy);
        lastDx = clamped.dx;
        lastDy = clamped.dy;
        if (frame === 0) frame = window.requestAnimationFrame(flush);
      }

      function onUp() {
        // 无条件复位：只按没拖、或在正文里按了一下，都不能把 dragging 留在真上，
        // 否则 positionPanel 会一直提前返回，面板再也不重新定位。
        dragging = false;
        if (frame !== 0) { window.cancelAnimationFrame(frame); frame = 0; }
        if (!active) return;
        active = false;
        node.removeAttribute('data-dragging');
        node.style.removeProperty('transform');
        // 只是点一下没拖动：保持原样，别把「点标题栏」误记成一个位置。
        if (!moved) return;
        dragEndedAt = Date.now();
        // 落位：把合成层上的位移结算成真实的 left/top，再存比例。
        node.style.left = Math.round(originLeft + lastDx) + 'px';
        node.style.top = Math.round(originTop + lastDy) + 'px';
        saveDragPosition(node);
      }

      node.addEventListener('pointerdown', onDown);
      node.addEventListener('pointermove', onMove);
      node.addEventListener('pointerup', onUp);
      node.addEventListener('pointercancel', onUp);
      node.addEventListener('lostpointercapture', onUp);
      // 触摸设备上 pointer 事件可能被滚动吃掉，补一条 touchmove。
      node.addEventListener('dblclick', function (event) {
        var target = event.target;
        if (!isMobileLayout() || !target || !target.closest || !target.closest('.dcc-head')) return;
        resetDragPosition(node);
      });
      node.addEventListener('touchmove', function (event) {
        if (!active || event.touches.length !== 1) return;
        var touch = event.touches[0];
        onMove({ clientX: touch.clientX, clientY: touch.clientY });
        event.preventDefault();
      }, { passive: false });
      node.addEventListener('touchend', onUp);
      node.addEventListener('touchcancel', onUp);

      return function () {
        if (frame !== 0) window.cancelAnimationFrame(frame);
        node.removeEventListener('pointerdown', onDown);
        node.removeEventListener('pointermove', onMove);
        node.removeEventListener('pointerup', onUp);
        node.removeEventListener('pointercancel', onUp);
        node.removeEventListener('lostpointercapture', onUp);
      };
    }

    // 双击标题栏回到默认角落（右下角贴边），顺便清掉记下的位置。
    function resetDragPosition(node) {
      clearSavedPosition();
      dragPosition = null;
      node.style.removeProperty('top');
      positionPanel();
    }

    // 手机 / 窄窗口（<768px，与宿主移动端断点一致）：侧边栏变成抽屉，没有
    // 头像行可以当锚点，所以面板改贴左下角、宽度自适应，内容也只留一行
    // 「临期 <合计>」。跨过阈值时位置与内容自动切换。
    function isMobileLayout() {
      return window.innerWidth < 768;
    }

    function removeStalePanels(keep) {
      var stale = document.querySelectorAll('.dcc-panel');
      for (var index = 0; index < stale.length; index += 1) {
        if (stale[index] !== keep && stale[index].parentNode) stale[index].parentNode.removeChild(stale[index]);
      }
    }

    // ── 关键词高亮：设置窗口 ──────────────────────────────────────────────────
    // 和面板同一个几何：贴着面板摆、宽度跟侧边栏一致，桌面上开在面板上方，
    // 空间不够就往旁边让。窗口里只有四组「开关 + 词表」，写完即时生效。
    var settingsNode = null;

    function settingsSize(mobile) {
      if (mobile) {
        return { width: Math.max(200, Math.min(360, window.innerWidth - 16)), maxHeight: Math.max(220, window.innerHeight - 32) };
      }
      var row = avatarRowRect();
      var viewWidth = window.innerWidth;
      var width = row ? Math.round(row.column) - 16 : 268;
      width = Math.max(240, Math.min(380, Math.min(width, viewWidth - 16)));
      var room = row ? Math.round(row.top - 24) : Math.round(window.innerHeight - 96);
      return { width: width, maxHeight: Math.max(220, room) };
    }

    function positionSettings() {
      var node = settingsNode;
      if (!node) return;
      var mobile = isMobileLayout();
      node.setAttribute('data-mobile', mobile ? 'true' : 'false');
      var size = settingsSize(mobile);
      node.style.width = size.width + 'px';
      node.style.maxHeight = size.maxHeight + 'px';
      var viewWidth = window.innerWidth;
      var viewHeight = window.innerHeight;
      node.style.left = Math.max(8, Math.min(Math.round((viewWidth - size.width) / 2), viewWidth - 8 - size.width)) + 'px';
      node.style.top = Math.max(8, Math.min(Math.round((viewHeight - Math.min(size.maxHeight, node.offsetHeight || 320)) / 2), viewHeight - 8 - 240)) + 'px';
      node.style.bottom = 'auto';
    }

    function renderSettings(node) {
      while (node.firstChild) node.removeChild(node.firstChild);

      var head = make('div', 'dcc-settings-head');
      head.appendChild(make('span', 'dcc-settings-title', '模型名关键词高亮'));
      head.appendChild(makeButton('dcc-iconbtn', ICONS.close, '关闭', function () {
        closeSettings();
      }));
      node.appendChild(head);

      var body = make('div', 'dcc-settings-body');
      var hint = make('div', 'dcc-settings-hint');
      hint.innerHTML = '词表用<code>逗号</code>、<code>换行</code>或<code>顿号</code>分隔，不区分大小写；命中片段会在模型列表的模型名里着色。设置保存在本机 DSH，手机（dsh-pocket）上也用同一份。';
      body.appendChild(hint);

      for (var index = 0; index < GROUP_COLORS.length; index += 1) {
        body.appendChild(keywordGroupNode(index));
      }
      node.appendChild(body);

      var foot = make('div', 'dcc-settings-foot');
      var saved = make('span', 'dcc-saved', '已保存');
      var resetButton = make('button', 'dcc-btn', '清空');
      resetButton.type = 'button';
      resetButton.addEventListener('click', function () {
        keywordConfig = defaultKeywordGroups();
        writeKeywordConfig(keywordConfig);
        applyKeywordHighlight();
        renderSettings(node);
      });
      var doneButton = make('button', 'dcc-btn', '完成');
      doneButton.type = 'button';
      doneButton.setAttribute('data-primary', 'true');
      doneButton.addEventListener('click', function () {
        closeSettings();
      });
      foot.appendChild(saved);
      foot.appendChild(make('span', 'dcc-spacer'));
      foot.appendChild(resetButton);
      foot.appendChild(doneButton);
      node.appendChild(foot);
    }

    function keywordGroupNode(index) {
      var config = keywordConfig.groups[index] || { on: true, words: '' };
      var wrap = make('div', 'dcc-kwgroup');

      var head = make('div', 'dcc-kwgroup-head');
      var dot = make('span', 'dcc-kwgroup-dot');
      dot.style.background = GROUP_COLORS[index];
      head.appendChild(dot);
      head.appendChild(make('span', 'dcc-kwgroup-name', '第 ' + (index + 1) + ' 组'));

      var toggle = make('label', 'dcc-check');
      var checkbox = make('input');
      checkbox.type = 'checkbox';
      checkbox.checked = config.on !== false;
      checkbox.addEventListener('change', function () {
        keywordConfig.groups[index] = { on: checkbox.checked, words: (keywordConfig.groups[index] || {}).words || '' };
        writeKeywordConfig(keywordConfig);
        applyKeywordHighlight();
      });
      toggle.appendChild(checkbox);
      toggle.appendChild(make('span', null, '启用'));
      head.appendChild(toggle);
      wrap.appendChild(head);

      var input = make('textarea', 'dcc-kwinput');
      input.rows = 2;
      input.spellcheck = false;
      input.placeholder = '例如：flash, pro, 免费';
      input.value = config.words || '';
      var count = make('span', 'dcc-kwgroup-name', splitWords(config.words).length + ' 个词');
      var save = function () {
        var next = { on: (keywordConfig.groups[index] || {}).on !== false, words: input.value };
        keywordConfig.groups[index] = next;
        writeKeywordConfig(keywordConfig);
        count.textContent = splitWords(input.value).length + ' 个词';
        applyKeywordHighlight();
      };
      input.addEventListener('input', save);
      input.addEventListener('blur', save);
      wrap.appendChild(input);

      var tools = make('div', 'dcc-kwgroup-tools');
      tools.appendChild(count);
      wrap.appendChild(tools);
      return wrap;
    }

    function closeSettings() {
      if (settingsNode && settingsNode.parentNode) settingsNode.parentNode.removeChild(settingsNode);
      settingsNode = null;
      document.removeEventListener('mousedown', onSettingsOutside, true);
      window.removeEventListener('resize', positionSettings);
    }

    function onSettingsOutside(event) {
      if (!settingsNode) return;
      if (settingsNode.contains(event.target)) return;
      if (event.target && event.target.closest && event.target.closest('.dcc-panel')) return;
      closeSettings();
    }

    function toggleSettings() {
      if (settingsNode) { closeSettings(); return; }
      var node = document.createElement('div');
      node.className = 'dcc-settings';
      node.setAttribute('role', 'dialog');
      node.setAttribute('aria-label', '模型名关键词高亮设置');
      document.body.appendChild(node);
      settingsNode = node;
      keywordConfig = readKeywordConfig();
      renderSettings(node);
      positionSettings();
      document.addEventListener('mousedown', onSettingsOutside, true);
      window.addEventListener('resize', positionSettings);
    }

    function mountPanel() {
      removeStalePanels(null);
      claimOwnership();
      var node = document.createElement('div');
      node.className = 'dcc-panel';
      node.setAttribute('role', 'region');
      node.setAttribute('aria-label', '连接器积分总览');
      document.body.appendChild(node);
      panelNode = node;
      positionPanel();
      hideForeignPanels();
      var detachDrag = attachDrag(node);
      renderPanel(node, store.get());
      // 点页面空白处自动收起（展开态才收起，避免误触把用户正在看的内容折掉）。
      // 设置窗口挂在面板外、由它自己在 document capture 阶段处理关闭；这里要把它
      // 也算作「面板内」，否则点设置窗口会把面板一起收掉。
      function onDocPointerDown(event) {
        if (!store.get().shown) return;
        var target = event.target;
        if (target && target instanceof Node) {
          if (node.contains(target)) return;
          var settings = document.querySelector('.dcc-settings');
          if (settings && settings.contains(target)) return;
        }
        patch({ shown: false });
        writeShownFlag(false);
      }
      document.addEventListener('pointerdown', onDocPointerDown, true);
      // 收起态没有标题栏（已用 CSS 藏掉），整块面板都是「点一下展开」的热区。
      function onPanelClick() {
        // 刚拖过：这次 click 是拖拽的尾巴，不是「点一下展开」。
        if (Date.now() - dragEndedAt < 400) return;
        if (store.get().shown) return;
        patch({ shown: true });
        writeShownFlag(true);
      }
      node.addEventListener('click', onPanelClick);
      var unsubscribe = store.subscribe(function (state) {
        if (panelNode !== node) return;
        renderPanel(node, state);
        // 内容变了、高度就变了：拖过的位置要按新高度重新夹进视口。
        if (isMobileLayout()) positionPanel();
      });
      window.addEventListener('resize', positionPanel);
      var timer = setInterval(positionPanel, 3000);
      return function () {
        unsubscribe();
        clearInterval(timer);
        detachDrag();
        document.removeEventListener('pointerdown', onDocPointerDown, true);
        node.removeEventListener('click', onPanelClick);
        window.removeEventListener('resize', positionPanel);
        if (node.parentNode) node.parentNode.removeChild(node);
        if (panelNode === node) panelNode = null;
      };
    }

    // ── 会话图片条 ───────────────────────────────────────────────
    // 「当前会话产出的图」并排显示在输入框上方左侧，取图口径照 dsh-mobile-plugin：
    // 会话事件窗口里的 image 块只带 attachment 引用
    // （{attachmentId, mediaType, bytes, width, height}），字节要另取。
    // Web 端不必自带鉴权：客户端服务 ctx.get('uiConversation').imageUrl(sessionId,
    // attachment) 内部就是 session.readAttachment → 宿主 session.attachment，拿到字节
    // 后按 attachmentId 缓存 blob URL（同一张只向宿主要一次）。走插件自己的 HTTP 路由
    // 反而要自己处理 token，没必要。
    var IMAGE_STRIP_LIMIT = 30;
    var IMAGE_STRIP_TICK_MS = 1500;

    // 取一个客户端服务（cordis ctx.get）。插件 ctx 是 cordis 上下文，但不同宿主版本
    // 对「未 inject 也允许 get」的宽松程度不一样，所以顺带试 root 与 services 表。
    function clientService(ctx, name) {
      // cordis 的 ctx 是代理：读一个没在 inject 里声明过的属性会直接抛
      // `cannot get property "X" without inject`。所以「候选上下文」必须一个一个
      // 单独读、单独兜——写成数组字面量会在求值阶段就抛，整个函数当场失效
      // （图条因此一直挂不上去：首次 render 抛在 effect 里，被兜底吞掉，条子永不出现）。
      var targets = [];
      try { if (ctx) targets.push(ctx); } catch (error) { /* ignore */ }
      try { if (ctx && ctx.root) targets.push(ctx.root); } catch (error) { /* ignore */ }
      try { if (ctx && ctx.$root) targets.push(ctx.$root); } catch (error) { /* ignore */ }
      for (var index = 0; index < targets.length; index += 1) {
        var target = targets[index];
        if (!target) continue;
        try {
          if (typeof target.get === 'function') {
            var value = target.get(name);
            if (value) return value;
          }
        } catch (error) {
          /* 没有这个服务就继续 */
        }
        try {
          if (target.services && typeof target.services === 'object' && target.services[name]) {
            return target.services[name];
          }
        } catch (error) {
          /* ignore */
        }
      }
      return null;
    }

    // ── 可选依赖检测 ────────────────────────────────────────────────────────
    // claude-style 自己把 data-dsh-claude-style 挂在 body 上，这是最权威的信号：
    // 主题启用才有这个属性和那一整套 --dsh-claude-* 令牌。主题服务/id 只是兜底
    // （第三方主题可能用别的 id 名）；两个都没有就一律不生效 hack。
    function claudeStyleActive() {
      try {
        if (document.body && typeof document.body.hasAttribute === 'function' &&
            document.body.hasAttribute('data-dsh-claude-style')) return true;
      } catch (error) { /* ignore */ }
      try {
        var theme = clientService(ctxRef, 'theme');
        if (theme && typeof theme.getTheme === 'function') {
          var snapshot = theme.getTheme();
          var activeId = snapshot && snapshot.active && snapshot.active.id;
          var preference = snapshot && snapshot.preference;
          if (typeof activeId === 'string' && /claude/i.test(activeId)) return true;
          if (typeof preference === 'string' && /claude/i.test(preference)) return true;
        }
      } catch (error) { /* ignore */ }
      try {
        var value = window.getComputedStyle(document.body).getPropertyValue('--dsh-claude-status-running');
        if (typeof value === 'string' && value.trim() !== '') return true;
      } catch (error) { /* ignore */ }
      return false;
    }

    // armory 的入口档位键在它自己的 localStorage 里；节点还没挂上时凭这个键也能认出装过。
    function armoryActiveNow() {
      try {
        if (document.querySelector('.dsh-mcp-quick, .dsh-mcp-fab, .dsh-mcp-menu')) return true;
      } catch (error) { /* ignore */ }
      try {
        return window.localStorage.getItem(ARMORY_ENTRY_KEY) !== null;
      } catch (error) { return false; }
    }

    function pocketActiveNow() {
      try { return !!document.querySelector('[data-mobile-nav]'); } catch (error) { return false; }
    }

    // 主题切走后把已经贴上的胶囊/高亮摘干净：光停掉新写入会留下上一主题的残影。
    function clearThemeHacks() {
      var selectors = ['.dcc-mtag', '.dcc-ltag', '.dcc-gcredits', '.dsh-claude-model-name[data-dcc-kw]'];
      for (var index = 0; index < selectors.length; index += 1) {
        var nodes = document.querySelectorAll(selectors[index]);
        for (var nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
          var node = nodes[nodeIndex];
          if (selectors[index].indexOf('data-dcc-kw') >= 0) node.removeAttribute('data-dcc-kw');
          else if (node.parentNode) node.parentNode.removeChild(node);
        }
      }
    }

    function setOptionalStyle(node, css) {
      if (!node || node.textContent === css) return;
      node.textContent = css;
    }

    // 每次主题/依赖变化都重算一次。返回主题状态是否翻转，供调用方立刻重画节点。
    function syncOptionalStyles() {
      var wasClaude = claudeActive;
      claudeActive = claudeStyleActive();
      armoryActive = armoryActiveNow();
      pocketActive = pocketActiveNow();
      if (!optionalStyleNodes) return claudeActive !== wasClaude;
      setOptionalStyle(optionalStyleNodes.claude, claudeActive ? CSS_CLAUDE : '');
      setOptionalStyle(optionalStyleNodes.armory, armoryActive ? CSS_ARMORY : '');
      setOptionalStyle(optionalStyleNodes.pocket, pocketActive ? CSS_POCKET : '');
      // 图片条右侧原本给主题的像素蟹留了 112px；没启用主题就不留这块空白。
      try {
        var strip = document.querySelector('.dcc-imgstrip[data-dsh-plugin="dsh-connect-credits"]');
        if (strip) strip.style.right = claudeActive ? '' : 'var(--dcc-strip-right,0px)';
      } catch (error) { /* ignore */ }
      if (claudeActive === wasClaude) return false;
      if (!claudeActive) clearThemeHacks();
      else {
        applyModelTags();
        applyKeywordHighlight();
        applyProviderCredits(store.get());
      }
      return true;
    }

    function involvesOptionalNodes(record) {
      var list = [];
      if (record.addedNodes && record.addedNodes.length) list = list.concat(Array.prototype.slice.call(record.addedNodes));
      if (record.removedNodes && record.removedNodes.length) list = list.concat(Array.prototype.slice.call(record.removedNodes));
      for (var index = 0; index < list.length; index += 1) {
        var node = list[index];
        if (!node || node.nodeType !== 1) continue;
        var selector = '.dsh-mcp-quick, .dsh-mcp-fab, .dsh-mcp-menu, [data-mobile-nav], [data-dsh-claude-part], .dsh-claude-model-popover';
        if (node.matches && node.matches(selector)) return true;
        if (node.querySelector && node.querySelector(selector)) return true;
      }
      return false;
    }

    // 一段样式一个 <style>：依赖变化时只改自己的那一段，不重插基础样式。
    function installOptionalStyles(ctx) {
      var roles = ['claude', 'armory', 'pocket'];
      optionalStyleNodes = {};
      for (var index = 0; index < roles.length; index += 1) {
        var node = document.createElement('style');
        node.setAttribute('data-dsh-plugin', 'dsh-connect-credits');
        node.setAttribute('data-dcc-role', roles[index]);
        document.head.appendChild(node);
        optionalStyleNodes[roles[index]] = node;
      }
      syncOptionalStyles();
      var offTheme = null;
      if (ctx && typeof ctx.on === 'function') offTheme = ctx.on('theme/change', function () { syncOptionalStyles(); });
      var observer = typeof MutationObserver === 'function'
        ? new MutationObserver(function (records) {
            for (var index = 0; index < records.length; index += 1) {
              var record = records[index];
              if (record.type === 'attributes') { syncOptionalStyles(); return; }
              if (involvesOptionalNodes(record)) { syncOptionalStyles(); return; }
            }
          })
        : null;
      if (observer) {
        // 极早加载时 body 可能还没建好：先挂 documentElement，等 body 出现再重算。
        observer.observe(document.body || document.documentElement, {
          attributes: true,
          attributeFilter: ['data-dsh-claude-style', 'data-dsh-claude-palette', 'data-mobile-nav'],
          childList: true,
          subtree: true
        });
      }
      window.addEventListener('resize', syncOptionalStyles);
      return function () {
        if (offTheme) offTheme();
        if (observer) observer.disconnect();
        window.removeEventListener('resize', syncOptionalStyles);
        for (var role in optionalStyleNodes) {
          var styleNode = optionalStyleNodes[role];
          if (styleNode && styleNode.parentNode) styleNode.parentNode.removeChild(styleNode);
        }
        optionalStyleNodes = null;
      };
    }

    // 主视图正在看的会话：uiSession.current.value.key。
    // 兜底认 DOM 上的 data-session-id（手机端主视图第一次挂载时 current 可能还是空的）。
    function currentSessionId(ctx) {
      var uiSession = clientService(ctx, 'uiSession');
      var current = uiSession && uiSession.current;
      var value = current && current.value;
      var key = value && (value.key || value.sessionId || value.id);
      if (typeof key === 'string' && key) return key;
      var node = document.querySelector('[data-session-id]');
      var attr = node && node.getAttribute('data-session-id');
      return typeof attr === 'string' && attr ? attr : '';
    }

    function isImageAttachment(attachment) {
      if (!attachment || typeof attachment !== 'object') return false;
      var mediaType = attachment.mediaType;
      return typeof mediaType === 'string' && mediaType.indexOf('image/') === 0;
    }

    // 深搜一个事件对象里的图片块。块形状只有两种（sc_client.js attachmentRefsIn 的判据）：
    // {type:'image', attachment} 与 {type:'file', attachment:{mediaType:'image/…'}}。
    // 别处出现的 attachment 不是正文图，跳过——不然会给工具输入里的附件也出缩略图。
    function collectImageAttachments(value, depth, state, sink) {
      if (!value || typeof value !== 'object') return;
      if (state.visits >= state.max || depth > 8) return;
      state.visits += 1;
      if (state.seen.has(value)) return;
      state.seen.add(value);
      if (Array.isArray(value)) {
        for (var index = 0; index < value.length; index += 1) {
          collectImageAttachments(value[index], depth + 1, state, sink);
        }
        return;
      }
      if (value.type === 'image' && value.attachment && typeof value.attachment === 'object') {
        if (value.attachment.attachmentId) sink.push(value.attachment);
        return;
      }
      if (value.type === 'file' && isImageAttachment(value.attachment)) {
        sink.push(value.attachment);
        return;
      }
      var keys = Object.keys(value);
      for (var index2 = 0; index2 < keys.length; index2 += 1) {
        if (keys[index2] === 'attachment') continue;
        var child = value[keys[index2]];
        if (child && typeof child === 'object') collectImageAttachments(child, depth + 1, state, sink);
      }
    }

    // 会话事件窗口：session.eventSource.getSnapshot() → {entries:[{event}], revision}。
    function sessionEventSource(ctx, sessionId) {
      var sessions = clientService(ctx, 'sessions');
      if (!sessions || typeof sessions.binding !== 'function') return null;
      var binding = null;
      try {
        binding = sessions.binding(sessionId);
      } catch (error) {
        return null;
      }
      var session = binding && (binding.session || binding);
      return session && session.eventSource ? session.eventSource : null;
    }

    // 从窗口里倒着扫（最新在前），按 attachmentId 去重，最多 IMAGE_STRIP_LIMIT 张。
    //
    // 预算按「每条事件」和「整次重扫」两级给：只给一个全局预算时，靠前的几条大消息
    // 就能把它吃光（实测 960 条窗口、一条 6000 额度只够扫最近一小段，8 张图只出 2 张）。
    // 单条封顶保证一条超大消息不会饿死别的，全局封顶保证整次重扫有上界（实测 3000 条
    // 窗口扫满 30 张约 5ms，而重扫只在 revision 变化时发生）。
    var IMAGE_SCAN_ENTRY_VISITS = 4000;
    var IMAGE_SCAN_TOTAL_VISITS = 40000;

    function imageAttachmentsFromSnapshot(snapshot) {
      var entries = (snapshot && snapshot.entries) || [];
      var seen = new Set();
      var spent = 0;
      var out = [];
      var known = new Set();
      for (var index = entries.length - 1; index >= 0 && out.length < IMAGE_STRIP_LIMIT; index -= 1) {
        if (spent >= IMAGE_SCAN_TOTAL_VISITS) break;
        var entry = entries[index];
        var sink = [];
        var state = { visits: 0, max: IMAGE_SCAN_ENTRY_VISITS, seen: seen };
        collectImageAttachments(entry && entry.event ? entry.event : entry, 0, state, sink);
        spent += state.visits;
        for (var index2 = sink.length - 1; index2 >= 0; index2 -= 1) {
          var attachment = sink[index2];
          var id = String(attachment.attachmentId);
          if (known.has(id)) continue;
          known.add(id);
          out.push(attachment);
          if (out.length >= IMAGE_STRIP_LIMIT) break;
        }
      }
      return out;
    }

    // 兜底：自己向宿主要字节再拼 blob URL（旧宿主没有 uiConversation.imageUrl 时）。
    function readAttachmentBlobUrl(ctx, sessionId, attachment) {
      var sessions = clientService(ctx, 'sessions');
      var binding = null;
      try {
        binding = sessions && typeof sessions.binding === 'function' ? sessions.binding(sessionId) : null;
      } catch (error) {
        binding = null;
      }
      var session = binding && (binding.session || binding);
      if (!session || typeof session.readAttachment !== 'function') return Promise.resolve('');
      return Promise.resolve(session.readAttachment(attachment)).then(function (result) {
        var value = result && result.value;
        var bytes = value && value.data;
        if (!value || !bytes) return '';
        if (typeof bytes === 'string') {
          var binary = atob(bytes);
          var array = new Uint8Array(binary.length);
          for (var index = 0; index < binary.length; index += 1) array[index] = binary.charCodeAt(index);
          bytes = array;
        }
        return URL.createObjectURL(new Blob([bytes], { type: value.mediaType || attachment.mediaType || 'image/png' }));
      });
    }

    // 取可显示的 URL：优先 uiConversation.imageUrl（会话内缓存，同一张只取一次），
    // 失败再退回自己拼 blob。
    function attachmentUrl(ctx, sessionId, attachment, cache) {
      var id = String(attachment.attachmentId);
      if (cache[id]) return Promise.resolve(cache[id]);
      var uiConversation = clientService(ctx, 'uiConversation');
      var promise;
      if (uiConversation && typeof uiConversation.imageUrl === 'function') {
        promise = Promise.resolve()
          .then(function () { return uiConversation.imageUrl(sessionId, attachment); })
          .catch(function () { return readAttachmentBlobUrl(ctx, sessionId, attachment); });
      } else {
        promise = readAttachmentBlobUrl(ctx, sessionId, attachment);
      }
      return promise.then(function (url) {
        if (url) cache[id] = url;
        return url || '';
      }).catch(function () {
        return '';
      });
    }

    function mountSessionImages(ctx) {
      var strip = null;
      var renderedKey = '';
      var revisionKey = '';
      var cachedRefs = [];
      var cache = Object.create(null);
      var disposed = false;
      var pending = false;
      // 事件窗口是有界的：图会随着历史滚动「滚出窗口」。用户已经看到过的那条不能
      // 因为窗口挪动就消失，所以按会话记一份「最近一次看到的清单」。
      var lastGoodSession = '\u0000none';
      var lastGoodRefs = [];
      var unsubscribe = null;
      var unsubscribedSession = '';

      function detach() {
        if (strip && strip.parentNode) strip.parentNode.removeChild(strip);
        strip = null;
        renderedKey = '';
        // 新条子是空白的，位移得重算一遍（否则会沿用上一根条子的 --dcc-strip-lift）。
        lastLift = -1;
      }

      function bindSource(sessionId) {
        if (sessionId === unsubscribedSession) return;
        unsubscribedSession = sessionId;
        if (typeof unsubscribe === 'function') {
          try { unsubscribe(); } catch (error) { /* ignore */ }
        }
        unsubscribe = null;
        try {
          var source = sessionId ? sessionEventSource(ctx, sessionId) : null;
          if (source && typeof source.subscribe === 'function') {
            unsubscribe = source.subscribe(function () { schedule(); });
          }
        } catch (error) {
          unsubscribe = null;
        }
      }

      // 图片条挂哪儿：跟着蟹走。蟹（dsh-claude-style 的 mascot）挂在 composerStack 上，
      // 靠 bottom:100% 让底边落在 stack 顶、也就是 card 上沿之外那条横带；图片条若挂在
      // card 里，底边只到 card 顶，正好横跨 card 顶部的任务行/附件区 —— 视觉上就成了
      // 「图片压住任务列表」。同一宿主才有同一个高度带，所以宿主按优先级取：
      // 蟹的 stack 锚点 → 蟹的 panel 锚点 → 向上找 _composerStack 祖先 → 退化到卡片。
      function stripHost() {
        var card = document.querySelector('[data-composer-card="true"]');
        // 蟹锚点是 claude-style 专属；没启用主题就别去找它，直接走通用兜底。
        var anchor = claudeActive
          ? (document.querySelector('[data-dsh-claude-crab-anchor="stack"]')
            || document.querySelector('[data-dsh-claude-crab-anchor="panel"]'))
          : null;
        if (anchor) return anchor;
        if (card && card.parentElement) {
          var up = card.parentElement.closest('[class$="_composerStack"]');
          if (up) return up;
        }
        return card;
      }

      function ensureStrip() {
        var host = stripHost();
        if (!host) { strip = null; return null; }
        if (!strip) {
          strip = document.createElement('div');
          strip.className = 'dcc-imgstrip';
          strip.setAttribute('data-dsh-plugin', 'dsh-connect-credits');
          lastLift = -1;
          // 宿主自己带 pointerdown（拖拽 / 选工作区），条子里的横向滚动与点按都要隔离掉。
          strip.addEventListener('pointerdown', function (event) {
            if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
          });
        }
        // 横向夹回卡片内沿：宿主可能比卡片左右各宽一圈（composerStack 的
        // --dsh-composer-side-clearance，实测 16px）。裸用 left:0 / right:112px 的话，
        // 条子左端会跑到卡片左沿之外、缩略图被屏幕边裁掉。这里每轮用实测 rect 写两个
        // 偏移变量，宿主就是卡片时两值都是 0，等价于原来的 left:0 / right:112px。
        try {
          var card = document.querySelector('[data-composer-card="true"]');
          if (card) {
            var hb = host.getBoundingClientRect();
            var cb = card.getBoundingClientRect();
            strip.style.setProperty('--dcc-strip-left', Math.max(0, Math.round(cb.left - hb.left)) + 'px');
            strip.style.setProperty('--dcc-strip-right', Math.max(0, Math.round(hb.right - cb.right)) + 'px');
          }
        } catch (error) { /* ignore */ }
        // 浮在宿主上沿之外，所以宿主必须是定位祖先：composerStack 因为挂了蟹本来就是
        // relative，但换皮肤/换宿主版本可能变，这里补一手（值是 relative 就不动，避免每次重排）。
        try {
          if (window.getComputedStyle(host).position === 'static') host.style.position = 'relative';
        } catch (error) { /* ignore */ }
        if (strip.parentNode !== host || host.firstChild !== strip) host.insertBefore(strip, host.firstChild);
        return strip;
      }

      // 任务清单（dsh-task-progress）是 `position:fixed` 贴在右下角的一层浮层
      // （`.dtp-overlay`，bottom:96px，z-index:900），而图条是从 composer 卡片上沿
      // 往外浮的。手机上两者正好撞在同一个高度：小样压着任务卡片的标题行，看着像坏了。
      // 所以清单在时把图条整体抬到它上面；桌面上两者能左右并排就不动。
      var TASK_OVERLAY_GAP = 8;
      // -1 表示「还没算过」：新条子必须无条件写一次，否则沿用上一根条子的旧位移。
      var lastLift = -1;

      function stripLift(card, node) {
        var cardTop = card.getBoundingClientRect().top;
        var stripBox = node.getBoundingClientRect();
        var lift = 0;
        var overlays = document.querySelectorAll('.dtp-overlay');
        // dsh-task-progress 没装 / 没展开时一个浮层都没有，图条保持原位即可。
        if (overlays.length === 0) return 0;
        for (var index = 0; index < overlays.length; index += 1) {
          var box = overlays[index].getBoundingClientRect();
          if (box.height <= 0 || box.width <= 0) continue;
          // 水平方向能并排（桌面：图条靠左、清单靠右）就不该动，否则会白抬一段空白。
          if (box.right <= stripBox.left || box.left >= stripBox.right) continue;
          // 清单跑到输入框下面去了（折叠/贴边），那它已经不在图条这条带上，也不该抬。
          var delta = cardTop - box.top + TASK_OVERLAY_GAP;
          if (delta > lift) lift = delta;
        }
        if (lift <= 0) return 0;
        // 抬出屏幕等于把图条弄丢：宁可压回去一点，也不能整条看不见。
        var stripHeight = node.offsetHeight || 44;
        var most = cardTop - stripHeight - 9;
        return Math.min(lift, Math.max(0, most));
      }

      function applyStripLift(card, node) {
        var lift = stripLift(card, node);
        // 每 1.5s 都写一次同样的值等于白让浏览器跟着重排；只在真变了才写。
        if (lift === lastLift) return;
        lastLift = lift;
        node.style.setProperty('--dcc-strip-lift', lift + 'px');
      }

      // 页面内看图：一层全屏遮罩 + 原图，点遮罩 / 按 Esc / 点关闭按钮收起。
      // 用 document.body 上的单例节点，切换会话、卡片重建都不会留下孤儿。
      // 多张图时支持左右切换：手机上左右滑，桌面上按 ← → 或点两侧箭头。
      var viewer = null;
      var viewerItems = [];
      var viewerIndex = 0;
      var viewerSession = '';
      var viewerImg = null;
      var viewerCount = null;
      var viewerPrev = null;
      var viewerNext = null;
      // 底部胶片条里的 <img>，和 viewerItems 一一对应，用来同步高亮。
      var viewerStrip = null;
      var viewerThumbs = [];
      // 滑完手指抬起时浏览器还会补一个 click，别让那一下把大图关掉。
      var viewerSwiped = false;

      function closeViewer() {
        if (!viewer) return;
        closeImageMenu();
        if (viewer.parentNode) viewer.parentNode.removeChild(viewer);
        viewer = null;
        viewerItems = [];
        viewerImg = null;
        viewerCount = null;
        viewerPrev = null;
        viewerNext = null;
        viewerStrip = null;
        viewerThumbs = [];
        viewerSwiped = false;
        document.removeEventListener('keydown', onViewerKey, true);
      }

      // 给 <img> 换地址的统一入口：先摘掉 data-ready，等 load 回来再挂上。
      // 直接改 src 的话，从赋值到解码完成之间浏览器会先画一个破图占位（alt 文字 + 图标），
      // 在深色遮罩上闪一下很明显。CSS 里 data-ready 之前一律透明，就不会看到那一帧。
      function setImageSrc(img, url) {
        if (!img) return;
        img.removeAttribute('data-ready');
        img.src = url;
      }

      // 懒取：缩略图没被点过的那几张，进查看层时才向宿主要 URL。
      // 拿到后主图和底部小样一起补上，别让小样一直是空框。
      function viewerSrcAt(index) {
        var item = viewerItems[index];
        if (!item) return '';
        if (item.src) return item.src;
        attachmentUrl(ctx, viewerSession, item.attachment, cache).then(function (url) {
          if (!url) return;
          item.src = url;
          if (viewer && viewerIndex === index && viewerImg) setImageSrc(viewerImg, url);
          var thumb = viewerThumbs[index];
          if (thumb) setImageSrc(thumb, url);
        });
        return '';
      }

      function paintViewer() {
        if (!viewer || !viewerImg) return;
        var total = viewerItems.length;
        var item = viewerItems[viewerIndex];
        viewerImg.alt = (item && item.attachment && item.attachment.name) || '会话图片';
        var src = viewerSrcAt(viewerIndex);
        if (src) setImageSrc(viewerImg, src);
        else { viewerImg.removeAttribute('data-ready'); viewerImg.removeAttribute('src'); }
        if (viewerCount) {
          viewerCount.textContent = total > 1 ? (viewerIndex + 1) + ' / ' + total : '';
        }
        var many = total > 1;
        if (viewerPrev) viewerPrev.hidden = !many || viewerIndex === 0;
        if (viewerNext) viewerNext.hidden = !many || viewerIndex === total - 1;
        // 胶片条高亮跟着走，当前那张亮起来，其余压暗。
        for (var thumbIndex = 0; thumbIndex < viewerThumbs.length; thumbIndex += 1) {
          var thumb = viewerThumbs[thumbIndex];
          if (!thumb) continue;
          if (thumbIndex === viewerIndex) thumb.setAttribute('data-active', 'true');
          else thumb.removeAttribute('data-active');
        }
        if (viewerStrip && many) {
          var active = viewerThumbs[viewerIndex];
          if (active && typeof active.scrollIntoView === 'function') {
            // 图多到横向溢出时，把当前小样滚进可视区（别用 smooth，翻页快时会拖影）。
            try { active.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (error) { /* ignore */ }
          }
        }
      }

      function stepViewer(delta) {
        if (!viewer) return;
        var next = viewerIndex + delta;
        if (next < 0 || next >= viewerItems.length) return;
        viewerIndex = next;
        paintViewer();
      }

      function onViewerKey(event) {
        if (!event) return;
        if (event.key === 'Escape') {
          // 先收菜单：Esc 在菜单开着时只关菜单，别一下把大图也关了。
          if (closeImageMenu()) return;
          closeViewer();
          return;
        }
        if (event.key === 'ArrowLeft') { stepViewer(-1); return; }
        if (event.key === 'ArrowRight') { stepViewer(1); }
      }

      // === 复制 / 下载 ===
      // 大图是 blob: 地址，宿主的默认右键菜单对它常常是灰的（「复制图片」不可用），
      // 所以这里自己做一份菜单：读 blob → 转 PNG → 写系统剪贴板 / 触发下载。

      var imageMenu = null;
      var toastTimer = 0;

      function showToast(text) {
        var node = document.querySelector('.dcc-imgtoast[data-dsh-plugin="dsh-connect-credits"]');
        if (!node) {
          node = document.createElement('div');
          node.className = 'dcc-imgtoast';
          node.setAttribute('data-dsh-plugin', 'dsh-connect-credits');
          document.body.appendChild(node);
        }
        node.textContent = text;
        node.setAttribute('data-on', 'true');
        if (toastTimer) window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(function () {
          node.removeAttribute('data-on');
        }, 1600);
      }

      function closeImageMenu() {
        if (!imageMenu) return false;
        if (imageMenu.parentNode) imageMenu.parentNode.removeChild(imageMenu);
        imageMenu = null;
        document.removeEventListener('pointerdown', onMenuOutside, true);
        return true;
      }

      function onMenuOutside(event) {
        if (imageMenu && event && imageMenu.contains(event.target)) return;
        closeImageMenu();
      }

      // 读字节：blob: 直接 fetch，http(s) 也走 fetch（同源/宿主的图都允许）。
      function loadImageBlob(src) {
        return fetch(src).then(function (response) {
          if (!response.ok) throw new Error('HTTP ' + response.status);
          return response.blob();
        });
      }

      // 剪贴板只稳定接受 image/png：别的格式先画到 canvas 再导出 PNG。
      function toPngBlob(blob) {
        if (blob.type === 'image/png') return Promise.resolve(blob);
        return new Promise(function (resolve, reject) {
          var url = URL.createObjectURL(blob);
          var image = new Image();
          image.onload = function () {
            try {
              var canvas = document.createElement('canvas');
              canvas.width = image.naturalWidth || image.width;
              canvas.height = image.naturalHeight || image.height;
              canvas.getContext('2d').drawImage(image, 0, 0);
              canvas.toBlob(function (png) {
                URL.revokeObjectURL(url);
                if (png) resolve(png);
                else reject(new Error('toBlob failed'));
              }, 'image/png');
            } catch (error) {
              URL.revokeObjectURL(url);
              reject(error);
            }
          };
          image.onerror = function () {
            URL.revokeObjectURL(url);
            reject(new Error('decode failed'));
          };
          image.src = url;
        });
      }

      function copyImage(src) {
        if (!src) return;
        loadImageBlob(src).then(toPngBlob).then(function (png) {
          if (!navigator.clipboard || typeof window.ClipboardItem !== 'function') {
            throw new Error('clipboard unavailable');
          }
          return navigator.clipboard.write([new window.ClipboardItem({ 'image/png': png })]);
        }).then(function () {
          showToast('已复制图片');
        }).catch(function () {
          showToast('复制失败，可改用下载');
        });
      }

      function downloadImage(src, name) {
        if (!src) return;
        var fallback = 'image-' + Date.now() + '.png';
        var filename = String(name || fallback).replace(/[\\/:*?"<>|]/g, '_');
        if (!/\.[a-z0-9]{2,5}$/i.test(filename)) filename += '.png';
        // 用 <a download>：blob: 地址能直接落盘，不需要额外权限。
        var link = document.createElement('a');
        link.href = src;
        link.download = filename;
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        showToast('已开始下载');
      }

      function openImageMenu(x, y, src, name) {
        closeImageMenu();
        var menu = document.createElement('div');
        menu.className = 'dcc-imgmenu';
        menu.setAttribute('data-dsh-plugin', 'dsh-connect-credits');
        var copy = document.createElement('button');
        copy.type = 'button';
        copy.textContent = '复制图片';
        copy.addEventListener('click', function () {
          closeImageMenu();
          copyImage(src);
        });
        var save = document.createElement('button');
        save.type = 'button';
        save.textContent = '下载图片';
        save.addEventListener('click', function () {
          closeImageMenu();
          downloadImage(src, name);
        });
        menu.appendChild(copy);
        menu.appendChild(save);
        document.body.appendChild(menu);
        // 贴边时翻到指针另一侧，别让菜单出屏。
        var box = menu.getBoundingClientRect();
        var left = x;
        var top = y;
        if (left + box.width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - box.width - 8);
        if (top + box.height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - box.height - 8);
        menu.style.left = left + 'px';
        menu.style.top = top + 'px';
        imageMenu = menu;
        // 点别处收菜单（capture 阶段，先于查看层的 click 处理）。
        window.setTimeout(function () {
          document.addEventListener('pointerdown', onMenuOutside, true);
        }, 0);
      }

      function currentViewerName() {
        var item = viewerItems[viewerIndex];
        return (item && item.attachment && item.attachment.name) || '';
      }

      // 插入输入框 = 把这张图当成「用户拖进来的文件」交给 composer。
      //
      // 早先的做法是冒充一次粘贴（派发 ClipboardEvent）。宿主并没有在 document 上挂 paste
      // 监听：粘贴是编辑器命令层（registerCommand(keymap.paste)）在处理，只有事件真正落在
      // 编辑器内容区才会被消费。所以那条路在 Electron/Windows 下必然落空——这就是「插入失败」。
      //
      // 宿主收文件只有两条纯 DOM 的路，都能被程序化触发：
      //  1) document 上的拖放监听（installDocumentDropEvents）：dataTransfer.types 含 "Files"
      //     就调 onAddFiles(files)，并且自己 preventDefault。
      //  2) composer 里的隐藏 <input type="file" multiple>：onChange 里把 files 交给同一个
      //     intakeFiles。
      // 两条路都汇到 intakeFiles，那里做类型/大小校验后真正挂到草稿上，所以校验也由宿主负责。
      // 判断成没成：drop 事件被 preventDefault（dispatchEvent 返回 false），或 file input 能被赋值。
      function composerDropTarget() {
        var card = document.querySelector('[data-composer-card="true"]') || document.querySelector('[data-composer-card]');
        return card || document;
      }

      function buildImageTransfer(blob, filename) {
        var data = new window.DataTransfer();
        data.items.add(new File([blob], filename, { type: blob.type || 'image/png' }));
        return data;
      }

      // 走宿主在 document 上装的那套拖放监听。它只认 dataTransfer.types 里的 "Files"，
      // 拿到文件后在 onDrop 里 preventDefault 并交给 intakeFiles —— 所以「有没有被
      // preventDefault」正好是「宿主收没收下」的判据。
      function tryDropImage(data) {
        if (typeof window.DragEvent !== 'function') return false;
        var target = composerDropTarget();
        var drop;
        try {
          var transfer = { bubbles: true, cancelable: true, dataTransfer: data };
          target.dispatchEvent(new window.DragEvent('dragenter', transfer));
          target.dispatchEvent(new window.DragEvent('dragover', transfer));
          drop = new window.DragEvent('drop', transfer);
        } catch (e) {
          return false; // 这两个只是让宿主进入 drag 状态，构造不出来就整体退兜底
        }
        return !target.dispatchEvent(drop);
      }

      // 拖放没被接住时退回到 composer 里那个隐藏的 file input。
      // 注意 assign 到 input.files 在 Chrome 里对 FileList 是只读的，只能用 DataTransfer
      // 造出来的 files 整个赋过去——这正是上面 buildImageTransfer 的产物。
      function tryPickImage(data) {
        var card = composerDropTarget();
        var input = card.querySelector ? card.querySelector('input[type="file"]') : null;
        if (!input) input = document.querySelector('input[type="file"]');
        if (!input || input.disabled) return false;
        try {
          input.files = data.files;
        } catch (e) {
          return false;
        }
        if (!input.files || input.files.length === 0) return false;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }

      // 把光标送回输入框：宿主用的是 Lexical（contenteditable），找不到再退 textarea。
      function focusComposer() {
        var card = document.querySelector('[data-composer-card="true"]');
        if (!card) return false;
        var editor = card.querySelector('[contenteditable="true"]') || card.querySelector('textarea');
        if (!editor) return false;
        try {
          if (typeof editor.focus === 'function') editor.focus({ preventScroll: true });
          if (editor.tagName !== 'TEXTAREA') {
            // 光标落到最后一段的末尾：直接选编辑器根节点会把插入点放到段落外面，
            // Lexical 认为那不在内容里，用户还得再点一下才打得出字。
            var block = editor.lastElementChild || editor;
            var selection = window.getSelection && window.getSelection();
            if (selection && typeof document.createRange === 'function') {
              var range = document.createRange();
              range.selectNodeContents(block);
              range.collapse(false);
              selection.removeAllRanges();
              selection.addRange(range);
            }
          }
        } catch (error) { /* 拿不到焦点就算了，不打断插入 */ }
        return true;
      }

      // 宿主 reject 时也会 preventDefault（它只是拦下浏览器默认的「打开文件」行为），
      // 所以 preventDefault 只能证明「有人接了」，不能证明「真挂上去了」。
      // 更要紧的是：宿主在 locked / machineBusy（正在生成、正在提交）时，onDrop 先
      // preventDefault，才进 intakeFiles，而 intakeFiles 第一行就直接 return ——
      // 事件被接住、文件却没挂上。只看返回值会把这种「静默拒绝」报成成功。
      // 所以真正的判据只有一条：composer 附件栏里的图片项有没有变多。
      // 宿主类名是哈希过的（形如 .yTDIAG_imageItem），按后缀匹配才稳；
      // 插件自己的小样叫 .dcc-imgstrip-thumb，不会混进来。
      function composerAttachmentCount() {
        return document.querySelectorAll('[class*="_imageItem"]').length;
      }

      // 轮询等附件栏长出一张：上传要过一拍，同步读一定读不到。
      function waitForAttachmentGain(before, timeoutMs, done) {
        var startedAt = Date.now();
        (function poll() {
          if (disposed) { done(false); return; }
          if (composerAttachmentCount() > before) { done(true); return; }
          if (Date.now() - startedAt >= timeoutMs) { done(false); return; }
          window.setTimeout(poll, 120);
        })();
      }

      function safeTry(fn, data) {
        try {
          return !!fn(data);
        } catch (error) {
          return false;
        }
      }

      // 看图里当前这张的地址：小样点过就有 item.src，没点过（懒取）就现取一次。
      // 以前这里直接 `viewerSrcAt(i) || 大图 src` 同步取值，都在解码中时拿到空串，
      // 于是整个插入静默不动 —— 界面上就是「点了没反应」。
      // 必须在 closeViewer 之前调用：它会清空 viewerItems 和 viewerSession。
      function viewerSrcPromise(index, shownUrl) {
        if (shownUrl) return Promise.resolve(shownUrl);
        var item = viewerItems[index];
        if (!item) return Promise.resolve('');
        if (item.src) return Promise.resolve(item.src);
        var session = viewerSession;
        return attachmentUrl(ctx, session, item.attachment, cache).then(function (url) {
          if (!url) return '';
          item.src = url;
          return url;
        }).catch(function () { return ''; });
      }

      function insertIntoComposer(src, name) {
        var filename = String(name || '').replace(/[\\/:*?"<>|]/g, '_');
        if (!filename) filename = 'image-' + Date.now() + '.png';
        if (!/\.[a-z0-9]{2,5}$/i.test(filename)) filename += '.png';
        var start = src && typeof src.then === 'function' ? src : Promise.resolve(src || '');
        start.then(function (url) {
          if (!url) throw new Error('no-src');
          return loadImageBlob(url);
        }).then(function (blob) {
          if (typeof window.DataTransfer !== 'function') throw new Error('unsupported');
          var before = composerAttachmentCount();
          var data = buildImageTransfer(blob, filename);
          var accepted = safeTry(tryDropImage, data);
          // 事件被接住（preventDefault）就只等它落地：再补一次 file input 会插两张。
          // 没被接住才说明这套宿主没装 document 拖放监听，退到隐藏 file input。
          if (accepted) {
            waitForAttachmentGain(before, 1500, function (landed) {
              if (landed) {
                showToast('已插入输入框');
              } else {
                // 派发成功却一直没挂上：宿主的 intakeFiles 这会儿不收（生成中 / 提交中），
                // 它自己会弹原因，这里只说清楚状态，别让人以为点坏了。
                showToast('输入框这会儿不收图，稍后再试或先复制');
              }
              focusComposer();
            });
            return;
          }
          var picked = safeTry(tryPickImage, data);
          if (!picked) {
            showToast('插入失败，可改用复制');
            focusComposer();
            return;
          }
          waitForAttachmentGain(before, 1500, function (landedByPick) {
            showToast(landedByPick ? '已插入输入框' : '输入框这会儿不收图，稍后再试或先复制');
            focusComposer();
          });
        }).catch(function () {
          showToast('插入失败，可改用复制');
          focusComposer();
        });
      }

      function openViewer(items, index, sessionId) {
        closeViewer();
        viewerItems = items.slice();
        // index 可能来自闭包捕获不到的位置（早先 IIFE 少传一个参数，导致 NaN，
        // 底部计数显示成「NaN / 2」、图也定位不到）：非有限值一律回落到第一张。
        var start = typeof index === 'number' && isFinite(index) ? Math.floor(index) : 0;
        viewerIndex = Math.max(0, Math.min(start, viewerItems.length - 1));
        viewerSession = sessionId || '';
        var layer = document.createElement('div');
        layer.className = 'dcc-imgview';
        layer.setAttribute('data-dsh-plugin', 'dsh-connect-credits');
        var full = document.createElement('img');
        full.alt = '会话图片';
        // 解码完成才让它现身；加载失败就留一个空遮罩，别挂个破图在那儿。
        full.addEventListener('load', function () { full.setAttribute('data-ready', 'true'); });
        full.addEventListener('error', function () { full.removeAttribute('data-ready'); });
        layer.appendChild(full);
        var count = document.createElement('div');
        count.className = 'dcc-imgview-count';
        layer.appendChild(count);
        // 底部胶片条：整组图的小样，点哪张跳哪张。只有一张图时不建，省得挡视线。
        var strip = null;
        var thumbs = [];
        // 先把数组挂上去：viewerSrcAt 是异步回调里补图，回调回来时必须找得到小样节点。
        viewerThumbs = thumbs;
        if (viewerItems.length > 1) {
          strip = document.createElement('div');
          strip.className = 'dcc-imgview-strip';
          strip.setAttribute('data-dsh-plugin', 'dsh-connect-credits');
          for (var thumbIndex = 0; thumbIndex < viewerItems.length; thumbIndex += 1) {
            (function (position) {
              var thumb = document.createElement('img');
              thumb.alt = (viewerItems[position].attachment && viewerItems[position].attachment.name) || '会话图片 ' + (position + 1);
              thumb.loading = 'lazy';
              thumb.decoding = 'async';
              thumb.addEventListener('load', function () { thumb.setAttribute('data-ready', 'true'); });
              thumb.addEventListener('error', function () {
                // 单张取不到就从小样里退场，别在条子里留一个破图方框。
                thumb.removeAttribute('data-ready');
                thumb.style.display = 'none';
              });
              if (viewerItems[position].src) setImageSrc(thumb, viewerItems[position].src);
              else viewerSrcAt(position);
              thumb.addEventListener('click', function (event) {
                if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
                if (!viewer) return;
                viewerIndex = position;
                paintViewer();
              });
              strip.appendChild(thumb);
              thumbs.push(thumb);
            })(thumbIndex);
          }
          layer.appendChild(strip);
        }
        var prev = document.createElement('button');
        prev.type = 'button';
        prev.className = 'dcc-imgview-nav dcc-imgview-prev';
        prev.setAttribute('aria-label', '上一张');
        prev.textContent = '‹';
        layer.appendChild(prev);
        var next = document.createElement('button');
        next.type = 'button';
        next.className = 'dcc-imgview-nav dcc-imgview-next';
        next.setAttribute('aria-label', '下一张');
        next.textContent = '›';
        layer.appendChild(next);
        var close = document.createElement('button');
        close.type = 'button';
        close.className = 'dcc-imgview-close';
        close.setAttribute('aria-label', '关闭');
        close.textContent = '×';
        layer.appendChild(close);
        // 把当前这张塞进输入框：当成用户拖进来的文件交给 composer（详见 insertIntoComposer）。
        var insert = document.createElement('button');
        insert.type = 'button';
        insert.className = 'dcc-imgview-insert';
        insert.textContent = '插入输入框';
        layer.appendChild(insert);

        close.addEventListener('click', function (event) {
          if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
          closeViewer();
        });
        insert.addEventListener('click', function (event) {
          if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
          // 名字和地址都得在 closeViewer 之前取：它会清空 viewerItems，之后
          // currentViewerName() 只会返回空串，插进去的图就丢了原来的文件名。
          // 地址可能还在解码中（item.src 是懒取的），交给 insertIntoComposer 现取。
          var index = viewerIndex;
          var name = currentViewerName();
          var shown = full && full.getAttribute('src');
          // 取地址的 Promise 必须现在就起：viewerSrcPromise 一进来就要读
          // viewerItems / viewerSession，而 closeViewer 会把它们清空。
          var pending = viewerSrcPromise(index, shown);
          // 点这一下等于「放好了，接着写」：先收起预览，再把光标交回输入框。
          closeViewer();
          insertIntoComposer(pending, name);
        });
        // 按钮自己别抢焦点：mousedown 被 preventDefault 掉，焦点就还留在输入框里，
        // 收层之后不用再补一次 focus 也不会跳到 body 上。
        insert.addEventListener('mousedown', function (event) {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
        });
        prev.addEventListener('click', function (event) {
          if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
          stepViewer(-1);
        });
        next.addEventListener('click', function (event) {
          if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
          stepViewer(1);
        });

        // 左右滑：跟手判方向，横向位移过 48px 且明显大于纵向才算翻页。
        var startX = 0;
        var startY = 0;
        var tracking = false;
        layer.addEventListener('pointerdown', function (event) {
          tracking = true;
          viewerSwiped = false;
          startX = event.clientX;
          startY = event.clientY;
        });
        layer.addEventListener('pointerup', function (event) {
          if (!tracking) return;
          tracking = false;
          var dx = event.clientX - startX;
          var dy = event.clientY - startY;
          if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy)) return;
          viewerSwiped = true;
          stepViewer(dx < 0 ? 1 : -1);
        });
        layer.addEventListener('pointercancel', function () { tracking = false; });

        // 点遮罩空白处关；点图本身不动。
        layer.addEventListener('click', function (event) {
          if (viewerSwiped) { viewerSwiped = false; return; }
          if (event && event.target === layer) closeViewer();
        });

        // 右键：自己出「复制 / 下载」菜单。大图和小样都接，小样右键先切到那张再出菜单。
        layer.addEventListener('contextmenu', function (event) {
          if (!viewer) return;
          var target = event.target;
          var onThumb = thumbs.indexOf(target);
          if (onThumb >= 0) {
            viewerIndex = onThumb;
            paintViewer();
          } else if (target !== full) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          var src = viewerSrcAt(viewerIndex) || (full && full.getAttribute('src')) || '';
          openImageMenu(event.clientX, event.clientY, src, currentViewerName());
        });

        document.addEventListener('keydown', onViewerKey, true);
        document.body.appendChild(layer);
        viewer = layer;
        viewerImg = full;
        viewerCount = count;
        viewerPrev = prev;
        viewerNext = next;
        // 高亮和自动滚动都靠这两个引用，别忘了一并挂上（漏了的话胶片条永远是暗的）。
        viewerStrip = strip;
        viewerThumbs = thumbs;
        paintViewer();
      }

      function repaint(node, refs, sessionId) {
        node.textContent = '';
        // 查看层要能在条子里的图之间左右翻，所以整条清单一起给它，点哪张从哪张开始。
        var items = refs.map(function (attachment) {
          return { attachment: attachment, src: '' };
        });
        for (var index = 0; index < refs.length; index += 1) {
          (function (attachment, position) {
            var thumb = document.createElement('img');
            thumb.className = 'dcc-imgstrip-thumb';
            thumb.alt = attachment.name || '会话图片';
            thumb.loading = 'lazy';
            thumb.decoding = 'async';
            if (attachment.width > 0 && attachment.height > 0) {
              thumb.style.aspectRatio = attachment.width + ' / ' + attachment.height;
            }
            // 解码完成才现身：加载失败就一直透明，不挂破图。
            thumb.addEventListener('load', function () { thumb.setAttribute('data-ready', 'true'); });
            thumb.addEventListener('click', function (event) {
              // composer 卡片在「选工作区」态下整块是点击热区，别让点图变成选目录。
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
              var src = thumb.getAttribute('src');
              if (src && items[position]) items[position].src = src;
              openViewer(items, position, sessionId);
            });
            node.appendChild(thumb);
            // 宿主的图 URL 会随会话重载被 revoke：坏一次就丢掉缓存、改走自己取字节的兜底。
            thumb.addEventListener('error', function () {
              if (thumb.getAttribute('data-retried') === '1') { thumb.style.display = 'none'; return; }
              thumb.setAttribute('data-retried', '1');
              delete cache[String(attachment.attachmentId)];
              readAttachmentBlobUrl(ctx, sessionId, attachment).then(function (url) {
                if (disposed || !url) { thumb.style.display = 'none'; return; }
                cache[String(attachment.attachmentId)] = url;
                thumb.removeAttribute('data-ready');
                thumb.src = url;
              });
            });
            attachmentUrl(ctx, sessionId, attachment, cache).then(function (url) {
              if (disposed || !url) return;
              thumb.src = url;
            });
          })(refs[index], index);
        }
      }

      function render() {
        if (disposed) return;
        var card = document.querySelector('[data-composer-card="true"]');
        if (!card) { if (strip) detach(); return; }
        var sessionId = currentSessionId(ctx) || '';
        // 只有「确实换成了另一个会话」才清空；读不到会话 id 是瞬时状态，不能当成换会话。
        if (sessionId && sessionId !== lastGoodSession) {
          // 换会话：上一会话的图不能留在这儿冒充新会话的产出。
          lastGoodSession = sessionId;
          lastGoodRefs = [];
          cachedRefs = [];
          revisionKey = '';
          if (strip) { strip.style.display = 'none'; strip.textContent = ''; }
          renderedKey = '';
        }
        bindSource(sessionId);
        var source = sessionId ? sessionEventSource(ctx, sessionId) : null;
        if (source) {
          var snapshot = null;
          try {
            snapshot = typeof source.getSnapshot === 'function' ? source.getSnapshot() : null;
          } catch (error) {
            snapshot = null;
          }
          var nextRevisionKey = sessionId + ':' + ((snapshot && snapshot.revision) || 0);
          // 事件窗口没变就不重扫：entries 可能有上千条，1.5s 扫一遍太亏。
          if (nextRevisionKey !== revisionKey) {
            cachedRefs = imageAttachmentsFromSnapshot(snapshot);
            revisionKey = nextRevisionKey;
            if (cachedRefs.length) lastGoodRefs = cachedRefs;
          }
        }
        // 窗口只留最近一段，binding 也可能在作用域重新 retain 的瞬间为 undefined：
        // 这两种「暂时扫不到」都不算图没了，沿用上次看到的清单。
        var refs = lastGoodRefs.length ? lastGoodRefs : cachedRefs;
        if (refs.length === 0) {
          if (strip) { strip.style.display = 'none'; strip.textContent = ''; }
          renderedKey = '';
          return;
        }
        var node = ensureStrip();
        if (!node) return;
        var paintSession = sessionId || lastGoodSession;
        var key = paintSession + '|' + refs.map(function (attachment) { return String(attachment.attachmentId); }).join(',');
        if (key !== renderedKey) {
          renderedKey = key;
          repaint(node, refs, paintSession);
        }
        node.style.display = 'flex';
        // 任务清单可能刚刚展开/收起，也可能换了高度：每次重画顺带把抬升量对齐一次。
        applyStripLift(card, node);
      }

      function schedule() {
        if (pending || disposed) return;
        pending = true;
        requestAnimationFrame(function () {
          pending = false;
          try {
            render();
          } catch (error) {
            /* 宿主结构变了也不许把页面弄挂 */
          }
        });
      }

      // 首次渲染失败不许连累后面：这一下是在 effect 里跑的，抛出去等于图条永久不挂，
      // 而服务在页面刚起来时本来就可能是空的（下一个 tick 就恢复）。
      try { render(); } catch (error) { /* 等下一次 tick */ }

      var timer = setInterval(schedule, IMAGE_STRIP_TICK_MS);
      // 转屏、软键盘弹出都会改可视高度，清单和图条的重叠关系跟着变：立刻重算一次，
      // 别让人盯着一个错位的小样条等 1.5s。
      var onViewportChange = function () { schedule(); };
      try {
        window.addEventListener('resize', onViewportChange);
        window.addEventListener('orientationchange', onViewportChange);
      } catch (error) { /* ignore */ }
      // 会话事件窗口一变（新图落盘、切换会话）就立刻重画，别等下一次 tick；
      // 订阅跟着会话走，换会话时由 render() 里的 bindSource 换绑。
      bindSource(currentSessionId(ctx) || '');
      // composer 偶发整块重建时把条子挂回去（React 只管自己建的节点，但会连带子节点一起换）。
      var observer = typeof MutationObserver === 'function'
        ? new MutationObserver(function (records) {
            for (var index = 0; index < records.length; index += 1) {
              var record = records[index];
              if (record.removedNodes && record.removedNodes.length > 0) { schedule(); return; }
            }
          })
        : null;
      if (observer) {
        try {
          observer.observe(document.body, { childList: true, subtree: true });
        } catch (error) {
          /* ignore */
        }
      }
      return function () {
        disposed = true;
        clearInterval(timer);
        try {
          window.removeEventListener('resize', onViewportChange);
          window.removeEventListener('orientationchange', onViewportChange);
        } catch (error) { /* ignore */ }
        if (observer) observer.disconnect();
        if (typeof unsubscribe === 'function') {
          try { unsubscribe(); } catch (error) { /* ignore */ }
        }
        unsubscribe = null;
        detach();
      };
    }

    // 一个 effect 抛错会被 cordis 当成整个插件激活失败，宿主直接把界面换成
    // 「Failed to load plugins」——高亮、积分、图条全没了。所以每条副作用都套一层
    // 保险：报错只打 console，插件照常激活。
    function safeEffect(ctx, fn, label) {
      return ctx.effect(function () {
        var dispose = null;
        try {
          dispose = fn();
        } catch (error) {
          if (typeof console !== 'undefined' && console.warn) console.warn('[dsh-connect-credits] effect failed: ' + label, error);
          return function () {};
        }
        return function () {
          if (typeof dispose !== 'function') return;
          try {
            dispose();
          } catch (error) {
            if (typeof console !== 'undefined' && console.warn) console.warn('[dsh-connect-credits] effect cleanup failed: ' + label, error);
          }
        };
      }, label);
    }

    function requireStyles() {
      // 宿主提供 styles.insert（随 Client run 清理）；旧宿主上退回自己插入 <style>。
      if (typeof styles !== 'undefined' && styles && typeof styles.insert === 'function') {
        return styles.insert(CSS);
      }
      var style = document.createElement('style');
      style.setAttribute('data-dsh-plugin', 'dsh-connect-credits');
      style.textContent = CSS;
      document.head.appendChild(style);
      return function () {
        if (style.parentNode) style.parentNode.removeChild(style);
      };
    }

    return {
      inject: [],
      apply: function (ctx) {
        try {
        alive = true;
        ctxRef = ctx;
        safeEffect(ctx, function () { return requireStyles(); }, 'dsh-connect-credits: styles');
        // 依赖主题的样式与邻居插件 hack：没装/没启用就整段不注入。
        safeEffect(ctx, function () { return installOptionalStyles(ctx); }, 'dsh-connect-credits: optional styles');

        patch({ shown: readShownFlag() });


        safeEffect(ctx, function () {
          refresh();
          var timer = setInterval(function () {
            if (document.visibilityState !== 'hidden') refresh();
          }, POLL_MS);
          function onVisible() {
            if (document.visibilityState !== 'hidden') refresh();
          }
          document.addEventListener('visibilitychange', onVisible);
          return function () {
            alive = false;
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisible);
          };
        }, 'dsh-connect-credits: polling');

        safeEffect(ctx, function () {
          var unmount = mountPanel();
          // 跨过移动端阈值时，位置与内容都要换形态，直接整块重渲染一次。
          var wasMobile = isMobileLayout();
          function onResize() {
            var nowMobile = isMobileLayout();
            if (nowMobile !== wasMobile) {
              wasMobile = nowMobile;
              if (panelNode) renderPanel(panelNode, store.get());
            }
          }
          window.addEventListener('resize', onResize);
          return function () {
            window.removeEventListener('resize', onResize);
            closeSettings();
            unmount();
          };
        }, 'dsh-connect-credits: panel');

        // dsh-armory 把「技能 / MCP / 专家」快捷按钮注册在输入区右侧槽位。用户要它
        // 排在左侧 GenUI「标准」提示词按钮前面：把它整块搬到左槽位的最前面。
        // 只搬节点、不克隆 —— 菜单是它的子节点（position:fixed，坐标按 trigger 的
        // getBoundingClientRect 实测），搬过去后点击和弹层定位都照常工作。
        safeEffect(ctx, function () {
          var quickSel = '.dsh-mcp-quick';
          var leftSel = '[data-slot="conversation.input.left"]';
          var patchedParent = null;
          var originalRemoveChild = null;

          // React 的删除会调用旧父节点的 removeChild(node)。节点已被搬走时这会抛
          // NotFoundError，进而可能把整个输入区卸载掉。给旧父节点包一层宽容的
          // removeChild：只在这个特定节点「已不是它的子节点」时安静放过。
          function guardReactRemoval(parent, node) {
            if (patchedParent === parent) return;
            if (patchedParent && originalRemoveChild) {
              try { patchedParent.removeChild = originalRemoveChild; } catch (error) { /* ignore */ }
            }
            patchedParent = parent;
            originalRemoveChild = parent ? parent.removeChild : null;
            if (!parent) return;
            parent.removeChild = function (child) {
              if (child === node && child.parentNode !== parent) return child;
              return originalRemoveChild.call(parent, child);
            };
          }

          function placeQuickTrigger() {
            // 没装 armory 时一颗节点都不该动（observer 会在它装上后再来一次）。
            if (!armoryActive) return;
            var node = document.querySelector(quickSel);
            var left = document.querySelector(leftSel);
            if (!node || !left) return;
            var previousParent = node.parentNode;
            if (previousParent && previousParent !== left) guardReactRemoval(previousParent, node);
            // 已经排在最前面就别再动，避免 MutationObserver 自激来回插。
            if (node.parentNode === left && left.firstChild === node) return;
            left.insertBefore(node, left.firstChild);
          }

          var scheduled = false;
          function schedulePlace() {
            if (scheduled) return;
            scheduled = true;
            requestAnimationFrame(function () { scheduled = false; placeQuickTrigger(); });
          }

          var observer = typeof MutationObserver === 'function'
            ? new MutationObserver(function (records) {
                for (var index = 0; index < records.length; index += 1) {
                  var record = records[index];
                  if (record.addedNodes && record.addedNodes.length > 0) { schedulePlace(); return; }
                  if (record.removedNodes && record.removedNodes.length > 0) { schedulePlace(); return; }
                }
              })
            : null;
          if (observer) observer.observe(document.body, { childList: true, subtree: true });
          window.addEventListener('resize', schedulePlace);
          placeQuickTrigger();
          return function () {
            if (observer) observer.disconnect();
            window.removeEventListener('resize', schedulePlace);
            if (patchedParent && originalRemoveChild) {
              try { patchedParent.removeChild = originalRemoveChild; } catch (error) { /* ignore */ }
            }
          };
        }, 'dsh-connect-credits: quick trigger placement');

        // 收掉大肥鱼军械库（dsh-armory）的悬浮圆钮 `.dsh-mcp-fab`：它 fixed 在
        // 右下角，桌面上压发送键、手机上压输入区上沿。armory 另有「插件」侧栏与
        // 面板两条入口，所以只有入口档位是 `fab`（圆钮即唯一入口）时才放过，
        // 否则藏掉它等于把 armory 关死。档位存在 armory 自己的 localStorage，
        // 改档位后刷新页面生效（不为它加轮询）。
        safeEffect(ctx, function () {
          var tag = document.createElement('style');
          tag.setAttribute('data-dsh-plugin', 'dsh-connect-credits');
          tag.setAttribute('data-dsh-claude-part', 'hide-armory-fab');
          function sync() {
            var mode = null;
            try { mode = window.localStorage.getItem(ARMORY_ENTRY_KEY); } catch (error) { /* 隐私模式：按有面板入口处理 */ }
            // 没装 armory 时不注入这条规则：不是我们的圆钮，别去藏别人的界面。
            tag.textContent = armoryActiveNow() && mode !== 'fab' ? '.dsh-mcp-fab{display:none!important}' : '';
          }
          sync();
          document.head.appendChild(tag);
          window.addEventListener('storage', sync);
          return function () {
            window.removeEventListener('storage', sync);
            if (tag.parentNode) tag.parentNode.removeChild(tag);
          };
        }, 'dsh-connect-credits: hide armory fab');

        safeEffect(ctx, function () {
          var pending = false;
          function schedule() {
            if (pending) return;
            pending = true;
            requestAnimationFrame(function () {
              pending = false;
              applyModelTags();
              applyKeywordHighlight();
              applyProviderCredits(store.get());
            });
          }
          // 模型弹层每次打开、每次搜索都是整块重建，行节点全是新的；观察 body
          // 的子树变化，把它们补齐。
          // 只看「新增的节点里有没有模型行」：聊天流式输出会不停改动 body 的
          // 其它子树，不加这层过滤就等于每帧都白扫一遍。
          function involvesModelRows(record) {
            var added = record.addedNodes;
            if (!added || added.length === 0) return false;
            for (var index = 0; index < added.length; index += 1) {
              var node = added[index];
              if (node.nodeType !== 1) continue;
              if (node.matches('[data-dsh-claude-provider], .dsh-claude-model-popover')) return true;
              if (node.querySelector('[data-dsh-claude-provider], .dsh-claude-model-popover')) return true;
            }
            return false;
          }
          var observer = typeof MutationObserver === 'function'
            ? new MutationObserver(function (records) {
                for (var index = 0; index < records.length; index += 1) {
                  if (involvesModelRows(records[index])) { schedule(); return; }
                }
              })
            : null;
          if (observer) observer.observe(document.body, { childList: true, subtree: true });
          // 积分刷新完成后 store 会变；弹层若正开着，数字要立刻跟上，不能等 60s。
          var unsubscribe = store.subscribe(function () { schedule(); });
          // 促销窗口随分钟切换（夜间折扣、错峰折扣），开合时也要跟上。
          var timer = setInterval(function () {
            applyModelTags();
            applyKeywordHighlight();
            applyProviderCredits(store.get());
          }, 60000);
          // 关键词配置的权威副本在 Host：手机与桌面读同一份，配一次到处生效。
          loadKeywordConfig();
          schedule();
          return function () {
            if (observer) observer.disconnect();
            clearInterval(timer);
            unsubscribe();
            var chips = document.querySelectorAll('.dcc-gcredits');
            for (var index = 0; index < chips.length; index += 1) {
              if (chips[index].parentNode) chips[index].parentNode.removeChild(chips[index]);
            }
          };
        }, 'dsh-connect-credits: model tags');

        // 当前会话产出的图，并排摆在输入框上方左侧（右边留给主题的动画小人）。
        // 全程只读宿主已有的客户端服务，取不到就当没这个功能，绝不抛。
        safeEffect(ctx, function () {
          return mountSessionImages(ctx);
        }, 'dsh-connect-credits: session images');

        } catch (error) {
          // 激活阶段兜底：宁可这个插件整块不生效，也不能把宿主界面换成
          // 「Failed to load plugins」（那会让侧栏、积分、高亮一起消失）。
          if (typeof console !== 'undefined' && console.warn) console.warn('[dsh-connect-credits] apply failed', error);
        }
      }
    };
}
