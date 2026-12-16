/**
 * `proxy add | list | test | approve | disable`: outbound proxies for pages the direct route cannot
 * reach (HĐ 6.4). A proxy is used only after it was tested and Bên A's approval is recorded, and
 * once `website.proxy.label` names it in the sources config.
 */
import { approveProxy, disableProxy, getProxyByLabel, listProxies, recordProxyCheck, saveProxy, setProxySecret, type Db, type ProxyRecord, type ProxyScheme } from "@sourcinghub/db";
import { assertPublicProxy, checkProxy, createFetcher, openProxy, proxyDisplay, proxySecretContext, SecretBox } from "@sourcinghub/infra";

import { out, UsageError } from "./common.ts";

const LABEL = /^[a-z0-9_-]{1,40}$/;
const SCHEMES: readonly ProxyScheme[] = ["http", "https", "socks5"];
const MIN_APPROVAL_CHARS = 5;

function box(): SecretBox {
  if (!process.env.SECRETS_KEK) throw new UsageError("Cần SECRETS_KEK trong .env để mã hóa mật khẩu proxy");
  return SecretBox.fromEnv(process.env);
}

async function proxyOrThrow(db: Db, label: string): Promise<ProxyRecord> {
  const proxy = await getProxyByLabel(db, label);
  if (!proxy) throw new UsageError(`Không có proxy "${label}" (xem: make admin ARGS="proxy list")`);
  return proxy;
}

/** `proxy add <label> <scheme://[user@]host:port>`; the password (if a user is given) is read hidden. */
export async function proxyAdd(db: Db, label: string, address: string, readPassword: (label: string) => Promise<string>): Promise<void> {
  if (!LABEL.test(label)) throw new UsageError("Tên proxy chỉ gồm a-z 0-9 _ - (tối đa 40 ký tự)");
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new UsageError("Địa chỉ proxy dạng http://user@host:port, https://host:port hoặc socks5://host:port");
  }
  const scheme = url.protocol.replace(/:$/, "") as ProxyScheme;
  if (!SCHEMES.includes(scheme)) throw new UsageError("Chỉ nhận proxy http, https hoặc socks5");
  if (url.password) throw new UsageError("Không ghi mật khẩu trong địa chỉ: bỏ đi, lệnh sẽ hỏi riêng (không hiện trên màn hình)");
  const port = Number(url.port);
  if (!url.hostname || !Number.isInteger(port) || port < 1) throw new UsageError("Thiếu host hoặc cổng của proxy");
  const username = url.username ? decodeURIComponent(url.username) : null;
  if (scheme === "socks5" && username) throw new UsageError("Proxy socks5 có tài khoản không dùng được cho trình duyệt 1688: dùng http/https");
  const password = username ? await readPassword(`mật khẩu proxy "${label}"`) : "";
  const id = await saveProxy(db, { label, scheme, host: url.hostname, port, username });
  if (password) await setProxySecret(db, id, box().seal(password, proxySecretContext(id)));
  out(`Đã lưu proxy "${label}" (${proxyDisplay({ scheme, host: url.hostname, port, username })}). Tiếp: make admin ARGS="proxy test ${label}"`);
}

export async function proxyList(db: Db): Promise<void> {
  const proxies = await listProxies(db);
  if (proxies.length === 0) return void out("Chưa có proxy nào.");
  for (const p of proxies) {
    const exit = p.exitIp ? `ra ${p.exitIp}${p.country ? ` (${p.country})` : ""}, ${p.latencyMs} ms` : p.lastError ? `lỗi: ${p.lastError}` : "chưa thử";
    const approval = p.enabled ? `đang bật — duyệt: ${p.approvalRef}` : p.approvalRef ? `đã tắt — duyệt: ${p.approvalRef}` : "chưa duyệt";
    out(`${p.label.padEnd(12)} ${proxyDisplay(p).padEnd(40)} ${p.status.padEnd(8)} ${exit} · ${approval}`);
  }
}

/** Fetches a public IP echo through the proxy: where it exits, from which country, how fast. */
export async function proxyTest(db: Db, label: string): Promise<number> {
  const proxy = await proxyOrThrow(db, label);
  const fetcher = createFetcher({ timeoutMs: 20_000, proxy: openProxy(proxy, box()) });
  try {
    await assertPublicProxy(proxy);
    const result = await checkProxy(fetcher);
    await recordProxyCheck(db, proxy.id, { ok: true, ...result });
    out(`Proxy "${label}" hoạt động: IP ra ${result.exitIp}${result.country ? ` (${result.country})` : ""}, ${result.latencyMs} ms.`);
    if (!proxy.enabled) out(`Khi Bên A đã duyệt: make admin ARGS='proxy approve ${label} --ref "email/Zalo ngày …"'`);
    return 0;
  } catch (error) {
    const message = (error as Error).message;
    await recordProxyCheck(db, proxy.id, { ok: false, error: message });
    out(`Proxy "${label}" không dùng được: ${message}`);
    return 1;
  } finally {
    await fetcher.close();
  }
}

/** Records Bên A's approval (HĐ 6.4) and turns the proxy on; it must have passed a test first. */
export async function proxyApprove(db: Db, label: string, ref: string | undefined): Promise<void> {
  const proxy = await proxyOrThrow(db, label);
  const approval = ref?.trim() ?? "";
  if (approval.length < MIN_APPROVAL_CHARS) throw new UsageError('Cần --ref: tham chiếu duyệt của Bên A, ví dụ --ref "Email chị A 22/10/2026"');
  if (proxy.status !== "ok") throw new UsageError(`Thử proxy trước khi bật: make admin ARGS="proxy test ${label}"`);
  await approveProxy(db, proxy.id, { ref: approval, userId: null });
  out(`Đã bật proxy "${label}" (duyệt: ${approval}). Dùng cho website: đặt website.proxy.label: ${label} trong cấu hình sources.`);
}

export async function proxyDisable(db: Db, label: string): Promise<void> {
  const proxy = await proxyOrThrow(db, label);
  await disableProxy(db, proxy.id);
  out(`Đã tắt proxy "${label}". Worker ngừng dùng trong vòng 5 phút.`);
}
