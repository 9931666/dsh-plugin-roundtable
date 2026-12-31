/**
 * web-guard.ts 测试（0.4.0-rc.2 适配）：Web 路由认证策略与防御性 peer 检查。
 *
 * 0.4 起 WebServer 自己通过 `auth: 'required'` + Connection 的
 * `webserver/authorize` 做 Host/Origin 与浏览器凭据校验（旧的手工
 * `connection.requestRejection()` 栅栏已移除）。这里锁死的是插件侧的约定：
 *   - 路由显式声明 `auth: 'required'`；
 *   - handler 拿不到已认证 peer 时必须拒绝，绝不 fail-open；
 *   - RPC 请求体仍有明确上限。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { isAdmittedPeer, MAX_RPC_BODY_BYTES, ROUTE_AUTH } from '../src/web-guard.ts'

test('ROUTE_AUTH：插件的路由声明为 required（由宿主统一鉴权）', () => {
  assert.equal(ROUTE_AUTH, 'required')
})

test('isAdmittedPeer：只有真的拿到 peer 才放行', () => {
  assert.equal(isAdmittedPeer({ id: 'owner-peer' }), true)
  assert.equal(isAdmittedPeer({}), true)
  assert.equal(isAdmittedPeer(undefined), false, '缺少 peer 必须拒绝，绝不 fail-open')
  assert.equal(isAdmittedPeer(null), false)
})

test('MAX_RPC_BODY_BYTES：有明确上限且为 1 MiB 量级', () => {
  assert.equal(MAX_RPC_BODY_BYTES, 1_048_576)
})
