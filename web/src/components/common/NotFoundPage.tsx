import { Link } from "@tanstack/react-router";
import { ArrowLeftIcon, HouseIcon, SearchXIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

 
export function NotFoundPage() {
  return <main className="grid min-h-[75vh] place-items-center bg-background px-6 py-16">
    <div className="max-w-lg text-center">
      <div className="mx-auto mb-6 grid size-16 place-items-center rounded-2xl bg-primary/10 text-primary"><SearchXIcon aria-hidden className="size-8" /></div>
      <p className="text-7xl font-bold tracking-tight text-primary sm:text-9xl">404</p>
      <h1 className="mt-5 text-2xl font-semibold tracking-tight">Không tìm thấy trang</h1>
      <p className="mt-3 text-sm leading-7 text-muted-foreground">Trang bạn tìm kiếm không tồn tại hoặc không khả dụng. Hãy kiểm tra địa chỉ hoặc quay về trang chủ.</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <Button asChild><Link to="/"><HouseIcon aria-hidden /> Về trang chủ</Link></Button>
        <Button variant="outline" onClick={() => window.history.back()}><ArrowLeftIcon aria-hidden /> Quay lại</Button>
      </div>
    </div>
  </main>;
}
