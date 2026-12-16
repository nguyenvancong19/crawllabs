import { useState } from "react";
import type { QueryLogItem } from "@/api/types";
import { Button } from "@/components/ui/button";
import { SafeExternalLink } from "@/components/common/SafeExternalLink";
import { useQueryLog } from "./useResults";
export function ApifyResultsPanel({runId}:{runId:number}) {
 const query=useQueryLog(runId,{});
 if(query.isError)return <p role="alert">Không tải được log/kết quả Apify: {query.error.message}</p>;
 const items=query.data?.pages.flatMap(p=>p.items).filter(q=>q.source.startsWith("apify_"))??[];
 if(!items.length)return null;
 return <div className="space-y-3">{items.map(item=><ApifyQueryResults key={item.id} item={item} />)}{query.hasNextPage && <Button variant="outline" onClick={()=>void query.fetchNextPage()}>Đọc thêm truy vấn để xem kết quả Apify</Button>}</div>;
}
export function ApifyQueryResults({item}:{item:QueryLogItem}) {
 const [visible,setVisible]=useState(20);
 const receipt=item.apify;
 if(!receipt)return <section className="rounded-xl border bg-card p-4"><h3 className="font-semibold">Kết quả Apify · {item.query_text}</h3><p role="status" className="mt-2 text-sm">Chưa có bản ghi dataset v5 cho truy vấn #{item.id}. Trạng thái truy vấn: {item.status}. {item.reason_detail ?? "Chưa có lý do do worker trả về."} Nếu đây là lần chạy đã xong từ bản cũ, cần khôi phục dataset bằng worker mới; tải lại trang không tự nhập lại dữ liệu.</p></section>;
 return <section className="space-y-3 rounded-xl border bg-card p-4" aria-label={`Kết quả Apify truy vấn ${item.id}`}>
   <h3 className="font-semibold">Kết quả Apify · {item.query_text}</h3>
   <p className="text-sm">Đã nhận {receipt.received} dòng · giữ {receipt.kept} ứng viên · loại {receipt.excluded} · lỗi mapping {receipt.invalid}</p>
   <p className="text-xs text-muted-foreground">Đây là kết quả đầu vào từ actor, gồm cả dòng chưa đủ điều kiện tạo hồ sơ Longlist. Một shop có thể xuất hiện ở nhiều sản phẩm; số dòng không phải số nhà cung cấp.</p>
   <p className="break-all text-xs">Actor run: {receipt.actor_run_id} · Dataset: {receipt.dataset_id} · importer v{receipt.version}</p>
   {receipt.received>receipt.results.length && <p role="alert" className="text-sm">Mới có chi tiết {receipt.results.length}/{receipt.received} dòng. Xem trạng thái truy vấn để kiểm tra các trang dataset còn lại.</p>}
   <div className="overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Từng dòng dataset và lý do xử lý</caption><thead><tr className="border-b"><th className="p-2">Dòng</th><th className="p-2">Nhà cung cấp / sản phẩm</th><th className="p-2">Liên kết</th><th className="p-2">Xử lý</th></tr></thead><tbody>{receipt.results.slice(0,visible).map(row=><tr key={row.row} className="border-b align-top"><td className="p-2">{row.row}</td><td className="max-w-80 p-2"><p className="font-medium">{row.supplier_name??"Chưa map được nhà cung cấp"}</p><p className="text-muted-foreground">{row.title??"Thiếu tiêu đề"}</p></td><td className="space-y-1 p-2">{row.shop_url&&<p><SafeExternalLink href={row.shop_url}>Shop</SafeExternalLink></p>}{row.product_url&&<p><SafeExternalLink href={row.product_url}>Sản phẩm</SafeExternalLink></p>}</td><td className="max-w-80 p-2"><p>{row.status==="kept"?"Giữ ứng viên":row.status==="excluded"?"Đã loại":"Lỗi mapping"} · {row.code}</p><p className="text-muted-foreground">{row.reason}</p></td></tr>)}</tbody></table></div>
   {visible<receipt.results.length&&<Button variant="outline" onClick={()=>setVisible(v=>v+20)}>Xem thêm kết quả ({visible}/{receipt.results.length})</Button>}
 </section>;
}
