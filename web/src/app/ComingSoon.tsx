import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState } from "@/components/common/QueryState";

/** Honest placeholder for screens that belong to a later phase. */
export function ComingSoon({ title, phase, description }: { title: string; phase: string; description?: string }) {
  return (
    <div className="space-y-6">
      <PageHeader title={title} />
      <EmptyState title={`Có ở giai đoạn ${phase}`} description={description ?? "Màn hình này chưa có trong phiên bản hiện tại."} />
    </div>
  );
}
