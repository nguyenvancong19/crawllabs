/** Explicit opt-in smoke test. No DB, workers, browser profiles or production credentials are read. */
import { NexscopeClient, NexscopeError } from "@sourcinghub/infra";
const args = process.argv.slice(2);
const value = (name: string, fallback: string) => args.includes(name) ? args[args.indexOf(name) + 1] ?? fallback : fallback;
async function main() {
  if (!args.includes("--confirm-credit-use")) throw new Error("Thêm --confirm-credit-use chỉ khi bạn đồng ý sử dụng credit. Kiểm tra trial trước.");
  const key = process.env.NEXSCOPE_API_KEY;
  if (!key) throw new Error("Thiếu biến môi trường NEXSCOPE_API_KEY. Không truyền key qua tham số dòng lệnh.");
  const keyword = value("--keyword", "口红"), size = Number(value("--size", "20")), pages = Number(value("--pages", "1"));
  if (!Number.isInteger(pages) || pages < 1 || pages > 3) throw new Error("Smoke test chỉ nhận 1–3 trang.");
  const client = new NexscopeClient(key);
  for (let page = 1; page <= pages; page++) {
    const result = await client.search({ keyWord: keyword, pageIndex: page, pageSize: size });
    const shops = new Set(result.products.map(p => p.shopUrl).filter(Boolean));
    process.stdout.write(JSON.stringify({ page, product_count: result.products.length, unique_shop_urls_reported: shops.size, ...result }, null, 2) + "\n");
    if (!result.products.length || result.credits === null) break;
    if (page < pages) await new Promise(resolve => setTimeout(resolve, 1500));
  }
}
main().catch(error => {
  process.stderr.write((error instanceof NexscopeError ? error.message : error instanceof Error ? error.message : "Smoke test thất bại.") + "\n");
  process.exitCode = 1;
});
