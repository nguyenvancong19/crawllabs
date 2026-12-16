import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatInt } from "@/lib/format";

interface LoadMoreProps {
  shown: number;
  total: number;
  hasNext: boolean;
  isFetching: boolean;
  onLoad: () => void;
  noun: string;
}

/** Cursor paging footer: "Hiển thị x/y …" + "Tải thêm". */
export function LoadMore({ shown, total, hasNext, isFetching, onLoad, noun }: LoadMoreProps) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 py-2 text-sm text-muted-foreground">
      <span className="tabular" aria-live="polite">Hiển thị {formatInt(shown)}/{formatInt(total)} {noun}</span>
      {hasNext && (
        <Button variant="outline" size="sm" onClick={onLoad} disabled={isFetching}>
          {isFetching && <Spinner />} Tải thêm
        </Button>
      )}
    </div>
  );
}
