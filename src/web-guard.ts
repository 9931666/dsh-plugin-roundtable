/**
 * Web 路由的认证策略（DSH 0.4.0-rc.2 接口）。
 *
 * ## 0.3 → 0.4 的变化
 *
 * 0.3 时代：`webServer.register` 的路由不带认证，插件必须自己拿
 * `connection.requestRejection({ headers })` 做 Host/Origin + 浏览器凭据栅栏
 * （旧实现见本文件历史：`connectionFenceOf` / `rejectWebRequest`）。
 *
 * 0.4.0-alpha.1 起：`@deepseek-ai/dsh-host-webserver` 的 `WebRoute` 新增
 * `auth?: WebAuthenticationRule`，**默认就是 `'required'`**；WebServer 在派发
 * handler 之前发出 `webserver/authorize`，由 Connection 的监听器统一完成
 * Host/Origin 检查与浏览器 Cookie 凭据验证，并把认证后的 `peer` 交给 handler
 * （handler 签名变为 `(req, res, peer?)`）。`connection.requestRejection()` 已被
 * 移除。
 *
 * 因此插件不再自己实现栅栏：两条路由显式声明 `auth: 'required'`，由宿主统一
 * 认证；handler 再对 `peer` 做一次防御性检查（拿不到已认证 peer 就拒绝，绝不
 * fail-open）。这样既用上了 0.4 的官方安全边界，也不会因为旧接口消失而出现
 * 静默无鉴权的缺口。
 *
 * @module dsh-plugin-roundtable/web-guard
 */

/** Request-body cap for the plugin RPC route (1 MiB — same order as the host's own API). */
export const MAX_RPC_BODY_BYTES = 1_048_576

/**
 * The route admission policy this plugin registers on the Host WebServer.
 *
 * `'required'` makes WebServer run Connection's `webserver/authorize` (Host/Origin
 * fence + browser credential verification) before the handler is reached.
 */
export const ROUTE_AUTH = 'required' as const

/**
 * Defensive check for the admitted `peer` handed to a route handler.
 *
 * The WebServer only dispatches a `'required'` route with a live Peer; a missing
 * peer here means the host contract changed or the route was reached through an
 * unexpected path. Treat that as a rejection, never fail open.
 */
export function isAdmittedPeer(peer: unknown): boolean {
  return peer !== undefined && peer !== null
}
