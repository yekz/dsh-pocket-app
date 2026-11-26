// 直连隧道（tailcat）的装配：落脚代理 + 会话，两件东西一起起一起收。
//
// 这里只负责把零件接起来，不放业务判断：
//   - 落脚代理（tailcat-forwarder.mjs）把隧道流量打标记后转给本机代理
//   - 会话（tailcat-session.mjs）管助手进程、身份、白名单、配对窗口
//
// 任何一步起不来都只把这条通道标成「不可用」，绝不影响中转与局域网——直连是加菜，
// 不是主食。手机连不上直连时会退回中转，用户不该因为直连坏了就完全连不上。
import { createTailcatForwarder } from './tailcat-forwarder.mjs';
import { createTailcatSession } from './tailcat-session.mjs';

/**
 * 挂上直连隧道。
 *
 * options:
 *   upstreamPort()     本机代理端口（每次请求现读）
 *   readState()        读 settings
 *   writeState(patch)  写 settings
 *   hostName           这台电脑的名字
 *   log                日志函数
 *   resolveBinary()    覆盖助手查找（测试用）
 *
 * 返回的门面（facade）就是设置页与 RPC 唯一要打交道的东西。
 */
export function mountTailcat(options) {
  const log = options.log || (() => {});
  // 两件零件留注入口：测试用假件观测装配次数，生产走默认实现。
  const makeForwarder = options.createForwarder || createTailcatForwarder;
  const makeSession = options.createSession || createTailcatSession;
  const forwarder = makeForwarder({
    upstreamPort: options.upstreamPort,
    tailcatIdentity: () => session?.pairingIdentity?.() ?? '',
    log,
  });
  let session = null;
  let started = false;

  async function start() {
    if (started) return;
    started = true;
    // 先起落脚代理拿到端口，再把端口交给会话——顺序反了助手会连到 0 号端口。
    const port = await forwarder.start();
    if (!port) {
      log('tailcat: 落脚代理没有起来，这条通道不可用');
      return;
    }
    session = makeSession({
      readState: options.readState,
      writeState: options.writeState,
      localPort: port,
      hostName: options.hostName,
      resolveBinary: options.resolveBinary,
      log,
    });
    session.start();
  }

  return {
    start,
    /** 面板每秒轮询：这里必须便宜，不重探磁盘、不重起进程。 */
    status() {
      if (!session) {
        return { available: false, enabled: false, running: false, ready: false, address: '', paired: 0, error: started ? 'forwarder-down' : null };
      }
      return session.status();
    },
    openPairingWindow: (ttlMs) => session?.openPairingWindow(ttlMs) ?? Promise.resolve(null),
    enroll: (publicKey) => session?.enroll(publicKey) ?? Promise.resolve(null),
    setAllowed: (list) => session?.setAllowed(list) ?? [],
    setEnabled(on) {
      const next = session?.setEnabled(on) ?? false;
      // 宿主重新打开开关走的是 start()，不是这里的 setEnabled(true)。
      // 关掉时必须清掉 started，否则 start() 直接 early-return，助手永远不回来。
      if (on === false) started = false;
      return next;
    },
    /** 隧道里的那个端口（手机侧已经知道，这里给面板与排障用）。 */
    tunnelPort: () => session?.status?.().address || '',
    async close() {
      const active = session;
      session = null;
      started = false;
      await active?.stop?.();
      forwarder.close();
    },
  };
}
